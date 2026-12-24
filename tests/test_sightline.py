"""Comprehensive unit and statistical validation suite for SightLine."""

from __future__ import annotations

import json
from dataclasses import replace
from pathlib import Path
from typing import Any

import numpy as np

from sightline.ballistics import (
    classify_ability_mechanic,
    estimate_floor_elevation,
    evaluate_floor_mesh_cv_rmse,
    project_ability_landing,
    segment_circle_chord,
    wilson_ci_95,
)
from sightline.grid_stream import (
    _extract_supplement_kinematics,
    load_valid_series_index,
    parse_series_envelopes,
    read_series_file,
)
from sightline.model import AbilityCastRecord, KillRecord, PlayerBuySnapshot, RoundRecord, Vec3
from sightline.models import (
    compute_brier,
    compute_roc_auc,
    run_full_validation,
    split_series_chronologically,
)
from sightline.synthetic import generate_synthetic_tour_pack


def _make_round_envelopes(
    game_id: str,
    series_id: str = "1001",
    map_name: str = "ascent",
    sniper_pre_money: float = 2400.0,
    teammate_pre_money: float = 6400.0,
    sniper_retained_op: bool = False,
    teammate_drops_op: bool = True,
    teammate_undoes_purchase: bool = False,
    sniper_post_has_op: bool = True,
    sniper_post_has_outlaw: bool = False,
    sniper_post_has_marshal: bool = False,
    include_op_kill: bool = True,
    include_dash_escape: bool = True,
    ability_event_id: str = "ev-ab-1",
) -> list[dict[str, Any]]:
    pre_items_d1 = [{"id": "operator"}] if sniper_retained_op else [{"id": "classic"}]
    post_items_d1: list[dict[str, str]] = []
    if sniper_post_has_op:
        post_items_d1.append({"id": "operator"})
    if sniper_post_has_outlaw:
        post_items_d1.append({"id": "outlaw"})
    if sniper_post_has_marshal:
        post_items_d1.append({"id": "marshal"})
    if not post_items_d1:
        post_items_d1.append({"id": "vandal"})

    envs: list[dict[str, Any]] = [
        {
            "occurredAt": "2026-04-01T12:00:00.000Z",
            "seriesId": series_id,
            "events": [
                {
                    "id": f"start-{game_id}",
                    "type": "series-started-game",
                    "target": {"id": game_id},
                    "includesFullState": True,
                    "seriesState": {
                        "games": [
                            {
                                "id": game_id,
                                "map": {
                                    "name": map_name,
                                    "bounds": {"min": {"x": -4000, "y": -4000}, "max": {"x": 4000, "y": 4000}},
                                },
                                "teams": [
                                    {
                                        "id": "t-atk",
                                        "name": "Alpha",
                                        "side": "attacker",
                                        "players": [
                                            {"id": "p-a1", "name": "EntryA", "character": {"name": "raze"}},
                                            {"id": "p-a2", "name": "SmokeA", "character": {"name": "omen"}},
                                        ],
                                    },
                                    {
                                        "id": "t-def",
                                        "name": "Bravo",
                                        "side": "defender",
                                        "players": [
                                            {"id": "p-d1", "name": "SniperB", "character": {"name": "jett"}},
                                            {"id": "p-d2", "name": "AnchorB", "character": {"name": "cypher"}},
                                        ],
                                    },
                                ],
                            }
                        ]
                    },
                }
            ],
        },
        {
            "occurredAt": "2026-04-01T12:00:05.000Z",
            "seriesId": series_id,
            "events": [
                {
                    "id": f"fs-{game_id}",
                    "type": "round-started-freezetime",
                    "includesFullState": True,
                    "seriesState": {
                        "games": [
                            {
                                "id": game_id,
                                "teams": [
                                    {
                                        "id": "t-atk",
                                        "name": "Alpha",
                                        "side": "attacker",
                                        "players": [
                                            {"id": "p-a1", "name": "EntryA", "money": 4500, "loadoutValue": 800, "inventory": {"items": [{"id": "classic"}]}},
                                            {"id": "p-a2", "name": "SmokeA", "money": 4100, "loadoutValue": 800, "inventory": {"items": [{"id": "classic"}]}},
                                        ],
                                    },
                                    {
                                        "id": "t-def",
                                        "name": "Bravo",
                                        "side": "defender",
                                        "players": [
                                            {"id": "p-d1", "name": "SniperB", "money": sniper_pre_money, "loadoutValue": 900, "inventory": {"items": pre_items_d1}},
                                            {"id": "p-d2", "name": "AnchorB", "money": teammate_pre_money, "loadoutValue": 900, "inventory": {"items": [{"id": "classic"}]}},
                                        ],
                                    },
                                ],
                            }
                        ]
                    },
                }
            ],
        },
    ]

    freeze_events: list[dict[str, Any]] = []
    if teammate_drops_op:
        freeze_events.append({"id": "ev-drop", "type": "player-dropped-item", "actor": {"id": "p-d2"}, "target": {"id": "operator"}})
        if teammate_undoes_purchase:
            freeze_events.append({"id": "ev-undo", "type": "player-!purchased-item", "actor": {"id": "p-d2"}, "target": {"id": "operator"}})
        else:
            freeze_events.append({"id": "ev-pick", "type": "player-pickedUp-item", "actor": {"id": "p-d1"}, "target": {"id": "operator"}})
    if freeze_events:
        envs.append({"occurredAt": "2026-04-01T12:00:12.000Z", "seriesId": series_id, "events": freeze_events})

    envs.append(
        {
            "occurredAt": "2026-04-01T12:00:20.000Z",
            "seriesId": series_id,
            "events": [
                {
                    "id": f"fe-{game_id}",
                    "type": "round-ended-freezetime",
                    "includesFullState": True,
                    "seriesState": {
                        "games": [
                            {
                                "id": game_id,
                                "teams": [
                                    {
                                        "id": "t-atk",
                                        "name": "Alpha",
                                        "side": "attacker",
                                        "players": [
                                            {"id": "p-a1", "name": "EntryA", "money": 600, "loadoutValue": 3900, "position": {"x": -1800, "y": -900}, "inventory": {"items": [{"id": "vandal"}]}},
                                            {"id": "p-a2", "name": "SmokeA", "money": 700, "loadoutValue": 3500, "position": {"x": -1600, "y": -950}, "inventory": {"items": [{"id": "phantom"}]}},
                                        ],
                                    },
                                    {
                                        "id": "t-def",
                                        "name": "Bravo",
                                        "side": "defender",
                                        "players": [
                                            {"id": "p-d1", "name": "SniperB", "money": 800, "loadoutValue": 5700, "position": {"x": -1750, "y": 1350}, "inventory": {"items": post_items_d1}},
                                            {"id": "p-d2", "name": "AnchorB", "money": 900, "loadoutValue": 1600, "position": {"x": 1500, "y": 1200}, "inventory": {"items": [{"id": "sheriff"}]}},
                                        ],
                                    },
                                ],
                            }
                        ]
                    },
                }
            ],
        }
    )

    combat_events: list[dict[str, Any]] = []
    if include_op_kill:
        combat_events.append(
            {
                "id": "ev-kill",
                "type": "player-killed-player",
                "actor": {
                    "id": "p-d1",
                    "stateDelta": {"round": {"weaponKills": {"operator": 1}}},
                    "state": {"game": {"position": {"x": -1750, "y": 1350}}},
                },
                "target": {
                    "id": "p-a1",
                    "state": {"game": {"position": {"x": -1800, "y": -450}}},
                },
            }
        )
    if include_dash_escape:
        combat_events.append(
            {
                "id": ability_event_id,
                "type": "player-used-ability",
                "actor": {"id": "p-d1", "state": {"game": {"position": {"x": -1750, "y": 1350}}}},
                "target": {"id": "tail-wind"},
            }
        )
    if combat_events:
        envs.append({"occurredAt": "2026-04-01T12:00:27.500Z", "seriesId": series_id, "events": combat_events})

    envs.append(
        {
            "occurredAt": "2026-04-01T12:00:35.000Z",
            "seriesId": series_id,
            "events": [
                {"id": f"win-{game_id}", "type": "team-won-round", "actor": {"id": "t-def"}},
                {"id": f"end-{game_id}", "type": "game-ended-round"},
            ],
        }
    )
    return envs


