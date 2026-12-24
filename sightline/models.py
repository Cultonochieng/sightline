"""Forward-in-time statistical validation, Empirical-Bayes shrinkage, and anti-Op hazard modeling."""

from __future__ import annotations

import math
from collections import defaultdict
from dataclasses import dataclass
from typing import Any, Union

import numpy as np

from sightline.ballistics import (
    evaluate_floor_mesh_cv_rmse,
    wilson_ci_95,
)
from sightline.model import RoundRecord, Vec3


@dataclass(frozen=True)
class TeamRoundSample:
    """One team-side round observation for Freeze-Time Op & Hero-Drop modeling."""

    series_id: str
    scheduled_start: str
    map_name: str
    team_id: str
    team_name: str
    side: str
    round_number: int
    sniper_credits: float
    max_teammate_credits: float
    team_total_credits: float
    retained_op: int
    ult_ready: int
    had_operator: int
    had_outlaw: int
    was_hero_drop: int


def _sigmoid_arr(z: np.ndarray) -> np.ndarray:
    clipped = np.clip(z, -35.0, 35.0)
    return 1.0 / (1.0 + np.exp(-clipped))


def fit_logistic_irls(
    x_mat: np.ndarray,
    y_vec: np.ndarray,
    l2_reg: float = 1.0,
    max_iter: int = 25,
) -> np.ndarray:
    """Deterministic L2-regularized Newton-IRLS logistic regression (numpy only)."""
    n_samples, n_feats = x_mat.shape
    if n_samples == 0:
        return np.zeros(n_feats, dtype=np.float64)
    w = np.zeros(n_feats, dtype=np.float64)
    eye = np.eye(n_feats, dtype=np.float64)
    eye[0, 0] = 0.0  # Do not regularize intercept

    for _ in range(max_iter):
        p = _sigmoid_arr(x_mat @ w)
        weights = np.maximum(p * (1.0 - p), 1e-6)
        grad = x_mat.T @ (p - y_vec) + l2_reg * (eye @ w)
        hess = (x_mat.T * weights) @ x_mat + l2_reg * eye
        try:
            step = np.linalg.solve(hess, grad)
        except np.linalg.LinAlgError:
            step = np.linalg.lstsq(hess, grad, rcond=None)[0]
        # Damped step-halving for guaranteed descent
        alpha = 1.0
        base_loss = _neg_log_likelihood(x_mat, y_vec, w, l2_reg, eye)
        while alpha > 1e-4:
            cand = w - alpha * step
            if _neg_log_likelihood(x_mat, y_vec, cand, l2_reg, eye) <= base_loss + 1e-9:
                w = cand
                break
            alpha *= 0.5
        if float(np.linalg.norm(step)) < 1e-6:
            break
    return w


def _neg_log_likelihood(
    x_mat: np.ndarray,
    y_vec: np.ndarray,
    w: np.ndarray,
    l2_reg: float,
    eye: np.ndarray,
) -> float:
    p = np.clip(_sigmoid_arr(x_mat @ w), 1e-9, 1.0 - 1e-9)
    nll = -float(np.sum(y_vec * np.log(p) + (1.0 - y_vec) * np.log(1.0 - p)))
    pen = 0.5 * l2_reg * float(w @ (eye @ w))
    return nll + pen


def compute_brier(y_true: np.ndarray, y_prob: np.ndarray) -> float:
    """Mean squared probability error."""
    if len(y_true) == 0:
        return 0.0
    return float(np.mean((y_true - y_prob) ** 2))


