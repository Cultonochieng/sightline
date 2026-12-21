"""Canonical data structures for streaming GRID VALORANT telemetry."""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Optional


@dataclass(frozen=True)
class Vec3:
    """Three-dimensional coordinate or vector in centimetres."""

    x: float
    y: float
    z: float


@dataclass(frozen=True)
class PlayerBuySnapshot:
    """Pre-buy and post-buy freeze-time snapshot for one player in one round."""

    player_id: str
    player_name: str
    team_id: str
    team_name: str
    side: str
    agent: str
    pre_money: float
    pre_loadout: float
    retained_op: bool
    retained_outlaw: bool
    post_money: float
    post_loadout: float
    has_operator: bool
    has_outlaw: bool
    has_marshal: bool
    received_op_drop: bool
    ult_ready: bool
    start_x: float
    start_y: float


@dataclass(frozen=True)
class KillRecord:
    """Single player elimination with weapon, clock offset, and sightline endpoints."""

    t_sec: float
    killer_id: str
    killer_name: str
    killer_team_id: str
    killer_side: str
    victim_id: str
    victim_team_id: str
    weapon: str
    killer_x: float
    killer_y: float
    victim_x: float
    victim_y: float
    is_first_blood: bool


@dataclass(frozen=True)
class AbilityCastRecord:
    """Ability cast joined with optional 3D spatial supplement kinematics."""

    t_sec: float
    grid_event_id: str
    player_id: str
    team_id: str
    side: str
    ability: str
    slot: str
    pos: Vec3
    view: Vec3
    vel: Vec3
    quality: str
    is_low_rate: bool
    has_supplement: bool
    land_x: float = 0.0
    land_y: float = 0.0
    land_z: float = 0.0
    mechanic: int = 0


@dataclass
class RoundRecord:
    """Complete per-round tactical record reconstructed from GRID events."""

    series_id: str
    game_id: str
    map_name: str
    scheduled_start: str
    event_name: str
    round_number: int
    attacker_team_id: str
    attacker_team_name: str
    defender_team_id: str
    defender_team_name: str
    winner_team_id: str = ""
    duration_sec: float = 0.0
    t0_epoch: float = 0.0
    bounds_min_x: float = -8000.0
    bounds_min_y: float = -8000.0
    bounds_max_x: float = 8000.0
    bounds_max_y: float = 8000.0
    players: list[PlayerBuySnapshot] = field(default_factory=list)
    kills: list[KillRecord] = field(default_factory=list)
    casts: list[AbilityCastRecord] = field(default_factory=list)
    floor_samples: list[Vec3] = field(default_factory=list)
    plant_pos: Optional[tuple[float, float]] = None
    post_shot_escapes: list[tuple[str, float, float, float]] = field(default_factory=list)
