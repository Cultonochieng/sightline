"""Streaming parser for official Cloud9 x GRID VALORANT .jsonl.zst series and ability supplements."""

from __future__ import annotations

import csv
import io
import json
import math
import os
import re
import subprocess
from contextlib import contextmanager
from datetime import datetime
from pathlib import Path
from typing import Any, Iterator, Optional

from sightline.ballistics import classify_ability_mechanic, project_ability_landing
from sightline.model import AbilityCastRecord, KillRecord, PlayerBuySnapshot, RoundRecord, Vec3

SNIPER_WEAPONS = frozenset({"operator", "outlaw", "marshal"})

_RELEVANT_LINE_RE = re.compile(
    r'"(?:grid-started-feed|series-!started-game|series-started-game|'
    r'round-started-freezetime|player-dropped-item|player-pickedUp-item|'
    r'player-!purchased-item|round-ended-freezetime|player-killed-player|'
    r'player-used-ability|player-completed-plantBomb|team-won-round|game-ended-round)"'
)


def default_data_dir() -> Path:
    """Resolve STL_DATA_DIR outside the project repository."""
    return Path(os.environ.get("STL_DATA_DIR", "../stl-hackathon-2026-grid-starter"))


def parse_iso_epoch(raw: str) -> float:
    """Parse UTC ISO-8601 timestamp string to POSIX seconds."""
    if not raw:
        return 0.0
    return datetime.fromisoformat(raw.replace("Z", "+00:00")).timestamp()


@contextmanager
def open_zst_lines(path: Path) -> Iterator[Iterator[str]]:
    """Stream UTF-8 lines from a .jsonl.zst or plain .jsonl file without writing to disk."""
    if path.suffix != ".zst":
        with path.open("r", encoding="utf-8") as fh:
            yield iter(fh)
        return

    try:
        from compression import zstd  # type: ignore[import-not-found]

        with zstd.open(path, "rt", encoding="utf-8") as fh:
            yield iter(fh)
        return
    except ImportError:
        pass

    try:
        import zstandard  # type: ignore[import-not-found]

        with zstandard.open(path, "rt", encoding="utf-8") as fh:
            yield iter(fh)
        return
    except ImportError:
        pass

    proc = subprocess.Popen(
        ["zstd", "-dc", str(path)],
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
    )
    assert proc.stdout is not None
    wrapper = io.TextIOWrapper(proc.stdout, encoding="utf-8")
    try:
        yield iter(wrapper)
    finally:
        wrapper.close()
        proc.wait()


def load_valid_series_index(data_dir: Path) -> list[dict[str, str]]:
    """Read val/series.csv joined against meta/games.csv session_valid flags."""
    games_path = data_dir / "meta" / "games.csv"
    series_path = data_dir / "val" / "series.csv"
    valid_series: set[str] = set()
    if games_path.exists():
        with games_path.open("r", encoding="utf-8", newline="") as fh:
            for row in csv.DictReader(fh):
                if row.get("title") == "val" and row.get("session_valid") == "True":
                    valid_series.add(str(row.get("series_id", "")))

    records: list[dict[str, str]] = []
    if not series_path.exists():
        return records
    with series_path.open("r", encoding="utf-8", newline="") as fh:
        for row in csv.DictReader(fh):
            sid = str(row.get("series_id", ""))
            if sid == "2855902":
                continue
            if valid_series and sid not in valid_series:
                continue
            records.append(dict(row))
    records.sort(key=lambda r: r.get("scheduled_start", ""))
    return records


def _extract_inventory_ids(player_obj: dict[str, Any]) -> set[str]:
    inv = player_obj.get("inventory")
    items: list[Any] = []
    if isinstance(inv, dict):
        items = inv.get("items") or []
    elif isinstance(inv, list):
        items = inv
    found: set[str] = set()
    for item in items:
        if isinstance(item, dict):
            item_id = str(item.get("id") or item.get("name") or "").strip().lower()
            if item_id:
                found.add(item_id)
    return found


def _is_ult_ready(player_obj: dict[str, Any]) -> bool:
    for ab in player_obj.get("abilities") or []:
        if not isinstance(ab, dict):
            continue
        if bool(ab.get("ready")) and str(ab.get("slot", "")).upper() == "ULTIMATE":
            return True
    return False


def _select_game(state: dict[str, Any], game_id: Optional[str]) -> Optional[dict[str, Any]]:
    games = state.get("games") or []
    if not games:
        return None
    if game_id:
        for g in games:
            if str(g.get("id", "")) == game_id:
                return g
    return games[-1]