def compute_roc_auc(y_true: np.ndarray, y_prob: np.ndarray) -> float:
    """Exact rank-based ROC-AUC (Mann-Whitney U statistic)."""
    pos = y_true == 1
    neg = y_true == 0
    n_pos = int(np.sum(pos))
    n_neg = int(np.sum(neg))
    if n_pos == 0 or n_neg == 0:
        return 0.5
    order = np.argsort(y_prob)
    ranks = np.empty_like(order, dtype=np.float64)
    ranks[order] = np.arange(1, len(y_prob) + 1, dtype=np.float64)
    # Handle tied scores cleanly with average rank
    sorted_p = y_prob[order]
    i = 0
    while i < len(sorted_p):
        j = i + 1
        while j < len(sorted_p) and abs(sorted_p[j] - sorted_p[i]) < 1e-12:
            j += 1
        if j - i > 1:
            avg_r = 0.5 * (i + 1 + j)
            ranks[order[i:j]] = avg_r
        i = j
    sum_pos_ranks = float(np.sum(ranks[pos]))
    return (sum_pos_ranks - n_pos * (n_pos + 1) / 2.0) / (n_pos * n_neg)


def compute_calibration_bins(
    y_true: np.ndarray,
    y_prob: np.ndarray,
    n_bins: int = 8,
) -> tuple[list[dict[str, Union[float, int]]], float]:
    """Return reliability calibration bins and Expected Calibration Error (ECE)."""
    bins: list[dict[str, Union[float, int]]] = []
    n = len(y_true)
    if n == 0:
        return bins, 0.0
    ece = 0.0
    edges = np.linspace(0.0, 1.0, n_bins + 1)
    for idx in range(n_bins):
        lo, hi = float(edges[idx]), float(edges[idx + 1])
        mask = (y_prob >= lo) & (y_prob <= hi if idx == n_bins - 1 else y_prob < hi)
        cnt = int(np.sum(mask))
        if cnt == 0:
            continue
        mean_p = float(np.mean(y_prob[mask]))
        obs_r = float(np.mean(y_true[mask]))
        ece += (cnt / n) * abs(obs_r - mean_p)
        bins.append({
            "bin_low": round(lo, 3),
            "bin_high": round(hi, 3),
            "count": cnt,
            "predicted": round(mean_p, 4),
            "observed": round(obs_r, 4),
        })
    return bins, round(ece, 4)


def extract_team_round_samples(rounds: list[RoundRecord]) -> list[TeamRoundSample]:
    """Convert RoundRecords into pre-barrier Freeze-Time team-side forecasting rows."""
    samples: list[TeamRoundSample] = []
    prior_operator_rounds: dict[tuple[str, str, str], int] = defaultdict(int)
    sniper_agents = {"jett", "chamber", "yoru", "waylay", "neon", "raze", "iso"}
    for r in rounds:
        by_team: dict[str, list[Any]] = defaultdict(list)
        for p in r.players:
            by_team[p.team_id].append(p)
        for tid, plist in by_team.items():
            if not plist or r.round_number in (1, 13):
                continue
            # Select from freeze-time state and earlier rounds only, never the current buy outcome.
            retained = [p for p in plist if p.retained_op]
            if retained:
                primary = max(
                    retained,
                    key=lambda p: (
                        prior_operator_rounds[(r.series_id, tid, p.player_id)],
                        1 if p.agent in sniper_agents else 0,
                        p.pre_money,
                        p.player_id,
                    ),
                )
            else:
                history_ranked = sorted(
                    plist,
                    key=lambda p: (
                        prior_operator_rounds[(r.series_id, tid, p.player_id)],
                        1 if p.agent in sniper_agents else 0,
                        p.pre_money,
                        p.player_id,
                    ),
                    reverse=True,
                )
                if prior_operator_rounds[(r.series_id, tid, history_ranked[0].player_id)] > 0:
                    primary = history_ranked[0]
                else:
                    primary = max(
                        plist,
                        key=lambda p: (1 if p.agent in sniper_agents else 0, p.pre_money, p.player_id),
                    )
            others = [p for p in plist if p.player_id != primary.player_id]
            max_tm_money = max((p.pre_money for p in others), default=0.0)
            total_money = sum(p.pre_money for p in plist)
            had_op = 1 if any(p.has_operator for p in plist) else 0
            had_outlaw = 1 if any(p.has_outlaw for p in plist) else 0
            hero_drop = 1 if any(p.received_op_drop for p in plist) else 0

            samples.append(
                TeamRoundSample(
                    series_id=r.series_id,
                    scheduled_start=r.scheduled_start,
                    map_name=r.map_name,
                    team_id=tid,
                    team_name=primary.team_name,
                    side=primary.side,
                    round_number=r.round_number,
                    sniper_credits=primary.pre_money,
                    max_teammate_credits=max_tm_money,
                    team_total_credits=total_money,
                    retained_op=1 if primary.retained_op else 0,
                    ult_ready=1 if primary.ult_ready else 0,
                    had_operator=had_op,
                    had_outlaw=had_outlaw,
                    was_hero_drop=hero_drop,
                )
            )
        for p in r.players:
            if p.has_operator:
                prior_operator_rounds[(r.series_id, p.team_id, p.player_id)] += 1
    return samples


