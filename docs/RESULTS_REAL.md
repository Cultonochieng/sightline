# Official Cloud9 x GRID VALORANT validation results

All metrics below were measured locally by streaming the official Cloud9 x GRID VALORANT event feeds (`val/events_*_grid.jsonl.zst`) joined against the official 3D spatial ability supplements (`val-ability-supplements/*.jsonl.zst`) from a sibling clone outside this repository. Per Section 4(b) of the hackathon dataset license, only aggregate statistical findings are reported here; no raw match files, event streams, or per-player coordinates are committed or deployed.

## 1. Dataset coverage and stream hygiene

| Metric | Measured Value |
| --- | ---: |
| Valid VALORANT series analyzed (`session_valid == True`, excluding corrupt `2855902`) | 817 |
| Parse errors across all 817 series | 0 |
| Total pro rounds reconstructed (after `series-!started-game` rollback filtering) | 40,633 |
| Non-pistol team-rounds evaluated | 73,334 |
| Chronological training split (earliest 70% of series) | 51,888 team-rounds |
| Chronological held-out test split (latest 30% of series, 0 overlap) | 21,446 team-rounds |
| Maps analyzed | 13 |
| Operator kills extracted | 8,181 |
| Operator first bloods | 2,437 |
| Post-shot mobility escapes (`<= 2.8 s` after Operator kill) | 1,201 |
| Median post-shot sniper escape latency | 0.52 s |

## 2. Chronological held-out Operator and Hero-Drop forecasting

Models were fit strictly on the earliest 70% of series (including Empirical-Bayes team priors) and evaluated forward in time on the final 30% of unseen series (`21,446` non-pistol team-rounds). For each team-round, the designated sniper is selected without looking at the current round's post-buy Operator holder: prefer a player who retained an Operator into freeze-time; otherwise use the player with the most Operator rounds earlier in the same series, with sniper-agent and pre-buy credits as tie-breakers; if there is no history, use sniper-agent and pre-buy credits. The current round's `has_operator` value is only the forecast target.

| Evaluator | SightLine (L2 Newton-IRLS + Hero-Drop + EB) | Designated-sniper affordability baseline | Delta / context |
| --- | ---: | ---: | ---: |
| Held-out Brier score (lower is better) | **0.0657** | 0.0798 | **17.62% lower** |
| Held-out ROC-AUC (higher is better) | **0.9437** | 0.8753 | **+0.0684** |
| Expected calibration error (8 bins) | **0.0197** | n/a | — |
| Hero-Drops flagged at `p >= 0.15` | **527 / 668 (78.9%)** | 413 / 668 (61.8%) | See broader baseline below |

For Brier score and ROC-AUC, the baseline assigns 0.98 when the designated player retained an Operator, the training-set affordability rate when that player has at least 4,700 credits, and zero otherwise. Hero-Drop recall uses separate threshold comparisons: the designated-sniper rule flags 413 of 668 drops; a broader rule that flags when any teammate can afford an Operator (or the designated player retained one) flags 660 of 668 (98.8%). SightLine flags 5,684 of all 21,446 held-out rows (26.5%) at `p >= 0.15`. These are recall counts; the broad rule's near-total recall should not be read as a precision comparison.

### Held-out calibration bins (21,446 test rounds)

| Predicted Bin | Round Count | Mean Predicted | Observed Rate |
| --- | ---: | ---: | ---: |
| 0.0% to 12.5% | 15,344 | 2.25% | 3.11% |
| 12.5% to 25.0% | 1,630 | 17.88% | 27.12% |
| 25.0% to 37.5% | 1,129 | 31.38% | 38.26% |
| 37.5% to 50.0% | 731 | 43.18% | 47.06% |
| 50.0% to 62.5% | 381 | 55.76% | 52.49% |
| 62.5% to 75.0% | 183 | 66.99% | 61.20% |
| 75.0% to 87.5% | 26 | 80.40% | 80.77% |
| 87.5% to 100.0% | 2,022 | 98.58% | 97.97% |

## 3. Nearby-utility proxy and Operator first-blood rate

This is an observational comparison, not a causal estimate. For each Operator holder, the classifier marks a round as utility-nearby if an enemy mechanic-1 or mechanic-2 cast occurred before the first kill and its reconstructed landing point was within 1,200 cm of the holder's starting position. It does not establish that the effect had landed or was active before the kill, or account for line of sight. The Wilson intervals overlap, and the overall rates are nearly identical.