def test_rollback_drops_abandoned_game() -> None:
    envs = _make_round_envelopes("game-bad")
    envs.append(
        {
            "occurredAt": "2026-04-01T12:01:00.000Z",
            "seriesId": "1001",
            "events": [{"id": "rb-1", "type": "series-!started-game", "target": {"id": "game-bad"}}],
        }
    )
    envs.extend(_make_round_envelopes("game-good"))
    rounds = parse_series_envelopes(iter(envs))
    assert len(rounds) == 1
    assert rounds[0].game_id == "game-good"


def test_undone_purchase_clears_drop_state() -> None:
    envs = _make_round_envelopes(
        "game-undo",
        sniper_pre_money=5500.0,
        teammate_drops_op=True,
        teammate_undoes_purchase=True,
        sniper_post_has_op=True,
    )
    rounds = parse_series_envelopes(iter(envs))
    assert len(rounds) == 1
    sniper = next(p for p in rounds[0].players if p.player_id == "p-d1")
    assert sniper.has_operator is True
    assert sniper.received_op_drop is False


def test_multi_session_feed_reset() -> None:
    envs = _make_round_envelopes("g-1")
    envs.append({"occurredAt": "2026-04-01T12:10:00.000Z", "seriesId": "1001", "events": [{"id": "f2", "type": "grid-started-feed"}]})
    envs.extend(_make_round_envelopes("g-2"))
    rounds = parse_series_envelopes(iter(envs))
    assert len(rounds) == 2
    assert rounds[0].round_number == 1
    assert rounds[1].round_number == 1