def _extract_weapon_from_kill(ev: dict[str, Any]) -> str:
    actor = ev.get("actor") or {}
    delta = actor.get("stateDelta") or {}
    for scope in ("round", "game", "series"):
        sub = delta.get(scope) or {}
        wk = sub.get("weaponKills")
        if isinstance(wk, dict) and wk:
            for w_name, count in wk.items():
                if count:
                    return str(w_name).strip().lower()
    details = ev.get("details") or {}
    if isinstance(details.get("weapon"), dict):
        return str(details["weapon"].get("id") or details["weapon"].get("name") or "unknown").lower()
    return "unknown"


def _player_xy(game_obj: Optional[dict[str, Any]], player_id: str) -> Optional[tuple[float, float]]:
    if not game_obj or not player_id:
        return None
    for tm in game_obj.get("teams") or []:
        for p in tm.get("players") or []:
            if str(p.get("id", "")) == player_id:
                pos = p.get("position")
                if isinstance(pos, dict) and "x" in pos and "y" in pos:
                    return float(pos["x"]), float(pos["y"])
    return None


def _actor_or_target_xy(
    node: dict[str, Any],
    game_obj: Optional[dict[str, Any]],
    player_id: str,
) -> Optional[tuple[float, float]]:
    st = node.get("state") or {}
    game_st = st.get("game") or {}
    pos = game_st.get("position") or st.get("position")
    if isinstance(pos, dict) and "x" in pos and "y" in pos:
        return float(pos["x"]), float(pos["y"])
    return _player_xy(game_obj, player_id)


def _load_ability_supplement(supp_path: Optional[Path]) -> dict[str, dict[str, Any]]:
    """Index ability-cast spatial supplement records by grid_event_id."""
    if supp_path is None or not supp_path.exists():
        return {}
    by_event: dict[str, dict[str, Any]] = {}
    with open_zst_lines(supp_path) as lines:
        for line in lines:
            if not line.strip():
                continue
            rec = json.loads(line)
            if not rec.get("in_grid"):
                continue
            eid = rec.get("grid_event_id")
            if eid:
                by_event[str(eid)] = rec
    return by_event


def _extract_supplement_kinematics(
    rec: dict[str, Any],
) -> Optional[tuple[Vec3, Vec3, Vec3, str, bool]]:
    quality = str(rec.get("quality") or "missing_both")
    fb = rec.get("frame_before")
    fa = rec.get("frame_after")
    is_low_rate = False
    if isinstance(fb, dict) and isinstance(fa, dict):
        gap = abs(float(fa.get("offset_ms", 0.0)) - float(fb.get("offset_ms", 0.0)))
        is_low_rate = gap >= 700.0

    src = rec.get("interpolated")
    if quality == "gap_exceeded":
        candidates = [f for f in (fb, fa) if isinstance(f, dict) and f.get("position")]
        if candidates:
            candidates.sort(key=lambda f: abs(float(f.get("offset_ms", 1e9))))
            src = candidates[0]
        else:
            return None
    if not isinstance(src, dict) or not src.get("position"):
        return None
    p = src["position"]
    v = src.get("view") or {"x": 1.0, "y": 0.0, "z": 0.0}
    vel = src.get("velocity") or {"x": 0.0, "y": 0.0, "z": 0.0}
    return (
        Vec3(float(p["x"]), float(p["y"]), float(p.get("z", 0.0))),
        Vec3(float(v["x"]), float(v["y"]), float(v.get("z", 0.0))),
        Vec3(float(vel["x"]), float(vel["y"]), float(vel.get("z", 0.0))),
        quality,
        is_low_rate,
    )


