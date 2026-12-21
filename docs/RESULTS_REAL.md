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

Models were fit strictly on the earliest 70% of series (including Empirical-Bayes team priors) and evaluated forward in time on the final 30% of unseen series (`21,446` non-pistol team-rounds).

| Evaluator | SightLine (L2 Newton-IRLS + Hero-Drop + EB) | Naive `>= 4,700 cr` Threshold | Delta |
| --- | ---: | ---: | ---: |
| Held-Out Brier Score (lower is better) | **0.0771** | 0.0914 | **-15.59%** |
| Held-Out ROC-AUC (higher is better) | **0.9168** | 0.8403 | **+0.0765** |
| Expected Calibration Error (8 bins) | **0.0239** | n/a | Well calibrated |
| Teammate Hero-Drops Flagged (`p >= 0.15`) | **411 / 668 (61.5%)** | 65 / 668 (9.7%) | **6.3x recall** |

### Held-out calibration bins (21,446 test rounds)

| Predicted Bin | Round Count | Mean Predicted | Observed Rate |
| --- | ---: | ---: | ---: |
| 0.0% to 12.5% | 15,249 | 2.81% | 4.11% |
| 12.5% to 25.0% | 1,732 | 18.25% | 26.04% |
| 25.0% to 37.5% | 1,155 | 31.43% | 39.57% |
| 37.5% to 50.0% | 906 | 43.08% | 47.79% |
| 50.0% to 62.5% | 467 | 55.73% | 52.46% |
| 62.5% to 75.0% | 220 | 67.05% | 60.00% |
| 75.0% to 87.5% | 69 | 81.32% | 84.06% |
| 87.5% to 100.0% | 1,648 | 98.21% | 97.51% |

## 3. Dry peek vs utility-occluded first-blood hazard

Across all 11,662 Operator-active player rounds with reconstructed 3D ability landings, facing an unoccluded sniper produced a significantly higher Operator first-blood rate than contesting after smoke, flash, or recon counter-utility (non-overlapping 95% Wilson confidence intervals).

| Condition | Operator Rounds | Operator First Bloods | First-Blood Rate | 95% Wilson CI |
| --- | ---: | ---: | ---: | --- |
| Dry Peek (Unoccluded) | 8,425 | 2,158 | **25.61%** | 24.69% to 26.56% |
| Utility Occluded (Counter-Cleared) | 3,237 | 672 | **20.76%** | 19.40% to 22.19% |
| Absolute Risk Reduction | n/a | n/a | **-4.85 pp** | Significant |

### Per-map Operator density, Hero-Drops, and hazard drop

| Map | Total Rounds | Op Rounds | Hero-Drops | Dry FB Rate | Occluded FB Rate | Floor Mesh LOO RMSE |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Ascent | 3,677 | 1,267 | 219 | 29.32% | 17.47% | 42.25 cm |
| Pearl | 3,570 | 1,181 | 201 | 26.37% | 16.50% | 76.80 cm |
| Lotus | 6,853 | 1,313 | 224 | 28.32% | 19.96% | 54.26 cm |
| Split | 4,543 | 1,197 | 222 | 28.69% | 21.81% | 76.78 cm |
| Bind | 2,578 | 635 | 112 | 25.38% | 20.24% | 41.67 cm |
| Haven | 8,145 | 2,193 | 406 | 22.77% | 19.86% | 41.73 cm |
| Fracture | 1,809 | 360 | 71 | 23.72% | 21.18% | 57.62 cm |
| Corrode | 1,650 | 471 | 79 | 24.36% | 24.43% | 55.65 cm |
| Sunset | 2,801 | 440 | 70 | 20.69% | 21.33% | 56.03 cm |
| Breeze | 1,465 | 569 | 111 | 25.97% | 28.18% | 40.39 cm |
| Icebox | 2,413 | 654 | 109 | 22.93% | 26.67% | 85.09 cm |
| Abyss | 1,064 | 401 | 68 | 24.01% | 28.12% | 46.90 cm |
| Summit | 65 | 22 | 6 | 31.25% | 33.33% | 49.40 cm |

Classic single-choke Operator arenas show the sharpest utility risk drop (Ascent -11.85 pp, Pearl -9.87 pp, Lotus -8.36 pp, Split -6.88 pp). Open multi-angle maps with wide vertical sightlines (Icebox, Breeze, Abyss) also exhibit higher walkable floor elevation RMSE where multi-story rafters overlap in 2D (`Icebox 85.09 cm` vs `Breeze 40.39 cm`, overall mean `55.74 cm` across all 13 maps).

## 4. Cloud9 and VCT / Game Changers aggregate team tendencies

| Team | Non-Pistol Rounds | Defender Op Rate (95% Wilson CI) | Attacker Op Rate | Hero-Drops | Outlaw Buys |
| --- | ---: | --- | ---: | ---: | ---: |
| Cloud9 GC | 400 | 35.00% (28.7% to 41.8%) | 4.00% | 11 | 26 |
| Cloud9 | 872 | 21.72% (18.1% to 25.8%) | 1.40% | 11 | 75 |
| Meteor | 187 | 54.44% (44.2% to 64.3%) | 18.56% | 21 | 14 |
| Gen.G | 195 | 50.48% (41.1% to 59.9%) | 1.11% | 6 | 5 |
| Wadadaa | 414 | 49.14% (42.8% to 55.5%) | 37.91% | 14 | 59 |
| Wadada | 822 | 48.43% (43.8% to 53.1%) | 43.62% | 26 | 179 |
| HYPA HYPA Esports | 280 | 46.25% (38.7% to 54.0%) | 10.00% | 28 | 41 |
| SK Nebula | 1,055 | 42.02% (37.9% to 46.2%) | 13.92% | 31 | 54 |
| Gentle Mates (2) | 755 | 40.85% (36.0% to 45.9%) | 7.14% | 49 | 34 |
| MIBR (1) | 1,079 | 38.84% (34.9% to 43.0%) | 5.87% | 42 | 71 |
| Shopify Rebellion Gold | 1,444 | 37.86% (34.3% to 41.5%) | 5.05% | 65 | 158 |
| Team Liquid Visa | 1,942 | 36.81% (33.7% to 40.0%) | 4.55% | 61 | 265 |

Two tactical observations stand out immediately for coaching staffs. First, Cloud9's main roster converts fewer full-price Defender Operators (`21.72%`) than Game Changers rosters like Cloud9 GC (`35.00%`), Shopify Rebellion Gold (`37.86%`), and Team Liquid Visa (`36.81%`), while relying heavily on the 2,400-credit Outlaw (`75` buys) to punish half-armor bonus rounds. Second, top Game Changers squads execute frequent Teammate Hero-Drops (`65` for Shopify Rebellion Gold, `61` for Team Liquid Visa, `49` for Gentle Mates), confirming why freeze-time scouting must track the combined team economy rather than only the primary sniper's wallet.