def test_valid_series_index_filters_corrupt_and_invalid(tmp_path: Path) -> None:
    (tmp_path / "meta").mkdir()
    (tmp_path / "val").mkdir()
    (tmp_path / "meta" / "games.csv").write_text(
        "series_id,title,session_valid\n"
        "2855902,val,True\n"
        "2748743,val,True\n"
        "2748999,val,False\n"
        "2749000,lol,True\n",
        encoding="utf-8",
    )
    (tmp_path / "val" / "series.csv").write_text(
        "series_id,scheduled_start,file,ability_supplement\n"
        "2855902,2026-01-01T00:00:00Z,val/a.jsonl.zst,\n"
        "2748743,2026-01-02T00:00:00Z,val/b.jsonl.zst,\n"
        "2748999,2026-01-03T00:00:00Z,val/c.jsonl.zst,\n",
        encoding="utf-8",
    )
    rows = load_valid_series_index(tmp_path)
    assert [r["series_id"] for r in rows] == ["2748743"]


def test_teammate_hero_drop_explicit_transfer() -> None:
    envs = _make_round_envelopes("g-hd", sniper_pre_money=2100.0, teammate_drops_op=True, sniper_post_has_op=True)
    rounds = parse_series_envelopes(iter(envs))
    sniper = next(p for p in rounds[0].players if p.player_id == "p-d1")
    assert sniper.has_operator is True
    assert sniper.received_op_drop is True


def test_teammate_hero_drop_inferred_low_bank() -> None:
    envs = _make_round_envelopes("g-inf", sniper_pre_money=3100.0, teammate_drops_op=False, sniper_post_has_op=True)
    rounds = parse_series_envelopes(iter(envs))
    sniper = next(p for p in rounds[0].players if p.player_id == "p-d1")
    assert sniper.received_op_drop is True


def test_retained_operator_not_marked_hero_drop() -> None:
    envs = _make_round_envelopes("g-ret", sniper_pre_money=1900.0, sniper_retained_op=True, teammate_drops_op=False, sniper_post_has_op=True)
    rounds = parse_series_envelopes(iter(envs))
    sniper = next(p for p in rounds[0].players if p.player_id == "p-d1")
    assert sniper.retained_op is True
    assert sniper.received_op_drop is False


def test_outlaw_and_marshal_inventory_flags() -> None:
    envs = _make_round_envelopes(
        "g-snipers",
        sniper_pre_money=3200.0,
        teammate_drops_op=False,
        sniper_post_has_op=False,
        sniper_post_has_outlaw=True,
        sniper_post_has_marshal=True,
    )
    rounds = parse_series_envelopes(iter(envs))
    sniper = next(p for p in rounds[0].players if p.player_id == "p-d1")
    assert sniper.has_operator is False
    assert sniper.has_outlaw is True
    assert sniper.has_marshal is True