def parse_series_envelopes(
    envelopes: Iterator[dict[str, Any]],
    series_meta: Optional[dict[str, str]] = None,
    supplement_by_event: Optional[dict[str, dict[str, Any]]] = None,
) -> list[RoundRecord]:
    """Parse GRID envelope stream into canonical RoundRecords with rollback and hero-drop tracking."""
    meta = series_meta or {}
    supp = supplement_by_event or {}
    scheduled_start = str(meta.get("scheduled_start", ""))
    event_name = str(meta.get("event", "VCT"))

    rounds: list[RoundRecord] = []
    rolled_back_games: set[str] = set()
    game_id: Optional[str] = None
    map_name = "unknown"
    bounds = (-8000.0, -8000.0, 8000.0, 8000.0)
    round_no = 0
    in_freeze = False

    team_names: dict[str, str] = {}
    team_sides: dict[str, str] = {}
    player_meta: dict[str, tuple[str, str, str]] = {}  # pid -> (name, team_id, agent)
    pre_buy: dict[str, tuple[float, float, set[str], bool]] = {}
    dropped_ops: set[str] = set()  # player IDs who dropped an Op/Outlaw during freeze
    picked_ops: dict[str, str] = {}  # receiver_pid -> weapon dropped by teammate

    cur: Optional[RoundRecord] = None
    round_first_kill_seen = False
    op_kill_times: dict[str, tuple[float, float, float]] = {}  # pid -> (t_kill, kx, ky)
    map_floor_samples: dict[str, list[Vec3]] = {}

    for env in envelopes:
        when = parse_iso_epoch(str(env.get("occurredAt", "")))
        series_id = str(env.get("seriesId") or meta.get("series_id") or "0")
        for ev in env.get("events") or []:
            typ = str(ev.get("type", ""))
            state = ev.get("seriesState") or {}
            actor = ev.get("actor") or {}
            target = ev.get("target") or {}

            if typ == "grid-started-feed":
                cur = None
                in_freeze = False
                round_no = 0
                game_id = None
                continue

            if typ == "series-!started-game":
                gid = str(target.get("id", ""))
                if gid:
                    rolled_back_games.add(gid)
                if cur is not None and cur.game_id == gid:
                    cur = None
                continue

            if typ == "series-started-game":
                tgt_gid = str(target.get("id", ""))
                g = _select_game(state, tgt_gid or None)
                if g:
                    game_id = str(g.get("id", tgt_gid))
                    m_obj = g.get("map") or {}
                    map_name = str(m_obj.get("name", "unknown")).strip().lower()
                    b_obj = m_obj.get("bounds") or {}
                    b_min = b_obj.get("min") or {}
                    b_max = b_obj.get("max") or {}
                    if "x" in b_min and "x" in b_max:
                        bounds = (
                            float(b_min["x"]),
                            float(b_min["y"]),
                            float(b_max["x"]),
                            float(b_max["y"]),
                        )
                    round_no = 0
                    cur = None
            else:
                g = _select_game(state, game_id)

            if g and ev.get("includesFullState"):
                m_obj = g.get("map") or {}
                if m_obj.get("name"):
                    map_name = str(m_obj["name"]).strip().lower()
                b_obj = m_obj.get("bounds") or {}
                b_min = b_obj.get("min") or {}
                b_max = b_obj.get("max") or {}
                if "x" in b_min and "x" in b_max:
                    bounds = (
                        float(b_min["x"]),
                        float(b_min["y"]),
                        float(b_max["x"]),
                        float(b_max["y"]),
                    )
                for tm in g.get("teams") or []:
                    tid = str(tm.get("id", ""))
                    if tid:
                        team_names[tid] = str(tm.get("name", tid))
                        team_sides[tid] = str(tm.get("side", "")).lower()
                    for p in tm.get("players") or []:
                        pid = str(p.get("id", ""))
                        if pid:
                            ch = p.get("character") or {}
                            agent = str(ch.get("name") or ch.get("id") or "unknown").lower()
                            player_meta[pid] = (str(p.get("name", pid)), tid, agent)

            if typ == "round-started-freezetime" and g:
                in_freeze = True
                pre_buy.clear()
                dropped_ops.clear()
                picked_ops.clear()
                for tm in g.get("teams") or []:
                    for p in tm.get("players") or []:
                        pid = str(p.get("id", ""))
                        if pid:
                            inv_ids = _extract_inventory_ids(p)
                            pre_buy[pid] = (
                                float(p.get("money") or 0.0),
                                float(p.get("loadoutValue") or 0.0),
                                inv_ids,
                                _is_ult_ready(p),
                            )
                continue

            if in_freeze and typ == "player-dropped-item":
                item_id = str(target.get("id") or (target.get("state") or {}).get("id") or "").lower()
                if item_id in ("operator", "outlaw"):
                    dropped_ops.add(str(actor.get("id", "")))
                continue

            if in_freeze and typ == "player-pickedUp-item":
                item_id = str(target.get("id") or (target.get("state") or {}).get("id") or "").lower()
                receiver = str(actor.get("id", ""))
                if item_id in ("operator", "outlaw") and dropped_ops and receiver not in dropped_ops:
                    picked_ops[receiver] = item_id
                continue

            if in_freeze and typ == "player-!purchased-item":
                # Undone purchase: clear any stale drop record for this actor
                dropped_ops.discard(str(actor.get("id", "")))
                continue

            if typ == "round-ended-freezetime" and g and game_id:
                in_freeze = False
                round_no += 1
                att_tid = next((t for t, s in team_sides.items() if s == "attacker"), "")
                def_tid = next((t for t, s in team_sides.items() if s == "defender"), "")
                snaps: list[PlayerBuySnapshot] = []
                for tm in g.get("teams") or []:
                    tid = str(tm.get("id", ""))
                    tname = team_names.get(tid, str(tm.get("name", tid)))
                    tside = str(tm.get("side", team_sides.get(tid, ""))).lower()
                    for p in tm.get("players") or []:
                        pid = str(p.get("id", ""))
                        if not pid:
                            continue
                        pname, _, agent = player_meta.get(pid, (str(p.get("name", pid)), tid, "unknown"))
                        post_inv = _extract_inventory_ids(p)
                        p_money, p_load, p_inv, p_ult = pre_buy.get(
                            pid,
                            (float(p.get("money") or 0.0), float(p.get("loadoutValue") or 0.0), set(), _is_ult_ready(p)),
                        )
                        has_op = "operator" in post_inv
                        has_outlaw = "outlaw" in post_inv
                        has_marshal = "marshal" in post_inv
                        ret_op = "operator" in p_inv
                        ret_outlaw = "outlaw" in p_inv
                        post_money = float(p.get("money") or 0.0)
                        # True teammate drop: either explicit drop/pickup event OR holding new Op despite pre_money < 4700
                        inferred_drop = has_op and (not ret_op) and (
                            pid in picked_ops or (p_money < 4700.0 and p_money > 0.0)
                        )
                        pos = p.get("position") or {}
                        snaps.append(
                            PlayerBuySnapshot(
                                player_id=pid,
                                player_name=pname,
                                team_id=tid,
                                team_name=tname,
                                side=tside,
                                agent=agent,
                                pre_money=p_money,
                                pre_loadout=p_load,
                                retained_op=ret_op,
                                retained_outlaw=ret_outlaw,
                                post_money=post_money,
                                post_loadout=float(p.get("loadoutValue") or 0.0),
                                has_operator=has_op,
                                has_outlaw=has_outlaw,
                                has_marshal=has_marshal,
                                received_op_drop=inferred_drop,
                                ult_ready=p_ult,
                                start_x=float(pos.get("x", 0.0)),
                                start_y=float(pos.get("y", 0.0)),
                            )
                        )
                cur = RoundRecord(
                    series_id=series_id,
                    game_id=game_id,
                    map_name=map_name,
                    scheduled_start=scheduled_start or str(env.get("occurredAt", ""))[:19],
                    event_name=event_name,
                    round_number=round_no,
                    attacker_team_id=att_tid,
                    attacker_team_name=team_names.get(att_tid, att_tid),
                    defender_team_id=def_tid,
                    defender_team_name=team_names.get(def_tid, def_tid),
                    t0_epoch=when,
                    bounds_min_x=bounds[0],
                    bounds_min_y=bounds[1],
                    bounds_max_x=bounds[2],
                    bounds_max_y=bounds[3],
                    players=snaps,
                )
                round_first_kill_seen = False
                op_kill_times.clear()
                continue

            if cur is None:
                continue

            t_rel = max(0.0, when - cur.t0_epoch)

            if typ == "player-killed-player":
                kid = str(actor.get("id", ""))
                vid = str(target.get("id", ""))
                k_xy = _actor_or_target_xy(actor, g, kid)
                v_xy = _actor_or_target_xy(target, g, vid)
                if k_xy and v_xy:
                    k_name, k_tid, _ = player_meta.get(kid, (kid, "", "unknown"))
                    _, v_tid, _ = player_meta.get(vid, (vid, "", "unknown"))
                    weapon = _extract_weapon_from_kill(ev)
                    is_fb = not round_first_kill_seen
                    round_first_kill_seen = True
                    cur.kills.append(
                        KillRecord(
                            t_sec=t_rel,
                            killer_id=kid,
                            killer_name=k_name,
                            killer_team_id=k_tid,
                            killer_side=team_sides.get(k_tid, ""),
                            victim_id=vid,
                            victim_team_id=v_tid,
                            weapon=weapon,
                            killer_x=k_xy[0],
                            killer_y=k_xy[1],
                            victim_x=v_xy[0],
                            victim_y=v_xy[1],
                            is_first_blood=is_fb,
                        )
                    )
                    if weapon in SNIPER_WEAPONS:
                        op_kill_times[kid] = (t_rel, k_xy[0], k_xy[1])
                continue

            if typ == "player-used-ability":
                pid = str(actor.get("id", ""))
                eid = str(ev.get("id", ""))
                ab_name = str(target.get("id") or (target.get("state") or {}).get("id") or "unknown").lower()
                _, ptid, _ = player_meta.get(pid, (pid, "", "unknown"))
                pside = team_sides.get(ptid, "")

                supp_rec = supp.get(eid)
                kin = _extract_supplement_kinematics(supp_rec) if supp_rec else None
                if kin is not None:
                    pos3, view3, vel3, quality, is_low_rate = kin
                    slot = str(supp_rec.get("slot", "")) if supp_rec else ""
                    has_supp = True
                    fl_list = map_floor_samples.setdefault(cur.map_name, [])
                    if len(fl_list) < 240:
                        fl_list.append(pos3)
                    cur.floor_samples.append(pos3)
                else:
                    xy = _actor_or_target_xy(actor, g, pid)
                    if xy is None:
                        continue
                    pos3 = Vec3(xy[0], xy[1], 0.0)
                    view3 = Vec3(1.0, 0.0, 0.0)
                    vel3 = Vec3(0.0, 0.0, 0.0)
                    quality = "grid_only"
                    is_low_rate = False
                    slot = ""
                    has_supp = False

                mech, v0, max_r, rad = classify_ability_mechanic(ab_name)
                land = project_ability_landing(
                    pos=pos3,
                    view=view3,
                    vel=vel3,
                    mechanic=mech,
                    launch_speed_cm_s=v0,
                    max_range_cm=max_r,
                    effect_radius_cm=rad,
                    bounds=(cur.bounds_min_x, cur.bounds_min_y, cur.bounds_max_x, cur.bounds_max_y),
                    floor_samples=map_floor_samples.get(cur.map_name, []),
                )
                cur.casts.append(
                    AbilityCastRecord(
                        t_sec=t_rel,
                        grid_event_id=eid,
                        player_id=pid,
                        team_id=ptid,
                        side=pside,
                        ability=ab_name,
                        slot=slot,
                        pos=pos3,
                        view=view3,
                        vel=vel3,
                        quality=quality,
                        is_low_rate=is_low_rate,
                        has_supplement=has_supp,
                        land_x=land.land_x,
                        land_y=land.land_y,
                        land_z=land.land_z,
                        mechanic=mech,
                    )
                )
                if pid in op_kill_times and mech == 3:
                    kt, kx, ky = op_kill_times[pid]
                    dt_esc = t_rel - kt
                    if 0.0 <= dt_esc <= 2.8:
                        cur.post_shot_escapes.append(
                            (pid, dt_esc, land.land_x - kx, land.land_y - ky)
                        )
                continue

            if typ == "player-completed-plantBomb":
                pid = str(actor.get("id", ""))
                xy = _actor_or_target_xy(actor, g, pid)
                if xy:
                    cur.plant_pos = xy
                continue

            if typ == "team-won-round":
                cur.winner_team_id = str(actor.get("id", ""))
                cur.duration_sec = t_rel
                continue

            if typ == "game-ended-round":
                cur.duration_sec = max(cur.duration_sec, t_rel)
                rounds.append(cur)
                cur = None
                in_freeze = False

    return [r for r in rounds if r.game_id not in rolled_back_games]


def read_series_file(
    feed_path: Path,
    series_meta: Optional[dict[str, str]] = None,
    supp_path: Optional[Path] = None,
) -> list[RoundRecord]:
    """Stream one compressed GRID series file and optional 3D ability supplement."""
    supp = _load_ability_supplement(supp_path)
    with open_zst_lines(feed_path) as lines:
        envelopes = (json.loads(line) for line in lines if _RELEVANT_LINE_RE.search(line))
        return parse_series_envelopes(envelopes, series_meta=series_meta, supplement_by_event=supp)


def sightline_distance_cm(kill: KillRecord) -> float:
    """Euclidean 2D engagement distance in centimetres."""
    return math.hypot(kill.victim_x - kill.killer_x, kill.victim_y - kill.killer_y)