def split_series_chronologically(
    samples: list[TeamRoundSample],
    train_frac: float = 0.70,
) -> tuple[list[TeamRoundSample], list[TeamRoundSample]]:
    """Chronological forward-in-time split strictly by series_id (zero round leakage)."""
    series_dates: dict[str, str] = {}
    for s in samples:
        prev = series_dates.get(s.series_id)
        if prev is None or s.scheduled_start < prev:
            series_dates[s.series_id] = s.scheduled_start
    ordered_sids = [sid for sid, _ in sorted(series_dates.items(), key=lambda kv: (kv[1], kv[0]))]
    if len(ordered_sids) < 2:
        return samples, []
    cut = max(1, min(len(ordered_sids) - 1, int(math.floor(len(ordered_sids) * train_frac))))
    train_sids = set(ordered_sids[:cut])
    train = [s for s in samples if s.series_id in train_sids]
    test = [s for s in samples if s.series_id not in train_sids]
    return train, test


def _build_design_matrix(
    rows: list[TeamRoundSample],
    team_priors: dict[tuple[str, str], float],
    league_priors: dict[tuple[str, str], float],
) -> np.ndarray:
    feats = np.zeros((len(rows), 10), dtype=np.float64)
    for i, s in enumerate(rows):
        can_self = 1.0 if s.sniper_credits >= 4700.0 else 0.0
        self_surplus = max(0.0, (s.sniper_credits - 4700.0) / 2000.0)
        tm_drop_ok = 1.0 if (s.sniper_credits < 4700.0 and s.max_teammate_credits >= 4700.0) else 0.0
        tm_surplus = max(0.0, (s.max_teammate_credits - 4700.0) / 2000.0)
        team_bank = min(3.0, s.team_total_credits / 15000.0)
        is_def = 1.0 if s.side == "defender" else 0.0
        lp = league_priors.get((s.map_name, s.side), 0.14)
        tp = team_priors.get((s.team_id, s.side), lp)
        feats[i] = [
            1.0,
            can_self,
            self_surplus,
            tm_drop_ok,
            tm_surplus,
            team_bank,
            is_def,
            float(s.retained_op),
            float(s.ult_ready),
            tp,
        ]
    return feats