def test_supplement_quality_gap_exceeded_uses_nearest_frame() -> None:
    rec = {
        "quality": "gap_exceeded",
        "frame_before": {"offset_ms": -950, "position": {"x": 100.0, "y": 200.0, "z": 300.0}, "view": {"x": 1.0, "y": 0.0, "z": 0.0}},
        "frame_after": {"offset_ms": 180, "position": {"x": 550.0, "y": 660.0, "z": 410.0}, "view": {"x": 0.0, "y": 1.0, "z": 0.0}},
        "interpolated": {"position": {"x": 0.0, "y": 0.0, "z": 0.0}},
    }
    res = _extract_supplement_kinematics(rec)
    assert res is not None
    pos, _, _, quality, is_low_rate = res
    assert quality == "gap_exceeded"
    assert is_low_rate is True
    assert abs(pos.x - 550.0) < 1e-6
    assert abs(pos.z - 410.0) < 1e-6


def test_supplement_low_rate_detection_1hz_vs_5hz() -> None:
    rec_5hz = {
        "quality": "ok",
        "frame_before": {"offset_ms": -100},
        "frame_after": {"offset_ms": 100},
        "interpolated": {"position": {"x": 10.0, "y": 20.0, "z": 300.0}, "view": {"x": 1.0, "y": 0.0, "z": 0.0}},
    }
    rec_1hz = {
        "quality": "ok",
        "frame_before": {"offset_ms": -450},
        "frame_after": {"offset_ms": 550},
        "interpolated": {"position": {"x": 10.0, "y": 20.0, "z": 300.0}, "view": {"x": 1.0, "y": 0.0, "z": 0.0}},
    }
    assert _extract_supplement_kinematics(rec_5hz)[4] is False  # type: ignore[index]
    assert _extract_supplement_kinematics(rec_1hz)[4] is True  # type: ignore[index]


def test_supplement_missing_both_falls_back_to_grid_xy() -> None:
    envs = _make_round_envelopes("g-nosupp", ability_event_id="ev-ab-miss")
    supp = {"ev-ab-miss": {"in_grid": True, "grid_event_id": "ev-ab-miss", "quality": "missing_both"}}
    rounds = parse_series_envelopes(iter(envs), supplement_by_event=supp)
    assert len(rounds[0].casts) == 1
    assert rounds[0].casts[0].quality == "grid_only"
    assert rounds[0].casts[0].has_supplement is False


def test_post_shot_dash_escape_tracking() -> None:
    envs = _make_round_envelopes("g-esc", include_op_kill=True, include_dash_escape=True, ability_event_id="ev-dash-1")
    supp = {
        "ev-dash-1": {
            "in_grid": True,
            "grid_event_id": "ev-dash-1",
            "quality": "ok",
            "slot": "E",
            "frame_before": {"offset_ms": -90},
            "frame_after": {"offset_ms": 110},
            "interpolated": {
                "position": {"x": -1750.0, "y": 1350.0, "z": 310.0},
                "view": {"x": 0.0, "y": -1.0, "z": 0.0},
                "velocity": {"x": 450.0, "y": 250.0, "z": 0.0},
            },
        }
    }
    rounds = parse_series_envelopes(iter(envs), supplement_by_event=supp)
    assert len(rounds[0].post_shot_escapes) == 1
    pid, dt_esc, dx, dy = rounds[0].post_shot_escapes[0]
    assert pid == "p-d1"
    assert 0.0 <= dt_esc <= 2.8
    assert dx > 0.0 and dy > 0.0


def test_ballistic_gravity_arc_lands_on_floor_mesh() -> None:
    floor = [Vec3(0.0, 0.0, 300.0), Vec3(2000.0, 0.0, 320.0), Vec3(4000.0, 0.0, 340.0)]
    res = project_ability_landing(
        pos=Vec3(0.0, 0.0, 300.0),
        view=Vec3(0.866, 0.0, 0.5),
        vel=Vec3(0.0, 0.0, 0.0),
        mechanic=0,
        launch_speed_cm_s=2200.0,
        max_range_cm=4500.0,
        effect_radius_cm=380.0,
        bounds=(-5000.0, -5000.0, 5000.0, 5000.0),
        floor_samples=floor,
    )
    expected_z = estimate_floor_elevation(res.land_x, res.land_y, floor, 300.0)
    assert res.horizontal_dist_cm > 1500.0
    assert abs(res.land_z - expected_z) < 5.0
    assert res.flight_time_s > 0.5


