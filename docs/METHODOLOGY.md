# SightLine methodology and mathematical specification

SightLine is a deterministic VALORANT Operator profiling and 3D utility counter-clear engine. Every calculation across the Python streaming pipeline and the 32 KB Rust WebAssembly kernel uses explicit geometry, physics integration, and classical statistics. The product runtime does not call an LLM, generative AI API, chatbot, or external prediction service.

## 1. Official Cloud9 x GRID stream hygiene

Official VALORANT event feeds from GRID arrive as zstd-compressed JSONL envelopes (`val/events_{seriesId}_grid.jsonl.zst`) alongside separate 3D spatial ability supplements (`val-ability-supplements/{seriesId}.jsonl.zst`). Before computing any scouting metric, `sightline.grid_stream` enforces five data integrity rules documented in the official starter repository:

1. Invalid session filtering. `load_valid_series_index` joins `val/series.csv` against `meta/games.csv` and excludes every series without `session_valid == True` as well as known corrupt feed `2855902`.
2. Game rollback pruning. When a lobby remake triggers `series-!started-game`, the parser records the abandoned `game_id` and discards every round belonging to that game before aggregation.
3. Multi-session feed resets. Whenever `grid-started-feed` appears mid-file after a server pause or reconnect, active round state and round numbering reset cleanly so partial pre-crash frames never leak into later rounds.
4. Freeze-time purchase undo tracking. Events of type `player-!purchased-item` clear stale drop flags for that actor so refunded weapons never trigger false Hero-Drop labels.
5. Supplement cadence and quality routing. Each `player-used-ability` event joins onto its 3D supplement by `grid_event_id`. When `quality == "gap_exceeded"`, the extractor falls back to whichever bracketing frame (`frame_before` or `frame_after`) has the smallest `abs(offset_ms)` rather than trusting linear interpolation across a teleport or observer cut. When `abs(frame_after.offset_ms - frame_before.offset_ms) >= 700 ms`, the cast is flagged as 1 Hz low-rate telemetry (as seen in VCT Americas 2025) instead of 5 Hz telemetry.

## 2. Teammate Hero-Drop detection and Freeze-Time Operator forecasting

Standard economy trackers predict an Operator buy only when a designated sniper holds at least 4,700 credits at the start of freeze-time. Professional VCT and Game Changers rosters routinely break that rule by funding an Operator on a teammate with 5,500+ credits and dropping it to a broke Jett or Chamber during freeze-time.

During ingestion, `sightline.grid_stream` detects Hero-Drops in two complementary ways:
- Explicit transfer: `player-dropped-item` (`operator` or `outlaw`) followed by `player-pickedUp-item` by a different player on the same team before `round-ended-freezetime`.
- Bank-verified inference: a player who did not carry an Operator from the prior round (`retained_op == False`) ends freeze-time holding one despite entering freeze-time with `0 < pre_money < 4700`.

For forecasting, the designated sniper is selected using freeze-time inventory and prior rounds only. A player carrying a retained Operator is selected first. Otherwise, SightLine selects the teammate with the most Operator-holding rounds earlier in the same series, breaking ties by sniper-agent and current pre-buy credits; if nobody has prior Operator history, sniper-agent and pre-buy credits decide. The current round's post-buy `has_operator` is the target, never a selection feature.

### Empirical-Bayes shrinkage for small samples

Small map-specific sample sizes (for instance, a new roster with only 12 defender rounds on a map) produce noisy raw Operator rates. SightLine shrinks every team-side prior toward the league map-side prior `p_league` using pseudocount `k = 12`:

```text
p_shrunk = (n_team * p_raw + 12 * p_league) / (n_team + 12)
```

Every proportion shown in the console and call sheet carries a 95% Wilson score confidence interval (`z = 1.959964`) and an explicit sample count `n` so coaches can separate verified tendencies from prior-shrunk estimates.

### Chronological held-out logistic regression (zero round leakage)

To validate forecasting power honestly without temporal leakage, `sightline.models.split_series_chronologically` sorts series strictly by `scheduled_start` and assigns the first 70% of series to training and the final 30% of series to held-out evaluation. No `series_id` ever spans both splits, and Empirical-Bayes priors are estimated strictly on the training split.

Model weights are solved deterministically using damped L2-regularized Newton-IRLS (`l2_reg = 1.5`) in pure NumPy over 10 features known at freeze-time: intercept, designated-sniper affordability (`>= 4,700 cr`), sniper credit surplus, teammate affordability, teammate surplus, normalized team bank, defender-side indicator, retained Operator, mobility ultimate readiness, and a team-side prior learned from training rounds only. Current-round `has_operator` is the target and is not a feature. Held-out performance is scored by Brier score, rank-based ROC-AUC (Mann-Whitney U), 8-bin Expected Calibration Error (ECE), and Hero-Drop recall. The report compares recall to both the designated-sniper affordability rule and the broader any-teammate affordability rule, and includes the model's overall flag rate at `p >= 0.15`.

