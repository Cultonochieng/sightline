"""Deterministic 3D utility ballistics, floor elevation mesh, and 2D sightline occlusion."""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Optional

from sightline.model import Vec3

GRAVITY_CM_S2 = 980.0
MIN_SMOKE_CHORD_CM = 180.0
COS_65_DEG = math.cos(math.radians(65.0))
COS_18_DEG = math.cos(math.radians(18.0))
WILSON_Z_95 = 1.959963984540054

SMOKE_ABILITIES = frozenset({
    "dark-cover",
    "sky-smoke",
    "nebula",
    "cloudburst",
    "ruse",
    "high-tide",
    "toxic-screen",
    "poison-cloud",
    "cascade",
    "cove",
})

RAY_ABILITIES = frozenset({
    "recon-bolt",
    "zero-point",
    "paranoia",
    "flashpoint",
    "blindside",
    "curveball",
    "flashdrive",
    "guiding-light",
    "leer",
    "fault-line",
    "aftershock",
    "rolling-thunder",
    "haunt",
    "prowler",
    "seize",
    "dizzy",
    "wingman",
})

DASH_ABILITIES = frozenset({
    "tail-wind",
    "tailwind",
    "rendezvous",
    "gatecrash",
    "dismiss",
    "updraft",
    "shrouded-step",
    "refract",
    "lightspeed",
})


@dataclass(frozen=True)
class BallisticLanding:
    """Projected 3D ability landing estimate."""

    land_x: float
    land_y: float
    land_z: float
    flight_time_s: float
    horizontal_dist_cm: float
    effective_radius_cm: float


def classify_ability_mechanic(ability_id: str) -> tuple[int, float, float, float]:
    """Return (mechanic_kind, launch_speed_cm_s, max_range_cm, effect_radius_cm)."""
    key = (ability_id or "").strip().lower()
    if key in SMOKE_ABILITIES or "smoke" in key or "nebula" in key or "cloud" in key:
        radius = 475.0 if "nebula" in key else (325.0 if "cloud" in key else 415.0)
        return 2, 0.0, 3000.0, radius
    if key in DASH_ABILITIES or "dash" in key or "rendezvous" in key or "gatecrash" in key:
        return 3, 0.0, 780.0, 90.0
    if key in RAY_ABILITIES or "flash" in key or "recon" in key or "bolt" in key or "blind" in key:
        is_flash = "flash" in key or "blind" in key or "curve" in key or "leer" in key or "paranoia" in key
        return 1, 3400.0, (1450.0 if is_flash else 3000.0), (950.0 if is_flash else 900.0)
    return 0, 2350.0, 3800.0, 380.0


def estimate_floor_elevation(
    x: float,
    y: float,
    samples: list[Vec3],
    fallback_z: float,
    k: int = 6,
) -> float:
    """Inverse-distance-squared k-NN elevation query z_floor(x, y) in centimetres."""
    if not samples:
        return fallback_z
    dists: list[tuple[float, float]] = []
    for s in samples:
        dx = x - s.x
        dy = y - s.y
        d2 = dx * dx + dy * dy
        if d2 < 1.0:
            return s.z
        dists.append((d2, s.z))
    dists.sort(key=lambda pair: pair[0])
    top = dists[:k]
    w_sum = 0.0
    wz_sum = 0.0
    for d2, z_val in top:
        w = 1.0 / (d2 + 625.0)
        w_sum += w
        wz_sum += w * z_val
    return wz_sum / w_sum if w_sum > 0.0 else fallback_z