def test_ballistic_direct_ray_clamps_bounds() -> None:
    mech, v0, max_r, rad = classify_ability_mechanic("recon-bolt")
    assert mech == 1
    res = project_ability_landing(
        pos=Vec3(0.0, 0.0, 300.0),
        view=Vec3(1.0, 0.0, 0.0),
        vel=Vec3(0.0, 0.0, 0.0),
        mechanic=mech,
        launch_speed_cm_s=v0,
        max_range_cm=max_r,
        effect_radius_cm=rad,
        bounds=(-1000.0, -1000.0, 1200.0, 1000.0),
        floor_samples=[Vec3(0.0, 0.0, 300.0)],
    )
    assert res.land_x <= 1200.0
    assert res.horizontal_dist_cm > 900.0


def test_ballistic_smoke_dome_snaps_to_aimed_choke() -> None:
    chokes = [(1600.0, 50.0, 9.5), (1600.0, 1900.0, 9.9)]
    res = project_ability_landing(
        pos=Vec3(0.0, 0.0, 300.0),
        view=Vec3(1.0, 0.0, 0.0),
        vel=Vec3(0.0, 0.0, 0.0),
        mechanic=2,
        launch_speed_cm_s=0.0,
        max_range_cm=3000.0,
        effect_radius_cm=415.0,
        bounds=(-5000.0, -5000.0, 5000.0, 5000.0),
        floor_samples=[Vec3(1600.0, 50.0, 315.0)],
        chokes=chokes,
    )
    assert abs(res.land_x - 1600.0) < 1e-6
    assert abs(res.land_y - 50.0) < 1e-6


def test_ballistic_displacement_dash_follows_velocity() -> None:
    res = project_ability_landing(
        pos=Vec3(0.0, 0.0, 300.0),
        view=Vec3(1.0, 0.0, 0.0),
        vel=Vec3(0.0, 500.0, 0.0),
        mechanic=3,
        launch_speed_cm_s=0.0,
        max_range_cm=760.0,
        effect_radius_cm=90.0,
        bounds=(-5000.0, -5000.0, 5000.0, 5000.0),
        floor_samples=[Vec3(0.0, 760.0, 300.0)],
    )
    assert abs(res.land_x) < 1e-6
    assert abs(res.land_y - 760.0) < 1e-6


def test_floor_mesh_loo_cv_rmse_low_on_planar_ramp() -> None:
    pts = [Vec3(float(x), float(y), 300.0 + 0.02 * x) for x in range(0, 2000, 250) for y in range(0, 1000, 250)]
    rmse = evaluate_floor_mesh_cv_rmse(pts)
    assert rmse < 15.0


def test_segment_circle_chord_analytic_accuracy() -> None:
    chord, s_enter = segment_circle_chord(0.0, 0.0, 2000.0, 0.0, 1000.0, 0.0, 400.0)
    assert abs(chord - 800.0) < 1e-6
    assert abs(s_enter - 0.3) < 1e-6
    miss_chord, miss_s = segment_circle_chord(0.0, 0.0, 2000.0, 0.0, 1000.0, 900.0, 400.0)
    assert miss_chord == 0.0
    assert miss_s == 1.0


def test_chronological_split_zero_series_leakage() -> None:
    rounds: list[RoundRecord] = []
    for idx in range(10):
        rounds.append(
            RoundRecord(
                series_id=f"s-{idx:02d}",
                game_id=f"g-{idx}",
                map_name="foundry",
                scheduled_start=f"2026-03-{idx + 1:02d}T12:00:00",
                event_name="Test",
                round_number=5,
                attacker_team_id="t1",
                attacker_team_name="T1",
                defender_team_id="t2",
                defender_team_name="T2",
                players=[
                    PlayerBuySnapshot("p1", "Sniper", "t2", "T2", "defender", "jett", 5200.0, 900.0, False, False, 500.0, 5600.0, True, False, False, False, False, 0.0, 0.0),
                    PlayerBuySnapshot("p2", "Supp", "t2", "T2", "defender", "omen", 4200.0, 900.0, False, False, 300.0, 3900.0, False, False, False, False, False, 0.0, 0.0),
                ],
            )
        )
    from sightline.models import extract_team_round_samples

    samples = extract_team_round_samples(rounds)
    train, test = split_series_chronologically(samples, train_frac=0.70)
    train_sids = {s.series_id for s in train}
    test_sids = {s.series_id for s in test}
    assert train_sids.isdisjoint(test_sids)
    assert max(s.scheduled_start for s in train) < min(s.scheduled_start for s in test)