The Rust/Wasm interactive forecaster (`forecast_operator_buy` in `crates/sightline-core/src/lib.rs`) also scores Outlaw half-armor punisher probability (`2,400 cr`) on bonus rounds (rounds 2 to 4 and 14 to 16) and enforces a strict zero floor on pistol rounds (rounds 1 and 13). Its slider coefficients are fixed and hand-set; the offline Newton-IRLS fit reported above is not loaded into the browser.

## 3. Nearby-utility first-blood comparison

For each Operator holder, the descriptive classifier marks a round as utility-nearby when an enemy mechanic-1 or mechanic-2 cast occurred before the first kill and the reconstructed landing point is within 1,200 cm of the holder's starting position. A cast timestamp does not prove the ability had landed or was active before the kill, and this proxy does not account for line of sight. The comparison is observational: the 95% Wilson intervals overlap overall, rates are nearly equal, and the nearby-utility group has a higher first-blood rate on 7 of 13 maps. It should not be presented as evidence that utility causes safer peeks.

## 4. 3D-to-2D utility landing reconstruction

Cloud9's official ability supplement provides 3D caster kinematics (`position`, unit `view`, and `velocity` in centimetres) at the instant of cast, but omits where the ability lands. SightLine reconstructs landing coordinates deterministically in both Python (`sightline/ballistics.py`) and Rust/Wasm (`crates/sightline-core/src/lib.rs`).

### Walkable floor elevation mesh

Because static map meshes are not bundled with GRID feeds, SightLine constructs a data-derived floor elevation surface `z_floor(x, y)` directly from observed caster 3D positions on each map using inverse-distance-squared k-NN interpolation (`k = 6`, smoothing term `625 cm^2`):

```text
w_i = 1 / ((x - x_i)^2 + (y - y_i)^2 + 625)
z_floor(x, y) = sum(w_i * z_i) / sum(w_i)
```

Surface fidelity is verified per map via leave-one-out cross-validation RMSE (`evaluate_floor_mesh_cv_rmse`).

### Four mechanic families

1. Gravity arcs (`mechanic = 0`, molotovs and grenades): Euler integration at `dt = 0.02 s` from release height `z_0 + 115 cm` under `g = 980 cm/s^2` with `0.35 * v_caster` momentum inheritance, wall-bound restitution `0.45`, and exact linear zero-crossing interpolation against `z_floor(x, y)`.
2. Direct line rays (`mechanic = 1`, recon darts and flashes): 64-step ray march along unit `view` from eye height `z_0 + 125 cm`, halting at arena bounds or downward floor intersection.
3. Choke dome smokes (`mechanic = 2`, Omen, Brimstone, Astra, Clove): snaps onto the highest-weighted corridor choke saddle inside a forward 18-degree horizontal aim cone (`cos >= cos(18 deg)`) within `[500, 3200] cm`, falling back to `1,650 cm` along horizontal aim if no choke lies in the cone.
4. Displacement dashes (`mechanic = 3`, Jett `tail-wind`, Chamber `rendezvous`, Yoru `gatecrash`): projects along horizontal velocity when speed exceeds `50 cm/s` (else horizontal aim) to model post-shot sniper escape vectors within `2.8 s` of an Operator kill.

## 5. Analytic sightline occlusion and optimal counter-clear solver

An Operator kill defines a directed 2D sightline segment from sniper origin `O = (ox, oy)` to victim `T = (tx, ty)` with weight `w`.

### Exact segment-circle chord occlusion

For an active Smoke Dome centered at `C = (cx, cy)` with radius `R` (typically `415 cm`), the quadratic intersection of segment `O + s(T - O)` (`s in [0, 1]`) with circle `(C, R)` yields exact entry parameter `s_enter` and chord length `L_chord = (s_exit - s_enter) * ||T - O||`. To prevent false credit from glancing tangent smokes, SightLine requires `L_chord >= 180 cm` to sever a ray. When severed, residual ray threat drops to `0.06` and the 60fps canvas truncates the live crimson ray cleanly at `O + s_enter * (T - O)`.

Recon pulses (`kind = 1`) suppress rays whose sniper origin lies within the scan radius (`residual = 0.25`). Pop-flashes (`kind = 2`) blind rays whose origin lies within range AND inside the forward 65-degree vision cone (`cos >= cos(65 deg)`, `residual = 0.08`).

### 0.1-second entry window sweep and 2-stage Hooke-Jeeves optimization

`evaluate_counter_clear` sweeps `t = 0.0 s` to `30.0 s` at `0.1 s` steps (`301` ticks), computing the weighted residual threat curve and the longest contiguous Safe Entry Window where `residual(t) <= 0.35`.

When a coach clicks Solve Optimal Counter-Clear (Wasm), `solve_optimal_counter_clear` runs a deterministic 2-stage optimizer directly in WebAssembly linear memory:
1. Coarse candidate search across ray midpoints and 35%/55% segment anchors to locate the highest-value smoke placement `(x_s, y_s)` and paired pop-flash coordinate `(x_f, y_f)` ahead of the sniper cluster.
2. Coordinate-wise Hooke-Jeeves local refinement (`step = 260 -> 130 -> 65 -> 32.5 cm`) minimizing residual threat plus credit cost, returning optimal coordinates, cast timings, and the resulting safe entry window in under 1 millisecond with zero randomness.
