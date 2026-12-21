# SightLine

VALORANT coaching staffs have twenty seconds of freeze-time to decide whether an opponent is deploying an Operator, where that sniper anchors, and exactly which smoke or flash sequence opens a safe entry window. SightLine solves both official Category 1 scouting blueprints in one unified, zero-AI system: it forecasts Operator and Teammate Hero-Drop buys before the barrier drops, reconstructs unobserved 3D ability landings from GRID kinematics, and computes mathematically optimal counter-clear coordinates inside a 32 KB Rust WebAssembly kernel at 60 frames per second. Validated forward in time across all 817 valid official Cloud9 x GRID VCT and Game Changers series (40,633 rounds, 0 parse errors), SightLine cuts Operator forecast Brier error by 15.59% (0.9168 ROC-AUC) and detects 6.3x more Teammate Hero-Drops than a standard 4,700-credit threshold.

Live tactical console: [https://cultonochieng.github.io/sightline/](https://cultonochieng.github.io/sightline/)

## Why SightLine exists

Every coaching staff preparing for a VCT Americas or Game Changers match runs into three blind spots in raw match telemetry:

1. Naive 4,700-credit economy checks miss Teammate Hero-Drops. Across 21,446 held-out future team-rounds in official GRID feeds, 668 Operator buys occurred through teammate drops where a broke Jett or Chamber received a rifle funded by a wealthier teammate. Checking only the sniper's wallet caught 65 of them (9.7%); SightLine's pre-barrier Empirical-Bayes logistic model flagged 411 (61.5%).
2. Official 3D ability supplements record cast position, view vector, and velocity, but omit where the utility lands. SightLine builds a per-map inverse-distance walkable floor elevation mesh (`55.74 cm` mean leave-one-out RMSE across 13 maps) and integrates four mechanic families (gravity arcs, direct line rays, choke dome smokes, and post-shot displacement dashes) to project landing footprints deterministically.
3. Static heatmaps tell an in-game leader where an Operator stands, not how to beat the angle. Across 1,201 tracked post-shot mobility escapes, snipers dash or teleport out in a median of 0.52 seconds. SightLine lets coaches drag Smoke Domes, Recon Pulses, and Pop-Flashes directly across historical sniper sightlines, or click one button to run a deterministic 2-stage Hooke-Jeeves optimizer in Rust/Wasm that severs rays analytically and outputs a 20-second Freeze-Time call sheet.

## Official Cloud9 x GRID validation summary

Full tables, per-map breakdowns, 95% Wilson confidence intervals, and Cloud9/VCT aggregate team tendencies live in [docs/RESULTS_REAL.md](docs/RESULTS_REAL.md).

| Benchmark (817 Valid VCT & GC Series, 40,633 Rounds) | SightLine | Naive Baseline | Result |
| --- | ---: | ---: | --- |
| Chronological Held-Out Brier Score (`21,446` test rounds) | **0.0771** | 0.0914 | **-15.59% error** |
| Chronological Held-Out ROC-AUC | **0.9168** | 0.8403 | **+0.0765 AUC** |
| Held-Out Expected Calibration Error (8 bins) | **0.0239** | n/a | Tightly calibrated |
| Teammate Hero-Drops Flagged (`p >= 0.15`) | **411 / 668 (61.5%)** | 65 / 668 (9.7%) | **6.3x recall** |
| First-Blood Hazard: Dry Peek vs Utility Occluded | **25.61% -> 20.76%** | n/a | **-4.85 pp overall (-11.85 pp Ascent)** |
| Walkable Floor Mesh LOO-CV RMSE (13 maps) | **55.74 cm** | n/a | Sub-meter 3D projection |
| Post-Shot Sniper Escape Latency (`n = 1,201`) | **0.52 s median** | n/a | Trade-window benchmark |

## Architecture (100% zero AI)

No LLM, generative AI API, chatbot, or AI coding agent is used anywhere in SightLine's runtime, backend, or tooling.

```text
crates/sightline-core/   Pure #![no_std] Rust geometry, 3D ballistics, Hooke-Jeeves solver,
                         Empirical-Bayes + Hero-Drop forecaster, Wilson CIs, Kaplan-Meier (27 tests)
crates/sightline-wasm/   32 KB cdylib compiled to wasm32-unknown-unknown with zero-copy Float64Array ABI
sightline/               Streaming Python zstd GRID parser (rollbacks, undo buys, 1Hz/5Hz quality),
                         chronological Newton-IRLS validation, deterministic synthetic pack builder (23 tests)
web/                     React 19 + TypeScript 60fps tactical canvas, 4 coaching tabs, zero-upload
                         client-side GRID .jsonl parser tested against real .wasm binary (9 tests)
.idea/                   Shared JetBrains PyCharm Community project config, SightLine Strict profile,
                         and 4 one-click run configurations (0 inspection warnings)
```

Detailed mathematical derivations are documented in [docs/METHODOLOGY.md](docs/METHODOLOGY.md).

## Four interactive coaching modules

1. Sightline and Counter-Clear Lab: HiDPI 60fps arena canvas showing historical Operator sightline rays, post-shot dash escape vectors, draggable counter-utility pucks, analytic ray severing at the smoke boundary (`chord >= 180 cm`), a 0.1-second Safe Entry Window timeline, and a one-click Rust/Wasm optimal counter-clear solver.
2. Freeze-Time Operator and Hero-Drop Forecaster: Live economy simulator calling `wasm_forecast_op` on every slider drag, highlighting Teammate Hero-Drop scenarios missed by 4,700-credit checks, Outlaw bonus-round risks, Empirical-Bayes shrinkage (`k = 12`), and the held-out VCT & Game Changers calibration plot.
3. 3D Utility Ballistics Engine: Side-elevation parabolic trajectory and top-down landing projection calling `wasm_project_ballistic` over the k-NN walkable floor mesh across all four ability mechanic families, including 5 Hz vs 1 Hz supplement rate inspection.
4. Freeze-Time IGL Call Sheet and Local GRID Dropzone: Copyable 20-second Markdown briefing with 95% Wilson CIs and evidence status tags, plus a 100% client-side browser `.jsonl` parser (zero network uploads) that feeds locally parsed Operator sightlines straight into the Counter-Clear Lab.

## Cloud9 x GRID data license compliance

Raw official Cloud9 x GRID `.jsonl.zst` files and `meta/*.csv` copies are never committed to Git or hosted on GitHub Pages. The public web console runs strictly on original deterministic synthetic pro-tour arenas (`web/public/data/synthetic/tour_pack.json`, no copyrighted Riot minimap images) plus client-side browser RAM parsing for local `.jsonl` files. Only aggregate statistical results permitted under Section 4(b) of the hackathon dataset license appear in [docs/RESULTS_REAL.md](docs/RESULTS_REAL.md) and the held-out calibration summary. Run `./scripts/check_no_data.sh` to verify both the working tree and full Git history.

## Reproduce in under 3 minutes

Prerequisites: Rust (`stable` + `wasm32-unknown-unknown`, pinned via `rust-toolchain.toml`), Python 3.12+ with `numpy` and `pytest`, and Node 22+.

```bash
# 1. Verify Rust core (27 tests) and rebuild the 32 KB WebAssembly kernel
cargo test --workspace
cargo build --release --target wasm32-unknown-unknown -p sightline-wasm
cp target/wasm32-unknown-unknown/release/sightline_wasm.wasm web/public/sightline_wasm.wasm

# 2. Verify Python GRID streaming pipeline (23 tests) and regenerate synthetic pack
pytest -q
python3 -m sightline demo --out web/public/data/synthetic/tour_pack.json

# 3. Verify WebAssembly + React integration tests (9 tests) and start console
npm --prefix web install
npm --prefix web test
npm --prefix web run dev
```

### Running on the official Cloud9 x GRID starter repository

Clone the official dataset as a sibling directory outside this repository, then run either a fast 40-series spot-check or the full 817-series audit into git-ignored `out/real/`:

```bash
# Fast 40-series verification
python3 -m sightline analyze --data-dir ../stl-hackathon-2026-grid-starter --max-series 40 --out out/real

# Full 817-series VCT & Game Changers validation
python3 -m sightline analyze --data-dir ../stl-hackathon-2026-grid-starter --out out/real
```

## JetBrains PyCharm verification

SightLine includes shared `.idea/` run configurations, the `SightLine Strict` inspection profile, and a headless verification script (`./scripts/inspect_jetbrains.sh`) tested on JetBrains PyCharm Community Edition 2025.2.6.5 (`build PC-252.28539.186`) with `0 ERROR/WARNING findings`. See [docs/JETBRAINS.md](docs/JETBRAINS.md) for exact commands and resolved findings.

## Disclaimer

SightLine is an independent submission for the Cloud9 x JetBrains Sky's The Limit Hackathon 2026. It is not endorsed by or affiliated with Riot Games, Cloud9, JetBrains, or GRID Esports. VALORANT is a registered trademark of Riot Games, Inc. Licensed under the MIT License ([LICENSE](LICENSE)).