def test_primary_sniper_is_independent_of_current_post_buy_operator_holder() -> None:
    def player(player_id: str, agent: str, pre_money: float, has_operator: bool) -> PlayerBuySnapshot:
        return PlayerBuySnapshot(
            player_id, player_id, "t2", "Bravo", "defender", agent, pre_money, 900.0,
            False, False, 400.0, 5600.0 if has_operator else 3800.0, has_operator,
            False, False, False, False, 0.0, 0.0,
        )

    round_template = RoundRecord(
        series_id="template",
        game_id="g-1",
        map_name="ascent",
        scheduled_start="2026-04-01T12:00:00Z",
        event_name="Test",
        round_number=5,
        attacker_team_id="t1",
        attacker_team_name="Alpha",
        defender_team_id="t2",
        defender_team_name="Bravo",
    )
    rounds = [
        replace(
            round_template,
            series_id="series-a",
            players=[player("p1", "omen", 8000.0, True), player("p2", "jett", 2200.0, False)],
        ),
        replace(
            round_template,
            series_id="series-b",
            players=[player("p1", "omen", 8000.0, False), player("p2", "jett", 2200.0, True)],
        ),
    ]

    from sightline.models import extract_team_round_samples

    samples = [next(s for s in extract_team_round_samples([r]) if s.team_id == "t2") for r in rounds]
    assert samples[0].sniper_credits == samples[1].sniper_credits == 2200.0
    assert samples[0].max_teammate_credits == samples[1].max_teammate_credits == 8000.0
    assert samples[0].had_operator == 1
    assert samples[1].had_operator == 1


def test_primary_sniper_uses_earlier_operator_round_history() -> None:
    def player(player_id: str, agent: str, pre_money: float, has_operator: bool) -> PlayerBuySnapshot:
        return PlayerBuySnapshot(
            player_id, player_id, "t2", "Bravo", "defender", agent, pre_money, 900.0,
            False, False, 400.0, 5600.0 if has_operator else 3800.0, has_operator,
            False, False, False, False, 0.0, 0.0,
        )

    rounds = [
        RoundRecord(
            series_id="history",
            game_id="g-1",
            map_name="ascent",
            scheduled_start="2026-04-01T12:00:00Z",
            event_name="Test",
            round_number=round_number,
            attacker_team_id="t1",
            attacker_team_name="Alpha",
            defender_team_id="t2",
            defender_team_name="Bravo",
            players=[player("p1", "omen", 2200.0, has_operator), player("p2", "jett", 8000.0, False)],
        )
        for round_number, has_operator in ((3, True), (4, True))
    ]
    rounds.append(
        RoundRecord(
            series_id="history",
            game_id="g-1",
            map_name="ascent",
            scheduled_start="2026-04-01T12:00:00Z",
            event_name="Test",
            round_number=5,
            attacker_team_id="t1",
            attacker_team_name="Alpha",
            defender_team_id="t2",
            defender_team_name="Bravo",
            players=[player("p1", "omen", 2200.0, False), player("p2", "jett", 8000.0, True)],
        )
    )

    from sightline.models import extract_team_round_samples

    sample = next(s for s in extract_team_round_samples(rounds) if s.round_number == 5 and s.team_id == "t2")
    assert sample.sniper_credits == 2200.0
    assert sample.max_teammate_credits == 8000.0


def test_retained_operator_takes_precedence_over_prior_holder_history() -> None:
    def player(
        player_id: str,
        agent: str,
        pre_money: float,
        has_operator: bool,
        retained_op: bool = False,
    ) -> PlayerBuySnapshot:
        return PlayerBuySnapshot(
            player_id, player_id, "t2", "Bravo", "defender", agent, pre_money, 900.0,
            retained_op, False, 400.0, 5600.0 if has_operator or retained_op else 3800.0,
            has_operator or retained_op, False, False, False, False, 0.0, 0.0,
        )

    common = {
        "series_id": "retained",
        "game_id": "g-1",
        "map_name": "ascent",
        "scheduled_start": "2026-04-01T12:00:00Z",
        "event_name": "Test",
        "attacker_team_id": "t1",
        "attacker_team_name": "Alpha",
        "defender_team_id": "t2",
        "defender_team_name": "Bravo",
    }
    rounds = [
        RoundRecord(
            **common,
            round_number=3,
            players=[player("p1", "omen", 2200.0, True), player("p2", "jett", 8000.0, False)],
        ),
        RoundRecord(
            **common,
            round_number=5,
            players=[
                player("p1", "omen", 2200.0, False),
                player("p2", "jett", 8000.0, True, retained_op=True),
            ],
        ),
    ]

    from sightline.models import extract_team_round_samples

    sample = next(s for s in extract_team_round_samples(rounds) if s.round_number == 5 and s.team_id == "t2")
    assert sample.sniper_credits == 8000.0
    assert sample.retained_op == 1