def run_full_validation(rounds: list[RoundRecord]) -> dict[str, Any]:
    """Run complete chronological held-out validation, hazard analysis, and team summaries."""
    samples = extract_team_round_samples(rounds)
    train, test = split_series_chronologically(samples, train_frac=0.70)

    # Compute Empirical-Bayes priors strictly on training split (zero leakage!)
    league_counts: dict[tuple[str, str], list[int]] = defaultdict(lambda: [0, 0])
    team_counts: dict[tuple[str, str], list[int]] = defaultdict(lambda: [0, 0])
    for s in train:
        if s.sniper_credits >= 4700.0 or s.max_teammate_credits >= 4700.0 or s.retained_op:
            league_counts[(s.map_name, s.side)][0] += s.had_operator
            league_counts[(s.map_name, s.side)][1] += 1
            team_counts[(s.team_id, s.side)][0] += s.had_operator
            team_counts[(s.team_id, s.side)][1] += 1

    league_priors: dict[tuple[str, str], float] = {}
    for key, (hits, n) in league_counts.items():
        league_priors[key] = (hits + 1.5) / (n + 10.0)

    k_shrink = 12.0
    team_priors: dict[tuple[str, str], float] = {}
    for (tid, side), (hits, n) in team_counts.items():
        side_hits = sum(v[0] for (_, sd), v in league_counts.items() if sd == side)
        side_n = sum(v[1] for (_, sd), v in league_counts.items() if sd == side)
        base_p = (side_hits / side_n) if side_n > 0 else 0.14
        team_priors[(tid, side)] = (hits + k_shrink * base_p) / (n + k_shrink)

    x_train = _build_design_matrix(train, team_priors, league_priors)
    y_train = np.array([s.had_operator for s in train], dtype=np.float64)
    weights = fit_logistic_irls(x_train, y_train, l2_reg=1.5)

    x_test = _build_design_matrix(test, team_priors, league_priors)
    y_test = np.array([s.had_operator for s in test], dtype=np.float64)
    p_test = _sigmoid_arr(x_test @ weights) if len(test) > 0 else np.array([], dtype=np.float64)

    # Naive baseline: predict constant rate when sniper_credits >= 4700 or retained_op, else 0.0
    train_afford_rate = (
        float(np.mean([s.had_operator for s in train if s.sniper_credits >= 4700.0 or s.retained_op]))
        if any(s.sniper_credits >= 4700.0 or s.retained_op for s in train)
        else 0.25
    )
    p_naive = np.array(
        [
            0.98 if s.retained_op else (train_afford_rate if s.sniper_credits >= 4700.0 else 0.0)
            for s in test
        ],
        dtype=np.float64,
    )

    brier_model = compute_brier(y_test, p_test)
    brier_naive = compute_brier(y_test, p_naive)
    auc_model = compute_roc_auc(y_test, p_test)
    auc_naive = compute_roc_auc(y_test, p_naive)
    cal_bins, ece = compute_calibration_bins(y_test, p_test, n_bins=8)

    # Hero-drop detection recall on held-out test set
    hero_drop_rows = [(s, float(p)) for s, p in zip(test, p_test) if s.was_hero_drop == 1]
    hero_drop_total = len(hero_drop_rows)
    hero_drop_flagged = sum(1 for _, p in hero_drop_rows if p >= 0.15)
    hero_drop_naive_primary_flagged = sum(
        1 for s, _ in hero_drop_rows if s.sniper_credits >= 4700.0 or s.retained_op
    )
    hero_drop_naive_team_flagged = sum(
        1 for s, _ in hero_drop_rows if s.max_teammate_credits >= 4700.0 or s.retained_op
    )
    model_flagged_total = sum(1 for p in p_test if p >= 0.15)

    # Operator lane First-Blood Hazard: Dry Peek vs Counter-Cleared (Utility Occluded)
    dry_fb_hits = 0
    dry_rounds = 0
    occ_fb_hits = 0
    occ_rounds = 0
    op_kills_total = 0
    op_fb_total = 0
    post_shot_escapes_total = 0
    escape_dts: list[float] = []
    map_stats: dict[str, dict[str, int]] = defaultdict(
        lambda: {"rounds": 0, "op_rounds": 0, "hero_drops": 0, "dry_fb": 0, "dry_n": 0, "occ_fb": 0, "occ_n": 0}
    )
    map_floors: dict[str, list[Vec3]] = defaultdict(list)

    for r in rounds:
        ms = map_stats[r.map_name]
        ms["rounds"] += 1
        for fs in r.floor_samples:
            if len(map_floors[r.map_name]) < 320:
                map_floors[r.map_name].append(fs)

        op_players = [p for p in r.players if p.has_operator]
        if any(p.received_op_drop for p in r.players):
            ms["hero_drops"] += 1
        if not op_players:
            continue
        ms["op_rounds"] += 1

        op_team_ids = {p.team_id for p in op_players}
        op_kills = [k for k in r.kills if k.weapon == "operator"]
        op_kills_total += len(op_kills)
        op_fb_kill = next((k for k in op_kills if k.is_first_blood), None)
        if op_fb_kill is not None:
            op_fb_total += 1

        for _, dt_esc, _, _ in r.post_shot_escapes:
            post_shot_escapes_total += 1
            escape_dts.append(dt_esc)

        # Classify utility by its landing point around the starting position, before first contact.
        first_contact_t = min((k.t_sec for k in r.kills), default=18.0)
        for op_p in op_players:
            enemy_casts = [
                c
                for c in r.casts
                if c.team_id != op_p.team_id and c.t_sec < first_contact_t and c.mechanic in (1, 2)
            ]
            occluded = any(
                math.hypot(c.land_x - op_p.start_x, c.land_y - op_p.start_y) <= 1200.0
                for c in enemy_casts
            )

            got_fb = 1 if (op_fb_kill is not None and op_fb_kill.killer_team_id in op_team_ids) else 0
            if occluded:
                occ_rounds += 1
                occ_fb_hits += got_fb
                ms["occ_n"] += 1
                ms["occ_fb"] += got_fb
            else:
                dry_rounds += 1
                dry_fb_hits += got_fb
                ms["dry_n"] += 1
                ms["dry_fb"] += got_fb

    dry_rate = (dry_fb_hits / dry_rounds) if dry_rounds > 0 else 0.0
    occ_rate = (occ_fb_hits / occ_rounds) if occ_rounds > 0 else 0.0
    dry_ci = wilson_ci_95(dry_fb_hits, dry_rounds)
    occ_ci = wilson_ci_95(occ_fb_hits, occ_rounds)

    # Walkable floor elevation mesh leave-one-out CV RMSE per map
    floor_cv_by_map: dict[str, float] = {}
    for m_name, pts in sorted(map_floors.items()):
        if len(pts) >= 20:
            floor_cv_by_map[m_name] = round(evaluate_floor_mesh_cv_rmse(pts, max_eval=120), 2)
    mean_floor_rmse = (
        round(sum(floor_cv_by_map.values()) / len(floor_cv_by_map), 2) if floor_cv_by_map else 0.0
    )

    # Aggregate team profiles (strictly rates, counts, and Wilson 95% CIs; no raw data)
    team_agg: dict[str, dict[str, Any]] = {}
    by_team_samples: dict[str, list[TeamRoundSample]] = defaultdict(list)
    team_names: dict[str, tuple[str, str]] = {}
    for s in samples:
        by_team_samples[s.team_id].append(s)
        current = team_names.get(s.team_id)
        if current is None or s.scheduled_start > current[0]:
            team_names[s.team_id] = (s.scheduled_start, s.team_name)

    for tid, trows in by_team_samples.items():
        if len(trows) < 20:
            continue
        tname = team_names[tid][1]
        def_rows = [s for s in trows if s.side == "defender"]
        atk_rows = [s for s in trows if s.side == "attacker"]
        def_ops = sum(s.had_operator for s in def_rows)
        atk_ops = sum(s.had_operator for s in atk_rows)
        drops = sum(s.was_hero_drop for s in trows)
        outlaws = sum(s.had_outlaw for s in trows)
        d_ci = wilson_ci_95(def_ops, len(def_rows))
        team_agg[tid] = {
            "team": tname,
            "rounds": len(trows),
            "defender_rounds": len(def_rows),
            "defender_op_count": def_ops,
            "defender_op_rate": round(def_ops / len(def_rows), 4) if def_rows else 0.0,
            "defender_op_ci95": [round(d_ci[0], 4), round(d_ci[1], 4)],
            "attacker_op_rate": round(atk_ops / len(atk_rows), 4) if atk_rows else 0.0,
            "hero_drop_count": drops,
            "outlaw_count": outlaws,
        }

    top_teams = sorted(
        (
            {"team_id": tid, **v}
            for tid, v in team_agg.items()
            if "cloud9" in v["team"].lower() or v["rounds"] >= 180
        ),
        key=lambda item: ("cloud9" not in item["team"].lower(), -item["defender_op_rate"]),
    )[:20]

    series_ids = {r.series_id for r in rounds}
    return {
        "coverage": {
            "valid_series": len(series_ids),
            "total_rounds": len(rounds),
            "non_pistol_team_rounds": len(samples),
            "train_rounds": len(train),
            "held_out_test_rounds": len(test),
            "operator_kills": op_kills_total,
            "operator_first_bloods": op_fb_total,
            "post_shot_dash_escapes": post_shot_escapes_total,
            "median_escape_sec": round(float(np.median(escape_dts)), 2) if escape_dts else 0.0,
            "maps_analyzed": len(map_stats),
        },
        "op_forecast_validation": {
            "held_out_brier_model": round(brier_model, 4),
            "held_out_brier_naive_4700": round(brier_naive, 4),
            "brier_improvement_pct": round(
                ((brier_naive - brier_model) / brier_naive * 100.0) if brier_naive > 0 else 0.0, 2
            ),
            "held_out_auc_model": round(auc_model, 4),
            "held_out_auc_naive_4700": round(auc_naive, 4),
            "held_out_ece": ece,
            "calibration_bins": cal_bins,
            "hero_drops_in_test": hero_drop_total,
            "hero_drops_flagged_model": hero_drop_flagged,
            "hero_drop_recall_model": round(hero_drop_flagged / hero_drop_total, 4) if hero_drop_total else 0.0,
            "hero_drops_flagged_naive_primary": hero_drop_naive_primary_flagged,
            "hero_drop_recall_naive_primary": round(
                hero_drop_naive_primary_flagged / hero_drop_total, 4
            ) if hero_drop_total else 0.0,
            "hero_drops_flagged_naive_team": hero_drop_naive_team_flagged,
            "hero_drop_recall_naive_team": round(
                hero_drop_naive_team_flagged / hero_drop_total, 4
            ) if hero_drop_total else 0.0,
            "model_flagged_rounds_at_015": model_flagged_total,
            "model_flag_rate_at_015": round(model_flagged_total / len(test), 4) if test else 0.0,
            "model_weights": [round(float(x), 4) for x in weights],
        },
        "hazard_reduction": {
            "dry_peek_rounds": dry_rounds,
            "dry_peek_fb_hits": dry_fb_hits,
            "dry_peek_fb_rate": round(dry_rate, 4),
            "dry_peek_ci95": [round(dry_ci[0], 4), round(dry_ci[1], 4)],
            "occluded_rounds": occ_rounds,
            "occluded_fb_hits": occ_fb_hits,
            "occluded_fb_rate": round(occ_rate, 4),
            "occluded_ci95": [round(occ_ci[0], 4), round(occ_ci[1], 4)],
            "absolute_risk_drop": round(dry_rate - occ_rate, 4),
        },
        "floor_elevation_cv": {
            "mean_loo_rmse_cm": mean_floor_rmse,
            "by_map_cm": floor_cv_by_map,
        },
        "map_breakdown": {
            m: {
                "rounds": st["rounds"],
                "op_rounds": st["op_rounds"],
                "hero_drops": st["hero_drops"],
                "dry_fb_rate": round(st["dry_fb"] / st["dry_n"], 4) if st["dry_n"] else 0.0,
                "occ_fb_rate": round(st["occ_fb"] / st["occ_n"], 4) if st["occ_n"] else 0.0,
            }
            for m, st in sorted(map_stats.items())
            if st["rounds"] >= 20
        },
        "team_summaries": top_teams,
    }