def evaluate_floor_mesh_cv_rmse(samples: list[Vec3], max_eval: int = 200) -> float:
    """Compute leave-one-out cross-validation RMSE (cm) of the k-NN walkable elevation mesh."""
    n = len(samples)
    if n < 8:
        return 0.0
    stride = max(1, n // max_eval)
    sq_err = 0.0
    count = 0
    for idx in range(0, n, stride):
        target = samples[idx]
        others = samples[:idx] + samples[idx + 1:]
        pred = estimate_floor_elevation(target.x, target.y, others, target.z)
        diff = pred - target.z
        sq_err += diff * diff
        count += 1
    return math.sqrt(sq_err / count) if count > 0 else 0.0


def project_ability_landing(
    pos: Vec3,
    view: Vec3,
    vel: Vec3,
    mechanic: int,
    launch_speed_cm_s: float,
    max_range_cm: float,
    effect_radius_cm: float,
    bounds: tuple[float, float, float, float],
    floor_samples: list[Vec3],
    chokes: Optional[list[tuple[float, float, float]]] = None,
) -> BallisticLanding:
    """Deterministic Python mirror of sightline-core::project_ability_landing."""
    min_x, min_y, max_x, max_y = bounds
    v_mag = math.sqrt(view.x * view.x + view.y * view.y + view.z * view.z)
    if v_mag > 1e-9:
        vx_u, vy_u, vz_u = view.x / v_mag, view.y / v_mag, view.z / v_mag
    else:
        vx_u, vy_u, vz_u = 1.0, 0.0, 0.0
    h_mag = math.hypot(vx_u, vy_u)
    hx, hy = (vx_u / h_mag, vy_u / h_mag) if h_mag > 1e-9 else (1.0, 0.0)

    if mechanic == 0:
        v0 = launch_speed_cm_s if launch_speed_cm_s > 100.0 else 2350.0
        vx = v0 * vx_u + 0.35 * vel.x
        vy = v0 * vy_u + 0.35 * vel.y
        vz = v0 * vz_u + 0.35 * vel.z
        x, y, z = pos.x, pos.y, pos.z + 115.0
        dt = 0.02
        t = 0.0
        for _ in range(175):
            prev_x, prev_y, prev_z = x, y, z
            prev_floor = estimate_floor_elevation(x, y, floor_samples, pos.z)
            x += vx * dt
            y += vy * dt
            vz -= GRAVITY_CM_S2 * dt
            z += vz * dt
            t += dt
            if x < min_x:
                x, vx = min_x, -vx * 0.45
            elif x > max_x:
                x, vx = max_x, -vx * 0.45
            if y < min_y:
                y, vy = min_y, -vy * 0.45
            elif y > max_y:
                y, vy = max_y, -vy * 0.45
            cur_floor = estimate_floor_elevation(x, y, floor_samples, pos.z)
            if t >= 0.08 and z <= cur_floor:
                prev_gap = prev_z - prev_floor
                cur_gap = z - cur_floor
                denom = prev_gap - cur_gap
                alpha = max(0.0, min(1.0, prev_gap / denom)) if abs(denom) > 1e-6 else 1.0
                lx = prev_x + alpha * (x - prev_x)
                ly = prev_y + alpha * (y - prev_y)
                lz = prev_floor + alpha * (cur_floor - prev_floor)
                lt = (t - dt) + alpha * dt
                return BallisticLanding(
                    lx, ly, lz, lt, math.hypot(lx - pos.x, ly - pos.y), effect_radius_cm
                )
        lz = estimate_floor_elevation(x, y, floor_samples, pos.z)
        return BallisticLanding(x, y, lz, t, math.hypot(x - pos.x, y - pos.y), effect_radius_cm)

    if mechanic == 1:
        max_r = max_range_cm if max_range_cm > 50.0 else 2600.0
        speed = launch_speed_cm_s if launch_speed_cm_s > 100.0 else 3400.0
        steps = 64
        ds = max_r / steps
        lx, ly, lz, dist = pos.x, pos.y, pos.z + 125.0, 0.0
        for i in range(1, steps + 1):
            d = ds * i
            nx = pos.x + vx_u * d
            ny = pos.y + vy_u * d
            nz = pos.z + 125.0 + vz_u * d
            if nx < min_x or nx > max_x or ny < min_y or ny > max_y:
                break
            fl = estimate_floor_elevation(nx, ny, floor_samples, pos.z)
            lx, ly, lz, dist = nx, ny, nz, d
            if vz_u < -0.04 and nz <= fl + 30.0:
                lz = fl
                break
        return BallisticLanding(
            lx, ly, lz, dist / speed, math.hypot(lx - pos.x, ly - pos.y), effect_radius_cm
        )

    if mechanic == 2:
        best_score = -1.0
        best_x = max(min_x, min(max_x, pos.x + hx * 1650.0))
        best_y = max(min_y, min(max_y, pos.y + hy * 1650.0))
        for cx, cy, cw in chokes or []:
            dx, dy = cx - pos.x, cy - pos.y
            dist = math.hypot(dx, dy)
            if dist < 500.0 or dist > 3200.0:
                continue
            cos_a = (dx * hx + dy * hy) / dist
            if cos_a >= COS_18_DEG:
                score = cw * cos_a / (1.0 + abs(dist - 1550.0) / 1400.0)
                if score > best_score:
                    best_score, best_x, best_y = score, cx, cy
        lz = estimate_floor_elevation(best_x, best_y, floor_samples, pos.z)
        rad = effect_radius_cm if effect_radius_cm > 100.0 else 415.0
        return BallisticLanding(
            best_x, best_y, lz, 1.15, math.hypot(best_x - pos.x, best_y - pos.y), rad
        )

    speed_h = math.hypot(vel.x, vel.y)
    dx_u, dy_u = (vel.x / speed_h, vel.y / speed_h) if speed_h > 50.0 else (hx, hy)
    dash_dist = max_range_cm if max_range_cm > 100.0 else 760.0
    lx = max(min_x, min(max_x, pos.x + dx_u * dash_dist))
    ly = max(min_y, min(max_y, pos.y + dy_u * dash_dist))
    lz = estimate_floor_elevation(lx, ly, floor_samples, pos.z)
    return BallisticLanding(lx, ly, lz, 0.42, math.hypot(lx - pos.x, ly - pos.y), 90.0)


def segment_circle_chord(
    ox: float,
    oy: float,
    tx: float,
    ty: float,
    cx: float,
    cy: float,
    radius: float,
) -> tuple[float, float]:
    """Exact analytic chord length and entry parameter s_enter for segment O->T and circle."""
    dx = tx - ox
    dy = ty - oy
    a = dx * dx + dy * dy
    if a < 1e-9 or radius <= 0.0:
        return 0.0, 1.0
    fx = ox - cx
    fy = oy - cy
    b = 2.0 * (fx * dx + fy * dy)
    c = fx * fx + fy * fy - radius * radius
    disc = b * b - 4.0 * a * c
    if disc <= 0.0:
        return 0.0, 1.0
    root = math.sqrt(disc)
    s1 = max(0.0, min(1.0, (-b - root) / (2.0 * a)))
    s2 = max(0.0, min(1.0, (-b + root) / (2.0 * a)))
    if s2 <= s1:
        return 0.0, 1.0
    return (s2 - s1) * math.sqrt(a), s1


def wilson_ci_95(successes: int, trials: int) -> tuple[float, float]:
    """Wilson score 95% confidence interval for binomial proportions."""
    if trials <= 0:
        return 0.0, 1.0
    n = float(trials)
    p = max(0.0, min(1.0, successes / n))
    z2 = WILSON_Z_95 * WILSON_Z_95
    denom = 1.0 + z2 / n
    center = (p + z2 / (2.0 * n)) / denom
    half = (WILSON_Z_95 * math.sqrt((p * (1.0 - p) + z2 / (4.0 * n)) / n)) / denom
    return max(0.0, center - half), min(1.0, center + half)