def test_prior_operator_history_includes_non_sampled_pistol_rounds() -> None:
    def player(player_id: str, agent: str, pre_money: float, has_operator: bool) -> PlayerBuySnapshot:
        return PlayerBuySnapshot(
            player_id, player_id, "t2", "Bravo", "defender", agent, pre_money, 900.0,
            False, False, 400.0, 5600.0 if has_operator else 3800.0, has_operator,
            False, False, False, False, 0.0, 0.0,
        )

    common = {
        "series_id": "pistol-history",
        "game_id": "g-1",
        "map_name": "ascent",
        "scheduled_start": "2026-04-01T12:00:00Z",
        "event_name": "Test",
        "attacker_team_id": "t1",
        "attacker_team_name": "Alpha",
        "defender_team_id": "t2",
        "defender_team_name": "Bravo",
    }
    rounds = [
        RoundRecord(
            **common,
            round_number=13,
            players=[player("p1", "omen", 2200.0, True), player("p2", "jett", 8000.0, False)],
        ),
        RoundRecord(
            **common,
            round_number=14,
            players=[player("p1", "omen", 2200.0, False), player("p2", "jett", 8000.0, True)],
        ),
    ]

    from sightline.models import extract_team_round_samples

    sample = next(s for s in extract_team_round_samples(rounds) if s.round_number == 14 and s.team_id == "t2")
    assert sample.sniper_credits == 2200.0


def test_operator_occlusion_classification_does_not_depend_on_first_blood() -> None:
    players = [
        PlayerBuySnapshot("p1", "Sniper", "t2", "Bravo", "defender", "jett", 5200.0, 900.0, False, False, 400.0, 5600.0, True, False, False, False, False, 0.0, 0.0),
    ]
    cast = AbilityCastRecord(
        1.0, "cast-1", "enemy", "t1", "attacker", "recon", "signature",
        Vec3(0.0, 0.0, 0.0), Vec3(1.0, 0.0, 0.0), Vec3(0.0, 0.0, 0.0),
        "ok", False, True, 0.0, 0.0, 0.0, 1,
    )

    def hazard_summary(kills: list[KillRecord]) -> dict[str, Any]:
        round_record = RoundRecord(
            series_id="hazard",
            game_id="g-1",
            map_name="ascent",
            scheduled_start="2026-04-01T12:00:00Z",
            event_name="Test",
            round_number=5,
            attacker_team_id="t1",
            attacker_team_name="Alpha",
            defender_team_id="t2",
            defender_team_name="Bravo",
            players=players,
            kills=kills,
            casts=[cast],
        )
        return run_full_validation([round_record])["hazard_reduction"]

    operator_first_blood = KillRecord(
        8.5, "p1", "Sniper", "t2", "defender", "enemy", "t1", "operator",
        3000.0, 0.0, 3500.0, 0.0, True,
    )
    with_operator_first_blood = hazard_summary([operator_first_blood])
    without_operator_first_blood = hazard_summary([])
    assert with_operator_first_blood["occluded_rounds"] == without_operator_first_blood["occluded_rounds"]
    assert with_operator_first_blood["dry_peek_rounds"] == without_operator_first_blood["dry_peek_rounds"]