| Condition | Operator Rounds | Operator First Bloods | First-Blood Rate | 95% Wilson CI |
| --- | ---: | ---: | ---: | --- |
| No nearby utility cast | 9,673 | 2,345 | **24.24%** | 23.40% to 25.11% |
| Nearby-utility proxy | 1,989 | 485 | **24.38%** | 22.55% to 26.32% |
| Difference (nearby minus none) | n/a | n/a | **+0.14 pp** | Not a causal effect |

### Per-map Operator density, Hero-Drops, and utility-nearby proxy

| Map | Total Rounds | Op Rounds | Hero-Drops | No Nearby-Utility FB Rate | Nearby-Utility Proxy FB Rate | Floor Mesh LOO RMSE |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Ascent | 3,677 | 1,267 | 219 | 25.91% | 22.91% | 42.25 cm |
| Pearl | 3,570 | 1,181 | 201 | 25.36% | 18.18% | 76.80 cm |
| Lotus | 6,853 | 1,313 | 224 | 26.53% | 21.52% | 54.26 cm |
| Split | 4,543 | 1,197 | 222 | 24.90% | 32.09% | 76.78 cm |
| Bind | 2,578 | 635 | 112 | 24.48% | 21.52% | 41.67 cm |
| Haven | 8,145 | 2,193 | 406 | 21.99% | 22.35% | 41.73 cm |
| Fracture | 1,809 | 360 | 71 | 21.76% | 31.58% | 57.62 cm |
| Corrode | 1,650 | 471 | 79 | 25.12% | 21.36% | 55.65 cm |
| Sunset | 2,801 | 440 | 70 | 20.95% | 20.65% | 56.03 cm |
| Breeze | 1,465 | 569 | 111 | 25.38% | 35.48% | 40.39 cm |
| Icebox | 2,413 | 654 | 109 | 23.14% | 28.26% | 85.09 cm |
| Abyss | 1,064 | 401 | 68 | 23.45% | 33.87% | 46.90 cm |
| Summit | 65 | 22 | 6 | 23.53% | 50.00% | 49.40 cm |

The nearby-utility proxy has a higher first-blood rate on 7 of 13 maps; Ascent is lower (22.91% vs 25.91%), but that single-map result does not establish an effect. Open multi-angle maps with wide vertical sightlines (Icebox, Breeze, Abyss) also exhibit higher walkable floor elevation RMSE where multi-story rafters overlap in 2D (`Icebox 85.09 cm` vs `Breeze 40.39 cm`, overall mean `55.74 cm` across all 13 maps).

## 4. Cloud9 and VCT / Game Changers aggregate team tendencies

| Team (feed label) | Non-Pistol Rounds | Defender Op Rate (95% Wilson CI) | Attacker Op Rate | Hero-Drops | Outlaw Buys |
| --- | ---: | --- | ---: | ---: | ---: |
| Cloud9 GC | 400 | 35.00% (28.7% to 41.8%) | 4.00% | 11 | 26 |
| Cloud9 | 872 | 21.72% (18.1% to 25.8%) | 1.40% | 11 | 75 |
| Meteor | 187 | 54.44% (44.2% to 64.3%) | 18.56% | 21 | 14 |
| Gen.G | 195 | 50.48% (41.1% to 59.9%) | 1.11% | 6 | 5 |
| Wadadaa | 1,236 | 48.67% (44.9% to 52.4%) | 41.76% | 40 | 238 |
| HYPA HYPA Esports | 280 | 46.25% (38.7% to 54.0%) | 10.00% | 28 | 41 |
| Berzerkers Dawn | 238 | 42.28% (33.9% to 51.1%) | 6.96% | 12 | 31 |
| SK Nebula | 1,055 | 42.02% (37.9% to 46.2%) | 13.92% | 31 | 54 |
| Shopify Rebellion Gold | 973 | 41.52% (37.1% to 46.1%) | 6.10% | 41 | 98 |
| Gentle Mates (2) | 755 | 40.85% (36.0% to 45.9%) | 7.14% | 49 | 34 |
| Puppy Thieves | 260 | 40.00% (32.4% to 48.1%) | 8.70% | 8 | 34 |
| Meikai Dolls | 186 | 39.18% (30.1% to 49.1%) | 10.11% | 9 | 7 |

Team aggregates are keyed by GRID team ID, with the most recent feed label shown; this combines the `Wadada`/`Wadadaa` spelling variants that previously appeared as separate rows. These are descriptive aggregates, not claims about current roster strategy. The held-out 3D floor mesh cross-validation RMSE remains `55.74 cm` across 13 maps.