def test_held_out_irls_beats_naive_4700_and_flags_hero_drops() -> None:
    rng = np.random.default_rng(42)
    rounds: list[RoundRecord] = []
    for s_idx in range(24):
        sid = f"ser-{s_idx:03d}"
        dt_str = f"2026-02-{(s_idx % 28) + 1:02d}T{s_idx:02d}:00:00"
        for r_no in range(3, 18):
            hero_scenario = (r_no % 4 == 0)
            if hero_scenario:
                sniper_bank = float(rng.uniform(1900.0, 3400.0))
                tm_bank = float(rng.uniform(5600.0, 7800.0))
                got_op = bool(rng.random() < 0.78)
                got_drop = got_op
            elif r_no % 3 == 0:
                sniper_bank = float(rng.uniform(5100.0, 7400.0))
                tm_bank = float(rng.uniform(3500.0, 4400.0))
                got_op = bool(rng.random() < 0.72)
                got_drop = False
            else:
                sniper_bank = float(rng.uniform(1800.0, 3900.0))
                tm_bank = float(rng.uniform(2200.0, 4100.0))
                got_op = False
                got_drop = False

            kills = []
            if got_op and (r_no % 2 == 0):
                kills.append(KillRecord(8.5, "p1", "Sniper", "t2", "defender", "pa1", "t1", "operator", 0.0, 1200.0, 0.0, -500.0, True))
            rounds.append(
                RoundRecord(
                    series_id=sid,
                    game_id=f"g-{s_idx}",
                    map_name="ascent",
                    scheduled_start=dt_str,
                    event_name="Synthetic",
                    round_number=r_no,
                    attacker_team_id="t1",
                    attacker_team_name="Alpha",
                    defender_team_id="t2",
                    defender_team_name="Cloud9",
                    players=[
                        PlayerBuySnapshot("p1", "Sniper", "t2", "Cloud9", "defender", "jett", sniper_bank, 900.0, False, False, 400.0, 5600.0 if got_op else 3800.0, got_op, False, False, got_drop, False, 0.0, 1200.0),
                        PlayerBuySnapshot("p2", "Supp", "t2", "Cloud9", "defender", "omen", tm_bank, 900.0, False, False, 400.0, 3200.0, False, False, False, False, False, 200.0, 1100.0),
                    ],
                    kills=kills,
                )
            )

    summary = run_full_validation(rounds)
    val = summary["op_forecast_validation"]
    assert val["held_out_brier_model"] < val["held_out_brier_naive_4700"]
    assert val["held_out_auc_model"] > val["held_out_auc_naive_4700"]
    assert val["hero_drops_in_test"] > 0
    assert val["hero_drops_flagged_model"] > val["hero_drops_flagged_naive_primary"]
    assert 0.0 <= val["model_flag_rate_at_015"] <= 1.0


def test_wilson_ci_95_bounds_and_monotonicity() -> None:
    lo_small, hi_small = wilson_ci_95(5, 10)
    lo_large, hi_large = wilson_ci_95(50, 100)
    assert 0.0 < lo_small < 0.5 < hi_small < 1.0
    assert (hi_large - lo_large) < (hi_small - lo_small)
    assert wilson_ci_95(0, 0) == (0.0, 1.0)
    assert compute_brier(np.array([1.0, 0.0]), np.array([1.0, 0.0])) == 0.0
    assert compute_roc_auc(np.array([0, 1, 0, 1]), np.array([0.1, 0.9, 0.2, 0.8])) == 1.0


def test_synthetic_tour_pack_deterministic_and_parseable(tmp_path: Path) -> None:
    p1 = generate_synthetic_tour_pack(seed=202609)
    p2 = generate_synthetic_tour_pack(seed=202609)
    assert json.dumps(p1, sort_keys=True) == json.dumps(p2, sort_keys=True)
    assert len(p1["arenas"]) == 4
    assert len(p1["teams"]) == 5
    assert len(p1["profiles"]) == 20

    sample_file = tmp_path / "sample.jsonl"
    sample_file.write_text(p1["sample_grid_jsonl"], encoding="utf-8")
    rounds = read_series_file(sample_file)
    assert len(rounds) == 1
    assert any(pl.received_op_drop for pl in rounds[0].players)
    assert any(k.weapon == "operator" and k.is_first_blood for k in rounds[0].kills)
    assert len(rounds[0].post_shot_escapes) == 1


def test_read_series_file_prefilter_ignores_irrelevant_damage_ticks(tmp_path: Path) -> None:
    p1 = generate_synthetic_tour_pack(seed=202609)
    noisy_tick = json.dumps({
        "id": "env-noise",
        "occurredAt": "2026-03-14T19:00:25.000Z",
        "seriesId": "990001",
        "events": [{"id": "dmg-1", "type": "player-damaged-player", "seriesState": {"huge": [0] * 200}}],
    })
    clean_file = tmp_path / "clean.jsonl"
    noisy_file = tmp_path / "noisy.jsonl"
    clean_file.write_text(p1["sample_grid_jsonl"], encoding="utf-8")
    noisy_file.write_text(f"{noisy_tick}\n{p1['sample_grid_jsonl']}\n{noisy_tick}\n", encoding="utf-8")
    assert read_series_file(clean_file) == read_series_file(noisy_file)
