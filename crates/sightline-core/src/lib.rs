#![no_std]

#[cfg(test)]
extern crate std;

pub const GRAVITY_CM_S2: f64 = 980.0;
pub const MIN_SMOKE_CHORD_CM: f64 = 180.0;
pub const COS_65_DEG: f64 = 0.42261826174069944;
pub const COS_18_DEG: f64 = 0.9510565162951535;
pub const WILSON_Z_95: f64 = 1.959963984540054;
const LN_2: f64 = 0.6931471805599453;

#[inline]
pub fn abs_f64(x: f64) -> f64 {
    if x < 0.0 { -x } else { x }
}

#[inline]
pub fn clamp_f64(x: f64, lo: f64, hi: f64) -> f64 {
    if x < lo {
        lo
    } else if x > hi {
        hi
    } else {
        x
    }
}

/// Deterministic IEEE-754 Newton-Raphson square root with full f64 precision.
pub fn sqrt_f64(x: f64) -> f64 {
    if x <= 0.0 || x.is_nan() {
        return 0.0;
    }
    let mut y = f64::from_bits((x.to_bits() >> 1) + (0x3ff0_0000_0000_0000u64 >> 1));
    let mut i = 0;
    while i < 7 {
        y = 0.5 * (y + x / y);
        i += 1;
    }
    y
}

/// Range-reduced deterministic exp(x) accurate to <1e-13 across [-700, 700].
pub fn exp_f64(x: f64) -> f64 {
    if x < -700.0 {
        return 0.0;
    }
    if x > 700.0 {
        return f64::from_bits(0x7fef_ffff_ffff_ffff);
    }
    let k_float = if x >= 0.0 {
        (x / LN_2 + 0.5) as i64
    } else {
        (x / LN_2 - 0.5) as i64
    };
    let r = x - (k_float as f64) * LN_2;
    let mut term = 1.0;
    let mut sum = 1.0;
    let mut n = 1;
    while n <= 12 {
        term *= r / (n as f64);
        sum += term;
        n += 1;
    }
    let biased = (k_float + 1023) as u64;
    let scale = f64::from_bits(biased << 52);
    sum * scale
}

/// Numerically stable logistic sigmoid.
#[inline]
pub fn sigmoid(z: f64) -> f64 {
    if z >= 0.0 {
        1.0 / (1.0 + exp_f64(-z))
    } else {
        let ez = exp_f64(z);
        ez / (1.0 + ez)
    }
}

#[derive(Copy, Clone, Debug, PartialEq)]
pub struct Vec3 {
    pub x: f64,
    pub y: f64,
    pub z: f64,
}

#[derive(Copy, Clone, Debug, PartialEq)]
pub struct ArenaBounds {
    pub min_x: f64,
    pub min_y: f64,
    pub max_x: f64,
    pub max_y: f64,
}

#[derive(Copy, Clone, Debug, PartialEq)]
pub struct FloorSample {
    pub x: f64,
    pub y: f64,
    pub z: f64,
}

#[derive(Copy, Clone, Debug, PartialEq)]
pub struct ChokePoint {
    pub x: f64,
    pub y: f64,
    pub weight: f64,
}

#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum MechanicKind {
    GravityArc = 0,
    DirectLineRay = 1,
    ChokeDomeSmoke = 2,
    DisplacementDash = 3,
}

impl MechanicKind {
    pub fn from_u32(v: u32) -> Self {
        match v {
            0 => Self::GravityArc,
            1 => Self::DirectLineRay,
            2 => Self::ChokeDomeSmoke,
            _ => Self::DisplacementDash,
        }
    }
}

#[derive(Copy, Clone, Debug, PartialEq)]
pub struct BallisticInput {
    pub pos: Vec3,
    pub view: Vec3,
    pub vel: Vec3,
    pub mechanic: MechanicKind,
    pub launch_speed_cm_s: f64,
    pub max_range_cm: f64,
    pub effect_radius_cm: f64,
}

#[derive(Copy, Clone, Debug, PartialEq)]
pub struct BallisticResult {
    pub land_x: f64,
    pub land_y: f64,
    pub land_z: f64,
    pub flight_time_s: f64,
    pub horizontal_dist_cm: f64,
    pub effective_radius_cm: f64,
}

/// Inverse-distance-squared k-NN floor elevation estimator z_floor(x, y)
/// derived from walkable player position.z samples (zero external 3D map mesh needed).
pub fn estimate_floor_elevation(x: f64, y: f64, samples: &[FloorSample], fallback_z: f64) -> f64 {
    if samples.is_empty() {
        return fallback_z;
    }
    const K: usize = 6;
    let mut best_d2 = [f64::INFINITY; K];
    let mut best_z = [fallback_z; K];
    let mut count = 0usize;

    for s in samples {
        let dx = x - s.x;
        let dy = y - s.y;
        let d2 = dx * dx + dy * dy;
        if d2 < 1.0 {
            return s.z;
        }
        if count < K {
            best_d2[count] = d2;
            best_z[count] = s.z;
            count += 1;
        } else {
            let mut worst_idx = 0usize;
            let mut worst_val = best_d2[0];
            let mut j = 1usize;
            while j < K {
                if best_d2[j] > worst_val {
                    worst_val = best_d2[j];
                    worst_idx = j;
                }
                j += 1;
            }
            if d2 < worst_val {
                best_d2[worst_idx] = d2;
                best_z[worst_idx] = s.z;
            }
        }
    }

    let mut w_sum = 0.0;
    let mut wz_sum = 0.0;
    let mut i = 0usize;
    while i < count {
        let w = 1.0 / (best_d2[i] + 625.0);
        w_sum += w;
        wz_sum += w * best_z[i];
        i += 1;
    }
    if w_sum > 0.0 { wz_sum / w_sum } else { fallback_z }
}

/// Reconstruct 3D ability landing coordinates from caster position, aim vector, and velocity.
pub fn project_ability_landing(
    input: &BallisticInput,
    bounds: &ArenaBounds,
    floor_samples: &[FloorSample],
    chokes: &[ChokePoint],
) -> BallisticResult {
    let v_mag = sqrt_f64(
        input.view.x * input.view.x + input.view.y * input.view.y + input.view.z * input.view.z,
    );
    let (vx_u, vy_u, vz_u) = if v_mag > 1e-9 {
        (input.view.x / v_mag, input.view.y / v_mag, input.view.z / v_mag)
    } else {
        (1.0, 0.0, 0.0)
    };
    let h_mag = sqrt_f64(vx_u * vx_u + vy_u * vy_u);
    let (hx, hy) = if h_mag > 1e-9 {
        (vx_u / h_mag, vy_u / h_mag)
    } else {
        (1.0, 0.0)
    };

    match input.mechanic {
        MechanicKind::GravityArc => {
            let v0 = if input.launch_speed_cm_s > 100.0 {
                input.launch_speed_cm_s
            } else {
                2350.0
            };
            let mut vx = v0 * vx_u + 0.35 * input.vel.x;
            let mut vy = v0 * vy_u + 0.35 * input.vel.y;
            let mut vz = v0 * vz_u + 0.35 * input.vel.z;
            // Release from approximate shoulder height (+115 cm above floor sample)
            let mut x = input.pos.x;
            let mut y = input.pos.y;
            let mut z = input.pos.z + 115.0;
            let dt = 0.02;
            let mut t = 0.0;

            let mut step = 0usize;
            while step < 175 {
                let prev_x = x;
                let prev_y = y;
                let prev_z = z;
                let prev_floor = estimate_floor_elevation(x, y, floor_samples, input.pos.z);

                x += vx * dt;
                y += vy * dt;
                vz -= GRAVITY_CM_S2 * dt;
                z += vz * dt;
                t += dt;

                // Elastic wall bounce damping if hitting arena outer boundary
                if x < bounds.min_x {
                    x = bounds.min_x;
                    vx = -vx * 0.45;
                } else if x > bounds.max_x {
                    x = bounds.max_x;
                    vx = -vx * 0.45;
                }
                if y < bounds.min_y {
                    y = bounds.min_y;
                    vy = -vy * 0.45;
                } else if y > bounds.max_y {
                    y = bounds.max_y;
                    vy = -vy * 0.45;
                }

                let cur_floor = estimate_floor_elevation(x, y, floor_samples, input.pos.z);
                if t >= 0.08 && z <= cur_floor {
                    let prev_gap = prev_z - prev_floor;
                    let cur_gap = z - cur_floor;
                    let denom = prev_gap - cur_gap;
                    let alpha = if abs_f64(denom) > 1e-6 {
                        clamp_f64(prev_gap / denom, 0.0, 1.0)
                    } else {
                        1.0
                    };
                    let lx = prev_x + alpha * (x - prev_x);
                    let ly = prev_y + alpha * (y - prev_y);
                    let lz = prev_floor + alpha * (cur_floor - prev_floor);
                    let lt = (t - dt) + alpha * dt;
                    let hdist = sqrt_f64((lx - input.pos.x) * (lx - input.pos.x) + (ly - input.pos.y) * (ly - input.pos.y));
                    return BallisticResult {
                        land_x: lx,
                        land_y: ly,
                        land_z: lz,
                        flight_time_s: lt,
                        horizontal_dist_cm: hdist,
                        effective_radius_cm: input.effect_radius_cm,
                    };
                }
                step += 1;
            }
            let hdist = sqrt_f64((x - input.pos.x) * (x - input.pos.x) + (y - input.pos.y) * (y - input.pos.y));
            BallisticResult {
                land_x: x,
                land_y: y,
                land_z: estimate_floor_elevation(x, y, floor_samples, input.pos.z),
                flight_time_s: t,
                horizontal_dist_cm: hdist,
                effective_radius_cm: input.effect_radius_cm,
            }
        }
        MechanicKind::DirectLineRay => {
            let max_r = if input.max_range_cm > 50.0 {
                input.max_range_cm
            } else {
                2600.0
            };
            let speed = if input.launch_speed_cm_s > 100.0 {
                input.launch_speed_cm_s
            } else {
                3400.0
            };
            let steps = 64usize;
            let ds = max_r / (steps as f64);
            let mut lx = input.pos.x;
            let mut ly = input.pos.y;
            let mut lz = input.pos.z + 125.0;
            let mut dist = 0.0;
            let mut i = 1usize;
            while i <= steps {
                let d = ds * (i as f64);
                let nx = input.pos.x + vx_u * d;
                let ny = input.pos.y + vy_u * d;
                let nz = input.pos.z + 125.0 + vz_u * d;
                if nx < bounds.min_x || nx > bounds.max_x || ny < bounds.min_y || ny > bounds.max_y {
                    break;
                }
                let fl = estimate_floor_elevation(nx, ny, floor_samples, input.pos.z);
                lx = nx;
                ly = ny;
                lz = nz;
                dist = d;
                if vz_u < -0.04 && nz <= fl + 30.0 {
                    lz = fl;
                    break;
                }
                i += 1;
            }
            let hdist = sqrt_f64((lx - input.pos.x) * (lx - input.pos.x) + (ly - input.pos.y) * (ly - input.pos.y));
            BallisticResult {
                land_x: lx,
                land_y: ly,
                land_z: lz,
                flight_time_s: dist / speed,
                horizontal_dist_cm: hdist,
                effective_radius_cm: input.effect_radius_cm,
            }
        }
        MechanicKind::ChokeDomeSmoke => {
            let mut best_score = -1.0;
            let mut best_x = clamp_f64(input.pos.x + hx * 1650.0, bounds.min_x, bounds.max_x);
            let mut best_y = clamp_f64(input.pos.y + hy * 1650.0, bounds.min_y, bounds.max_y);
            for ch in chokes {
                let dx = ch.x - input.pos.x;
                let dy = ch.y - input.pos.y;
                let dist = sqrt_f64(dx * dx + dy * dy);
                if dist < 500.0 || dist > 3200.0 {
                    continue;
                }
                let cos_a = (dx * hx + dy * hy) / dist;
                if cos_a >= COS_18_DEG {
                    let score = ch.weight * cos_a / (1.0 + abs_f64(dist - 1550.0) / 1400.0);
                    if score > best_score {
                        best_score = score;
                        best_x = ch.x;
                        best_y = ch.y;
                    }
                }
            }
            let lz = estimate_floor_elevation(best_x, best_y, floor_samples, input.pos.z);
            let hdist = sqrt_f64((best_x - input.pos.x) * (best_x - input.pos.x) + (best_y - input.pos.y) * (best_y - input.pos.y));
            BallisticResult {
                land_x: best_x,
                land_y: best_y,
                land_z: lz,
                flight_time_s: 1.15,
                horizontal_dist_cm: hdist,
                effective_radius_cm: if input.effect_radius_cm > 100.0 {
                    input.effect_radius_cm
                } else {
                    415.0
                },
            }
        }
        MechanicKind::DisplacementDash => {
            let speed_h = sqrt_f64(input.vel.x * input.vel.x + input.vel.y * input.vel.y);
            let (dx_u, dy_u) = if speed_h > 50.0 {
                (input.vel.x / speed_h, input.vel.y / speed_h)
            } else {
                (hx, hy)
            };
            let dash_dist = if input.max_range_cm > 100.0 {
                input.max_range_cm
            } else {
                760.0
            };
            let lx = clamp_f64(input.pos.x + dx_u * dash_dist, bounds.min_x, bounds.max_x);
            let ly = clamp_f64(input.pos.y + dy_u * dash_dist, bounds.min_y, bounds.max_y);
            let lz = estimate_floor_elevation(lx, ly, floor_samples, input.pos.z);
            let hdist = sqrt_f64((lx - input.pos.x) * (lx - input.pos.x) + (ly - input.pos.y) * (ly - input.pos.y));
            BallisticResult {
                land_x: lx,
                land_y: ly,
                land_z: lz,
                flight_time_s: 0.42,
                horizontal_dist_cm: hdist,
                effective_radius_cm: 90.0,
            }
        }
    }
}

#[derive(Copy, Clone, Debug, PartialEq)]
pub struct SightlineRay {
    pub ox: f64,
    pub oy: f64,
    pub tx: f64,
    pub ty: f64,
    pub weight: f64,
}

#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum UtilityPuckKind {
    SmokeDome = 0,
    ReconPulse = 1,
    PopFlash = 2,
}

impl UtilityPuckKind {
    pub fn from_u32(v: u32) -> Self {
        match v {
            0 => Self::SmokeDome,
            1 => Self::ReconPulse,
            _ => Self::PopFlash,
        }
    }
}

#[derive(Copy, Clone, Debug, PartialEq)]
pub struct UtilityPuck {
    pub x: f64,
    pub y: f64,
    pub radius_cm: f64,
    pub kind: UtilityPuckKind,
    pub cast_t: f64,
    pub bloom_delay: f64,
    pub duration: f64,
}

#[derive(Copy, Clone, Debug, PartialEq)]
pub struct OcclusionReport {
    pub dry_hazard: f64,
    pub min_hazard: f64,
    pub hazard_reduction: f64,
    pub window_start_s: f64,
    pub window_end_s: f64,
    pub window_duration_s: f64,
    pub rays_severed_fraction: f64,
}

/// Exact analytic chord length and entry parameter s_enter in [0, 1]
/// for segment O -> T intersecting circle (cx, cy, r).
pub fn segment_circle_intersection(
    ox: f64,
    oy: f64,
    tx: f64,
    ty: f64,
    cx: f64,
    cy: f64,
    r: f64,
) -> (f64, f64) {
    let dx = tx - ox;
    let dy = ty - oy;
    let a = dx * dx + dy * dy;
    if a < 1e-9 || r <= 0.0 {
        return (0.0, 1.0);
    }
    let fx = ox - cx;
    let fy = oy - cy;
    let b = 2.0 * (fx * dx + fy * dy);
    let c = fx * fx + fy * fy - r * r;
    let disc = b * b - 4.0 * a * c;
    if disc <= 0.0 {
        return (0.0, 1.0);
    }
    let root = sqrt_f64(disc);
    let s1 = (-b - root) / (2.0 * a);
    let s2 = (-b + root) / (2.0 * a);
    let c1 = clamp_f64(s1, 0.0, 1.0);
    let c2 = clamp_f64(s2, 0.0, 1.0);
    if c2 <= c1 {
        return (0.0, 1.0);
    }
    let seg_len = sqrt_f64(a);
    ((c2 - c1) * seg_len, c1)
}

/// Compute per-ray cut parameter s_cut in [0, 1] across all active SmokeDome pucks at time t.
/// Returns 1.0 if the ray is unobstructed.
pub fn ray_smoke_cut_param(ray: &SightlineRay, pucks: &[UtilityPuck], t: f64) -> f64 {
    let mut earliest = 1.0;
    for p in pucks {
        if p.kind != UtilityPuckKind::SmokeDome {
            continue;
        }
        let active_start = p.cast_t + p.bloom_delay;
        let active_end = active_start + p.duration;
        if t < active_start || t > active_end {
            continue;
        }
        let (chord, s_enter) =
            segment_circle_intersection(ray.ox, ray.oy, ray.tx, ray.ty, p.x, p.y, p.radius_cm);
        let min_chord = if p.radius_cm * 0.45 < MIN_SMOKE_CHORD_CM {
            p.radius_cm * 0.45
        } else {
            MIN_SMOKE_CHORD_CM
        };
        if chord >= min_chord && s_enter < earliest {
            earliest = s_enter;
        }
    }
    earliest
}

/// Evaluate instant residual lethal multiplier in [0.04, 1.0] for one sightline ray at time t.
pub fn ray_residual_at_time(ray: &SightlineRay, pucks: &[UtilityPuck], t: f64) -> f64 {
    let mut residual = 1.0;
    let dx = ray.tx - ray.ox;
    let dy = ray.ty - ray.oy;
    let ray_len = sqrt_f64(dx * dx + dy * dy);
    let (rx_u, ry_u) = if ray_len > 1e-6 {
        (dx / ray_len, dy / ray_len)
    } else {
        (1.0, 0.0)
    };

    for p in pucks {
        let active_start = p.cast_t + p.bloom_delay;
        let active_end = active_start + p.duration;
        if t < active_start || t > active_end {
            continue;
        }
        match p.kind {
            UtilityPuckKind::SmokeDome => {
                let (chord, _) = segment_circle_intersection(
                    ray.ox, ray.oy, ray.tx, ray.ty, p.x, p.y, p.radius_cm,
                );
                let min_chord = if p.radius_cm * 0.45 < MIN_SMOKE_CHORD_CM {
                    p.radius_cm * 0.45
                } else {
                    MIN_SMOKE_CHORD_CM
                };
                if chord >= min_chord {
                    residual *= 0.10;
                }
            }
            UtilityPuckKind::ReconPulse => {
                let odx = p.x - ray.ox;
                let ody = p.y - ray.oy;
                let od = sqrt_f64(odx * odx + ody * ody);
                if od <= p.radius_cm {
                    residual *= 0.38;
                }
            }
            UtilityPuckKind::PopFlash => {
                let odx = p.x - ray.ox;
                let ody = p.y - ray.oy;
                let od = sqrt_f64(odx * odx + ody * ody);
                if od > 1e-6 && od <= p.radius_cm {
                    let cos_view = (odx * rx_u + ody * ry_u) / od;
                    if cos_view >= COS_65_DEG {
                        residual *= 0.22;
                    }
                }
            }
        }
    }
    clamp_f64(residual, 0.04, 1.0)
}

/// Sweep the 0..30s round-entry clock in 0.1s ticks to quantify counter-utility occlusion,
/// hazard reduction, and the longest contiguous safe entry window.
pub fn evaluate_counter_clear(
    rays: &[SightlineRay],
    pucks: &[UtilityPuck],
    dry_hazard: f64,
    timeline_out: Option<&mut [f64]>,
) -> OcclusionReport {
    if rays.is_empty() {
        return OcclusionReport {
            dry_hazard,
            min_hazard: dry_hazard,
            hazard_reduction: 0.0,
            window_start_s: 0.0,
            window_end_s: 0.0,
            window_duration_s: 0.0,
            rays_severed_fraction: 0.0,
        };
    }

    let mut total_w = 0.0;
    for r in rays {
        total_w += if r.weight > 0.0 { r.weight } else { 1.0 };
    }

    let mut min_h = dry_hazard;
    let mut best_t = 0.0;
    let mut best_severed = 0.0;

    let safe_threshold = if dry_hazard * 0.35 < 0.14 {
        dry_hazard * 0.35
    } else {
        0.14
    };
    let mut best_win_start = 0.0;
    let mut best_win_end = 0.0;
    let mut cur_win_start: Option<f64> = None;

    let mut tl = timeline_out;

    let mut tick = 0usize;
    while tick <= 300 {
        let t = (tick as f64) * 0.1;
        let mut weighted_res = 0.0;
        let mut severed_w = 0.0;
        for r in rays {
            let w = if r.weight > 0.0 { r.weight } else { 1.0 };
            let res = ray_residual_at_time(r, pucks, t);
            weighted_res += w * res;
            if res <= 0.25 {
                severed_w += w;
            }
        }
        let h_t = dry_hazard * (weighted_res / total_w);
        let sev_frac = severed_w / total_w;

        if let Some(ref mut buf) = tl {
            if tick < buf.len() {
                buf[tick] = h_t;
            }
        }
        if h_t < min_h {
            min_h = h_t;
            best_t = t;
            best_severed = sev_frac;
        }
        if h_t <= safe_threshold {
            if cur_win_start.is_none() {
                cur_win_start = Some(t);
            }
        } else if let Some(ws) = cur_win_start {
            let we = (tick as f64 - 1.0) * 0.1;
            if we - ws > best_win_end - best_win_start {
                best_win_start = ws;
                best_win_end = we;
            }
            cur_win_start = None;
        }
        tick += 1;
    }
    if let Some(ws) = cur_win_start {
        let we = 30.0;
        if we - ws > best_win_end - best_win_start {
            best_win_start = ws;
            best_win_end = we;
        }
    }
    if best_win_end <= best_win_start && min_h < dry_hazard * 0.95 {
        best_win_start = clamp_f64(best_t - 0.5, 0.0, 30.0);
        best_win_end = clamp_f64(best_t + 2.5, 0.0, 30.0);
    }

    OcclusionReport {
        dry_hazard,
        min_hazard: min_h,
        hazard_reduction: dry_hazard - min_h,
        window_start_s: best_win_start,
        window_end_s: best_win_end,
        window_duration_s: best_win_end - best_win_start,
        rays_severed_fraction: best_severed,
    }
}

#[derive(Copy, Clone, Debug, PartialEq)]
pub struct OptimalCounterPlan {
    pub smoke_x: f64,
    pub smoke_y: f64,
    pub smoke_cast_t: f64,
    pub flash_x: f64,
    pub flash_y: f64,
    pub flash_cast_t: f64,
    pub credit_cost: u32,
    pub report: OcclusionReport,
}

/// Deterministic 2-stage coarse-to-fine coordinate solver for optimal 1-Smoke + 1-PopFlash
/// counter-clear placement and timing (zero randomness, runs in <1.5ms in Wasm).
pub fn solve_optimal_counter_clear(
    rays: &[SightlineRay],
    smoke_radius_cm: f64,
    flash_radius_cm: f64,
    dry_hazard: f64,
) -> OptimalCounterPlan {
    if rays.is_empty() {
        return OptimalCounterPlan {
            smoke_x: 0.0,
            smoke_y: 0.0,
            smoke_cast_t: 1.5,
            flash_x: 0.0,
            flash_y: 0.0,
            flash_cast_t: 2.8,
            credit_cost: 350,
            report: evaluate_counter_clear(rays, &[], dry_hazard, None),
        };
    }

    let mut min_x = f64::INFINITY;
    let mut max_x = f64::NEG_INFINITY;
    let mut min_y = f64::INFINITY;
    let mut max_y = f64::NEG_INFINITY;
    let mut sum_w = 0.0;
    let mut ox_mean = 0.0;
    let mut oy_mean = 0.0;
    let mut dx_mean = 0.0;
    let mut dy_mean = 0.0;

    for r in rays {
        let w = if r.weight > 0.0 { r.weight } else { 1.0 };
        sum_w += w;
        ox_mean += r.ox * w;
        oy_mean += r.oy * w;
        let dx = r.tx - r.ox;
        let dy = r.ty - r.oy;
        let len = sqrt_f64(dx * dx + dy * dy);
        if len > 1e-6 {
            dx_mean += (dx / len) * w;
            dy_mean += (dy / len) * w;
        }
        if r.ox < min_x { min_x = r.ox; }
        if r.tx < min_x { min_x = r.tx; }
        if r.ox > max_x { max_x = r.ox; }
        if r.tx > max_x { max_x = r.tx; }
        if r.oy < min_y { min_y = r.oy; }
        if r.ty < min_y { min_y = r.ty; }
        if r.oy > max_y { max_y = r.oy; }
        if r.ty > max_y { max_y = r.ty; }
    }
    ox_mean /= sum_w;
    oy_mean /= sum_w;
    let dir_mag = sqrt_f64(dx_mean * dx_mean + dy_mean * dy_mean);
    let (ux, uy) = if dir_mag > 1e-6 {
        (dx_mean / dir_mag, dy_mean / dir_mag)
    } else {
        (1.0, 0.0)
    };

    let score_smoke = |sx: f64, sy: f64| -> f64 {
        let mut sc = 0.0;
        for r in rays {
            let w = if r.weight > 0.0 { r.weight } else { 1.0 };
            let (chord, s_enter) =
                segment_circle_intersection(r.ox, r.oy, r.tx, r.ty, sx, sy, smoke_radius_cm);
            if chord >= MIN_SMOKE_CHORD_CM {
                // Prefer severing closer to the choke neck (s_enter in 0.25..0.60)
                let pos_bonus = 1.0 - 0.25 * abs_f64(s_enter - 0.42);
                sc += w * (1.0 + chord / (2.5 * smoke_radius_cm)) * pos_bonus;
            }
        }
        sc
    };

    let mut best_sx = ox_mean + ux * 550.0;
    let mut best_sy = oy_mean + uy * 550.0;
    let mut best_sc = score_smoke(best_sx, best_sy);

    // Stage 1A: Exact ray sample candidates along every empirical sightline
    let fracs = [0.24, 0.36, 0.48, 0.60];
    for r in rays {
        for &f in &fracs {
            let cx = r.ox + f * (r.tx - r.ox);
            let cy = r.oy + f * (r.ty - r.oy);
            let s = score_smoke(cx, cy);
            if s > best_sc {
                best_sc = s;
                best_sx = cx;
                best_sy = cy;
            }
        }
    }

    // Stage 1B: Deterministic 9x9 coarse bounding grid
    let mut gx = 0usize;
    while gx < 9 {
        let fx = (gx as f64 + 0.5) / 9.0;
        let cx = min_x + fx * (max_x - min_x);
        let mut gy = 0usize;
        while gy < 9 {
            let fy = (gy as f64 + 0.5) / 9.0;
            let cy = min_y + fy * (max_y - min_y);
            let s = score_smoke(cx, cy);
            if s > best_sc {
                best_sc = s;
                best_sx = cx;
                best_sy = cy;
            }
            gy += 1;
        }
        gx += 1;
    }

    // Stage 2: Hooke-Jeeves coordinate refinement (180 -> 90 -> 45 cm)
    let steps = [180.0, 90.0, 45.0];
    let dirs = [(1.0, 0.0), (-1.0, 0.0), (0.0, 1.0), (0.0, -1.0), (0.707, 0.707), (-0.707, 0.707), (0.707, -0.707), (-0.707, -0.707)];
    for &step in &steps {
        let mut improved = true;
        let mut iter = 0usize;
        while improved && iter < 8 {
            improved = false;
            for &(dx, dy) in &dirs {
                let nx = best_sx + dx * step;
                let ny = best_sy + dy * step;
                let s = score_smoke(nx, ny);
                if s > best_sc + 1e-9 {
                    best_sc = s;
                    best_sx = nx;
                    best_sy = ny;
                    improved = true;
                }
            }
            iter += 1;
        }
    }

    // Companion Pop-Flash positioned downrange of sniper origin centroid inside forward 65-deg cone
    let flash_offset = if flash_radius_cm * 0.45 < 420.0 {
        flash_radius_cm * 0.45
    } else {
        420.0
    };
    let flash_x = ox_mean + ux * flash_offset;
    let flash_y = oy_mean + uy * flash_offset;

    let pucks = [
        UtilityPuck {
            x: best_sx,
            y: best_sy,
            radius_cm: smoke_radius_cm,
            kind: UtilityPuckKind::SmokeDome,
            cast_t: 1.6,
            bloom_delay: 1.2,
            duration: 15.0,
        },
        UtilityPuck {
            x: flash_x,
            y: flash_y,
            radius_cm: flash_radius_cm,
            kind: UtilityPuckKind::PopFlash,
            cast_t: 2.6,
            bloom_delay: 0.4,
            duration: 2.2,
        },
    ];
    let report = evaluate_counter_clear(rays, &pucks, dry_hazard, None);

    OptimalCounterPlan {
        smoke_x: best_sx,
        smoke_y: best_sy,
        smoke_cast_t: 1.6,
        flash_x,
        flash_y,
        flash_cast_t: 2.6,
        credit_cost: 350,
        report,
    }
}

#[derive(Copy, Clone, Debug, PartialEq)]
pub struct OpForecastInput {
    pub sniper_credits: f64,
    pub max_teammate_credits: f64,
    pub team_total_credits: f64,
    pub round_number: u32,
    pub is_defender: bool,
    pub sniper_retained_op: bool,
    pub ult_ready: bool,
    pub team_op_rate_prior: f64,
    pub team_sample_n: u32,
    pub league_map_side_prior: f64,
}

#[derive(Copy, Clone, Debug, PartialEq)]
pub struct OpForecastOutput {
    pub p_operator: f64,
    pub p_outlaw: f64,
    pub p_hero_drop: f64,
    pub shrunk_prior: f64,
    pub ci_low: f64,
    pub ci_high: f64,
    pub alert_tier: u32, // 0=Low, 1=Outlaw/Watch, 2=HeroDropRisk, 3=HighOpAlert
}

/// Wilson score 95% confidence interval for binomial proportions.
pub fn wilson_ci_95(successes: u32, trials: u32) -> (f64, f64) {
    if trials == 0 {
        return (0.0, 1.0);
    }
    let n = trials as f64;
    let p = clamp_f64((successes as f64) / n, 0.0, 1.0);
    let z2 = WILSON_Z_95 * WILSON_Z_95;
    let denom = 1.0 + z2 / n;
    let center = (p + z2 / (2.0 * n)) / denom;
    let half = (WILSON_Z_95 * sqrt_f64((p * (1.0 - p) + z2 / (4.0 * n)) / n)) / denom;
    (clamp_f64(center - half, 0.0, 1.0), clamp_f64(center + half, 0.0, 1.0))
}

/// Pre-barrier Freeze-Time calibrated Operator, Outlaw, and Teammate Hero-Drop forecaster
/// using Empirical-Bayes team shrinkage (zero black-box AI).
pub fn forecast_operator_buy(inp: &OpForecastInput) -> OpForecastOutput {
    // Pistol rounds (1, 13) cannot field Operator or Outlaw
    if inp.round_number == 1 || inp.round_number == 13 {
        return OpForecastOutput {
            p_operator: 0.0,
            p_outlaw: 0.0,
            p_hero_drop: 0.0,
            shrunk_prior: clamp_f64(inp.league_map_side_prior, 0.01, 0.99),
            ci_low: 0.0,
            ci_high: 0.03,
            alert_tier: 0,
        };
    }

    let k_shrink = 12.0;
    let n_f = inp.team_sample_n as f64;
    let shrunk_prior = clamp_f64(
        (n_f * inp.team_op_rate_prior + k_shrink * inp.league_map_side_prior) / (n_f + k_shrink),
        0.02,
        0.92,
    );

    if inp.sniper_retained_op {
        return OpForecastOutput {
            p_operator: 0.985,
            p_outlaw: 0.01,
            p_hero_drop: 0.0,
            shrunk_prior,
            ci_low: 0.94,
            ci_high: 0.999,
            alert_tier: 3,
        };
    }

    let can_self_full = inp.sniper_credits >= 5100.0; // Op (4700) + light shield (400)
    let can_self_glass = inp.sniper_credits >= 4700.0 && inp.sniper_credits < 5100.0;
    let hero_drop_feasible = !can_self_full
        && !can_self_glass
        && inp.max_teammate_credits >= 4700.0
        && inp.team_total_credits >= 15_500.0;

    let prior_logit = (shrunk_prior - 0.30) * 3.1;
    let side_term = if inp.is_defender { 0.85 } else { -0.55 };
    let ult_term = if inp.ult_ready { 0.25 } else { 0.0 };

    let p_self = if can_self_full {
        let surplus = clamp_f64((inp.sniper_credits - 5100.0) / 1800.0, 0.0, 1.4);
        sigmoid(-0.15 + 1.15 * surplus + side_term + prior_logit + ult_term)
    } else if can_self_glass {
        sigmoid(-0.85 + side_term + prior_logit + ult_term)
    } else {
        0.0
    };

    let p_hero_drop = if hero_drop_feasible {
        let tm_surplus = clamp_f64((inp.max_teammate_credits - 4700.0) / 2200.0, 0.0, 1.5);
        let team_cushion = clamp_f64((inp.team_total_credits - 15_500.0) / 6000.0, 0.0, 1.2);
        sigmoid(-1.35 + 1.05 * tm_surplus + 0.75 * team_cushion + side_term + prior_logit)
    } else {
        0.0
    };

    let p_operator = clamp_f64(1.0 - (1.0 - p_self) * (1.0 - p_hero_drop), 0.0, 0.99);

    // Outlaw (2,400 cr) thrives on anti-eco / bonus rounds or when Op is unaffordable
    let can_outlaw = inp.sniper_credits >= 2400.0 || inp.max_teammate_credits >= 3200.0;
    let p_outlaw = if can_outlaw && p_operator < 0.55 {
        let bonus_boost = if inp.round_number == 2 || inp.round_number == 3 || inp.round_number == 14 || inp.round_number == 15 {
            1.05
        } else {
            0.0
        };
        let credits_fit = if inp.sniper_credits >= 2400.0 && inp.sniper_credits < 4700.0 {
            0.85
        } else {
            -0.35
        };
        clamp_f64(sigmoid(-1.35 + bonus_boost + credits_fit + 0.45 * side_term) * (1.0 - p_operator), 0.0, 0.85)
    } else {
        0.03 * (1.0 - p_operator)
    };

    let eff_n = (inp.team_sample_n as f64 + k_shrink) as u32;
    let eff_k = ((p_operator * (eff_n as f64)) + 0.5) as u32;
    let (ci_low, ci_high) = wilson_ci_95(eff_k, eff_n);

    let alert_tier = if p_operator >= 0.55 {
        3
    } else if p_hero_drop >= 0.30 {
        2
    } else if p_operator >= 0.28 || p_outlaw >= 0.30 {
        1
    } else {
        0
    };

    OpForecastOutput {
        p_operator,
        p_outlaw,
        p_hero_drop,
        shrunk_prior,
        ci_low,
        ci_high,
        alert_tier,
    }
}

/// Right-censored Kaplan-Meier survival curve S(t) evaluated at query times.
/// `obs_times` and `event_flags` (1 = first blood/peek event, 0 = right-censored) must have equal length.
pub fn kaplan_meier_at(obs_times: &[f64], event_flags: &[u8], query_t: f64) -> f64 {
    let n = obs_times.len();
    if n == 0 || n != event_flags.len() {
        return 1.0;
    }
    // Evaluate product over distinct event times <= query_t without heap allocation
    let mut surv = 1.0;
    let mut i = 0usize;
    while i < n {
        if event_flags[i] != 0 && obs_times[i] <= query_t {
            let ti = obs_times[i];
            // Skip duplicate event times already counted earlier
            let mut seen = false;
            let mut prev = 0usize;
            while prev < i {
                if event_flags[prev] != 0 && abs_f64(obs_times[prev] - ti) < 1e-9 {
                    seen = true;
                    break;
                }
                prev += 1;
            }
            if !seen {
                let mut at_risk = 0u32;
                let mut d_events = 0u32;
                let mut j = 0usize;
                while j < n {
                    if obs_times[j] >= ti - 1e-9 {
                        at_risk += 1;
                        if event_flags[j] != 0 && abs_f64(obs_times[j] - ti) < 1e-9 {
                            d_events += 1;
                        }
                    }
                    j += 1;
                }
                if at_risk > 0 {
                    surv *= 1.0 - (d_events as f64) / (at_risk as f64);
                }
            }
        }
        i += 1;
    }
    clamp_f64(surv, 0.0, 1.0)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_bounds() -> ArenaBounds {
        ArenaBounds {
            min_x: -5000.0,
            min_y: -5000.0,
            max_x: 10000.0,
            max_y: 5000.0,
        }
    }

    fn sample_floor() -> [FloorSample; 4] {
        [
            FloorSample { x: 0.0, y: 0.0, z: 300.0 },
            FloorSample { x: 2000.0, y: 0.0, z: 300.0 },
            FloorSample { x: 0.0, y: 2000.0, z: 420.0 },
            FloorSample { x: 2000.0, y: 2000.0, z: 420.0 },
        ]
    }

    #[test]
    fn sqrt_f64_matches_std_precision() {
        for &x in &[0.0, 0.25, 1.0, 2.0, 144.0, 123456.789, 1e-8] {
            let got = sqrt_f64(x);
            let exp = x.sqrt();
            assert!((got - exp).abs() < 1e-12 * exp.max(1.0), "sqrt({x}) got={got} exp={exp}");
        }
        assert_eq!(sqrt_f64(-4.0), 0.0);
    }

    #[test]
    fn exp_f64_and_sigmoid_match_std_precision() {
        for &x in &[-10.0, -2.5, -0.5, 0.0, 0.5, 2.5, 10.0] {
            let got = exp_f64(x);
            let exp = x.exp();
            assert!((got - exp).abs() < 1e-11 * exp.max(1.0), "exp({x}) got={got} exp={exp}");
        }
        assert!((sigmoid(0.0) - 0.5).abs() < 1e-12);
        assert!(sigmoid(20.0) > 0.999999);
        assert!(sigmoid(-20.0) < 0.000001);
        assert_eq!(exp_f64(-800.0), 0.0);
    }

    #[test]
    fn floor_elevation_interpolates_walkable_ramps() {
        let floor = sample_floor();
        assert!((estimate_floor_elevation(0.0, 0.0, &floor, 0.0) - 300.0).abs() < 1e-6);
        let mid = estimate_floor_elevation(1000.0, 1000.0, &floor, 0.0);
        assert!((mid - 360.0).abs() < 2.0, "midpoint elevation expected ~360, got {mid}");
        assert_eq!(estimate_floor_elevation(500.0, 500.0, &[], 275.0), 275.0);
    }

    #[test]
    fn gravity_arc_projectile_lands_downrange_on_floor_mesh() {
        let floor = sample_floor();
        let inp = BallisticInput {
            pos: Vec3 { x: 0.0, y: 0.0, z: 300.0 },
            view: Vec3 { x: 0.866, y: 0.0, z: 0.5 },
            vel: Vec3 { x: 0.0, y: 0.0, z: 0.0 },
            mechanic: MechanicKind::GravityArc,
            launch_speed_cm_s: 2000.0,
            max_range_cm: 4000.0,
            effect_radius_cm: 350.0,
        };
        let res = project_ability_landing(&inp, &sample_bounds(), &floor, &[]);
        assert!(res.land_x > 2000.0 && res.land_x < 5500.0, "land_x={}", res.land_x);
        assert!(res.flight_time_s > 1.5 && res.flight_time_s < 3.0);
        let expected_z = estimate_floor_elevation(res.land_x, res.land_y, &floor, 300.0);
        assert!((res.land_z - expected_z).abs() < 1.0, "land_z={} expected_z={}", res.land_z, expected_z);
    }

    #[test]
    fn gravity_arc_inherits_caster_velocity() {
        let floor = sample_floor();
        let stationary = BallisticInput {
            pos: Vec3 { x: 0.0, y: 0.0, z: 300.0 },
            view: Vec3 { x: 0.9, y: 0.0, z: 0.435 },
            vel: Vec3 { x: 0.0, y: 0.0, z: 0.0 },
            mechanic: MechanicKind::GravityArc,
            launch_speed_cm_s: 1900.0,
            max_range_cm: 4000.0,
            effect_radius_cm: 350.0,
        };
        let running = BallisticInput {
            vel: Vec3 { x: 540.0, y: 0.0, z: 0.0 },
            ..stationary
        };
        let r0 = project_ability_landing(&stationary, &sample_bounds(), &floor, &[]);
        let r1 = project_ability_landing(&running, &sample_bounds(), &floor, &[]);
        assert!(r1.land_x > r0.land_x + 250.0);
    }

    #[test]
    fn direct_ray_hits_floor_when_aimed_downward() {
        let floor = sample_floor();
        let inp = BallisticInput {
            pos: Vec3 { x: 0.0, y: 0.0, z: 300.0 },
            view: Vec3 { x: 0.95, y: 0.0, z: -0.31 },
            vel: Vec3 { x: 0.0, y: 0.0, z: 0.0 },
            mechanic: MechanicKind::DirectLineRay,
            launch_speed_cm_s: 3400.0,
            max_range_cm: 3200.0,
            effect_radius_cm: 800.0,
        };
        let res = project_ability_landing(&inp, &sample_bounds(), &floor, &[]);
        assert!(res.horizontal_dist_cm > 200.0 && res.horizontal_dist_cm < 650.0);
    }

    #[test]
    fn choke_dome_smoke_snaps_to_aligned_choke_saddle() {
        let floor = sample_floor();
        let chokes = [
            ChokePoint { x: 1500.0, y: 120.0, weight: 8.5 },
            ChokePoint { x: -1200.0, y: 900.0, weight: 9.0 },
        ];
        let inp = BallisticInput {
            pos: Vec3 { x: 0.0, y: 0.0, z: 300.0 },
            view: Vec3 { x: 0.996, y: 0.08, z: 0.0 },
            vel: Vec3 { x: 0.0, y: 0.0, z: 0.0 },
            mechanic: MechanicKind::ChokeDomeSmoke,
            launch_speed_cm_s: 0.0,
            max_range_cm: 3000.0,
            effect_radius_cm: 415.0,
        };
        let res = project_ability_landing(&inp, &sample_bounds(), &floor, &chokes);
        assert!((res.land_x - 1500.0).abs() < 1e-6);
        assert!((res.land_y - 120.0).abs() < 1e-6);
    }

    #[test]
    fn displacement_dash_follows_velocity_vector() {
        let floor = sample_floor();
        let inp = BallisticInput {
            pos: Vec3 { x: 1000.0, y: 500.0, z: 300.0 },
            view: Vec3 { x: 1.0, y: 0.0, z: 0.0 },
            vel: Vec3 { x: 0.0, y: 500.0, z: 0.0 },
            mechanic: MechanicKind::DisplacementDash,
            launch_speed_cm_s: 0.0,
            max_range_cm: 760.0,
            effect_radius_cm: 90.0,
        };
        let res = project_ability_landing(&inp, &sample_bounds(), &floor, &[]);
        assert!((res.land_x - 1000.0).abs() < 1e-6);
        assert!((res.land_y - 1260.0).abs() < 1e-6);
    }

    #[test]
    fn segment_circle_chord_exact_diameter_and_miss() {
        let (chord, s_enter) = segment_circle_intersection(0.0, 0.0, 2000.0, 0.0, 1000.0, 0.0, 400.0);
        assert!((chord - 800.0).abs() < 1e-6);
        assert!((s_enter - 0.3).abs() < 1e-6);

        let (miss_chord, miss_s) = segment_circle_intersection(0.0, 0.0, 2000.0, 0.0, 1000.0, 600.0, 400.0);
        assert_eq!(miss_chord, 0.0);
        assert_eq!(miss_s, 1.0);
    }

    #[test]
    fn tangent_glancing_smoke_does_not_falsely_sever_ray() {
        // Grazing 20 cm inside rim -> chord ~250 cm vs 399 cm offset -> chord ~56 cm < 180 cm
        let (chord, _) = segment_circle_intersection(0.0, 0.0, 2000.0, 0.0, 1000.0, 398.0, 400.0);
        assert!(chord > 0.0 && chord < MIN_SMOKE_CHORD_CM);

        let ray = SightlineRay { ox: 0.0, oy: 0.0, tx: 2000.0, ty: 0.0, weight: 1.0 };
        let puck = UtilityPuck {
            x: 1000.0,
            y: 398.0,
            radius_cm: 400.0,
            kind: UtilityPuckKind::SmokeDome,
            cast_t: 0.0,
            bloom_delay: 1.0,
            duration: 15.0,
        };
        assert_eq!(ray_smoke_cut_param(&ray, &[puck], 5.0), 1.0);
        assert_eq!(ray_residual_at_time(&ray, &[puck], 5.0), 1.0);
    }

    #[test]
    fn centered_smoke_severs_ray_and_creates_safe_entry_window() {
        let rays = [
            SightlineRay { ox: 0.0, oy: 0.0, tx: 2400.0, ty: 0.0, weight: 2.0 },
            SightlineRay { ox: 0.0, oy: 120.0, tx: 2400.0, ty: -60.0, weight: 1.5 },
        ];
        let smoke = [UtilityPuck {
            x: 1100.0,
            y: 20.0,
            radius_cm: 415.0,
            kind: UtilityPuckKind::SmokeDome,
            cast_t: 2.0,
            bloom_delay: 1.2,
            duration: 15.0,
        }];
        let mut timeline = [0.0; 301];
        let rep = evaluate_counter_clear(&rays, &smoke, 0.48, Some(&mut timeline));
        assert!(rep.min_hazard < 0.08, "min_hazard={}", rep.min_hazard);
        assert!(rep.rays_severed_fraction > 0.99);
        assert!((rep.window_start_s - 3.2).abs() <= 0.15);
        assert!(rep.window_duration_s >= 14.8);
        assert!((timeline[10] - 0.48).abs() < 1e-6); // before bloom at t=1.0s
        assert!(timeline[50] < 0.08); // during bloom at t=5.0s
    }

    #[test]
    fn pop_flash_only_blinds_inside_forward_65_deg_cone() {
        let ray = SightlineRay { ox: 0.0, oy: 0.0, tx: 2000.0, ty: 0.0, weight: 1.0 };
        let front_flash = UtilityPuck {
            x: 450.0,
            y: 120.0,
            radius_cm: 950.0,
            kind: UtilityPuckKind::PopFlash,
            cast_t: 1.0,
            bloom_delay: 0.4,
            duration: 2.2,
        };
        let behind_flash = UtilityPuck {
            x: -450.0,
            y: 0.0,
            ..front_flash
        };
        assert!(ray_residual_at_time(&ray, &[front_flash], 2.0) < 0.30);
        assert_eq!(ray_residual_at_time(&ray, &[behind_flash], 2.0), 1.0);
    }

    #[test]
    fn recon_pulse_suppresses_sniper_within_radius() {
        let ray = SightlineRay { ox: 100.0, oy: 200.0, tx: 2200.0, ty: 200.0, weight: 1.0 };
        let recon = UtilityPuck {
            x: 350.0,
            y: 260.0,
            radius_cm: 900.0,
            kind: UtilityPuckKind::ReconPulse,
            cast_t: 1.0,
            bloom_delay: 0.8,
            duration: 3.2,
        };
        assert!((ray_residual_at_time(&ray, &[recon], 2.5) - 0.38).abs() < 1e-6);
        assert_eq!(ray_residual_at_time(&ray, &[recon], 6.0), 1.0);
    }

    #[test]
    fn optimal_counter_clear_solver_is_deterministic_and_severs_multi_ray_fan() {
        let rays = [
            SightlineRay { ox: 200.0, oy: 200.0, tx: 2400.0, ty: 100.0, weight: 2.5 },
            SightlineRay { ox: 240.0, oy: 160.0, tx: 2450.0, ty: 380.0, weight: 2.0 },
            SightlineRay { ox: 180.0, oy: 240.0, tx: 2350.0, ty: -80.0, weight: 1.5 },
        ];
        let plan_a = solve_optimal_counter_clear(&rays, 415.0, 950.0, 0.50);
        let plan_b = solve_optimal_counter_clear(&rays, 415.0, 950.0, 0.50);
        assert_eq!(plan_a, plan_b);
        assert!(plan_a.report.rays_severed_fraction >= 0.99);
        assert!(plan_a.report.min_hazard < 0.08);
        assert_eq!(plan_a.credit_cost, 350);
    }

    #[test]
    fn pistol_rounds_always_forecast_zero_operator_probability() {
        for &r in &[1u32, 13u32] {
            let out = forecast_operator_buy(&OpForecastInput {
                sniper_credits: 800.0,
                max_teammate_credits: 800.0,
                team_total_credits: 4000.0,
                round_number: r,
                is_defender: true,
                sniper_retained_op: false,
                ult_ready: false,
                team_op_rate_prior: 0.65,
                team_sample_n: 40,
                league_map_side_prior: 0.35,
            });
            assert_eq!(out.p_operator, 0.0);
            assert_eq!(out.p_hero_drop, 0.0);
            assert_eq!(out.alert_tier, 0);
        }
    }

    #[test]
    fn retained_operator_triggers_tier3_certainty() {
        let out = forecast_operator_buy(&OpForecastInput {
            sniper_credits: 1900.0,
            max_teammate_credits: 2100.0,
            team_total_credits: 10000.0,
            round_number: 7,
            is_defender: true,
            sniper_retained_op: true,
            ult_ready: false,
            team_op_rate_prior: 0.4,
            team_sample_n: 30,
            league_map_side_prior: 0.3,
        });
        assert!(out.p_operator > 0.98);
        assert_eq!(out.alert_tier, 3);
    }

    #[test]
    fn teammate_hero_drop_detected_when_sniper_cannot_self_buy() {
        let out = forecast_operator_buy(&OpForecastInput {
            sniper_credits: 2200.0,
            max_teammate_credits: 6400.0,
            team_total_credits: 22_000.0,
            round_number: 6,
            is_defender: true,
            sniper_retained_op: false,
            ult_ready: true,
            team_op_rate_prior: 0.55,
            team_sample_n: 35,
            league_map_side_prior: 0.38,
        });
        assert!(out.p_hero_drop > 0.40, "hero_drop={}", out.p_hero_drop);
        assert!(out.p_operator >= out.p_hero_drop);
        assert!(out.alert_tier >= 2);
    }

    #[test]
    fn broke_team_without_surplus_cannot_hero_drop_operator() {
        let out = forecast_operator_buy(&OpForecastInput {
            sniper_credits: 2100.0,
            max_teammate_credits: 3400.0,
            team_total_credits: 11_000.0,
            round_number: 5,
            is_defender: true,
            sniper_retained_op: false,
            ult_ready: false,
            team_op_rate_prior: 0.6,
            team_sample_n: 50,
            league_map_side_prior: 0.4,
        });
        assert_eq!(out.p_operator, 0.0);
        assert_eq!(out.p_hero_drop, 0.0);
    }

    #[test]
    fn empirical_bayes_shrinkage_blends_thin_team_sample_toward_league() {
        let thin = forecast_operator_buy(&OpForecastInput {
            sniper_credits: 5500.0,
            max_teammate_credits: 5500.0,
            team_total_credits: 25_000.0,
            round_number: 8,
            is_defender: true,
            sniper_retained_op: false,
            ult_ready: false,
            team_op_rate_prior: 0.90,
            team_sample_n: 2,
            league_map_side_prior: 0.30,
        });
        let rich = forecast_operator_buy(&OpForecastInput {
            team_sample_n: 100,
            ..thin_input_helper()
        });
        assert!(thin.shrunk_prior < 0.42);
        assert!(rich.shrunk_prior > 0.80);
        assert!(rich.p_operator > thin.p_operator);
    }

    fn thin_input_helper() -> OpForecastInput {
        OpForecastInput {
            sniper_credits: 5500.0,
            max_teammate_credits: 5500.0,
            team_total_credits: 25_000.0,
            round_number: 8,
            is_defender: true,
            sniper_retained_op: false,
            ult_ready: false,
            team_op_rate_prior: 0.90,
            team_sample_n: 2,
            league_map_side_prior: 0.30,
        }
    }

    #[test]
    fn defender_side_raises_operator_probability_over_attacker_side() {
        let base = OpForecastInput {
            sniper_credits: 5400.0,
            max_teammate_credits: 5200.0,
            team_total_credits: 24_000.0,
            round_number: 9,
            is_defender: true,
            sniper_retained_op: false,
            ult_ready: false,
            team_op_rate_prior: 0.45,
            team_sample_n: 25,
            league_map_side_prior: 0.35,
        };
        let def_out = forecast_operator_buy(&base);
        let atk_out = forecast_operator_buy(&OpForecastInput { is_defender: false, ..base });
        assert!(def_out.p_operator > atk_out.p_operator + 0.15);
    }

    #[test]
    fn outlaw_probability_elevates_on_round_3_bonus_economy() {
        let r3 = forecast_operator_buy(&OpForecastInput {
            sniper_credits: 3100.0,
            max_teammate_credits: 3400.0,
            team_total_credits: 14_000.0,
            round_number: 3,
            is_defender: true,
            sniper_retained_op: false,
            ult_ready: false,
            team_op_rate_prior: 0.35,
            team_sample_n: 20,
            league_map_side_prior: 0.30,
        });
        assert!(r3.p_outlaw > 0.45);
        assert_eq!(r3.p_operator, 0.0);
    }

    #[test]
    fn wilson_ci_95_properties_and_bounds() {
        let (lo0, hi0) = wilson_ci_95(0, 0);
        assert_eq!((lo0, hi0), (0.0, 1.0));

        let (lo_mid, hi_mid) = wilson_ci_95(50, 100);
        assert!(lo_mid > 0.39 && lo_mid < 0.41);
        assert!(hi_mid > 0.59 && hi_mid < 0.61);

        let (lo_small, hi_small) = wilson_ci_95(5, 10);
        assert!((hi_small - lo_small) > (hi_mid - lo_mid));
    }

    #[test]
    fn kaplan_meier_handles_right_censoring_accurately() {
        // 4 subjects: events at t=4, t=8; censored at t=6, t=12
        // At t=4: at_risk=4, d=1 -> S(4) = 0.75
        // At t=6: censored (at_risk drops from 3 to 2 after t=6)
        // At t=8: at_risk=2, d=1 -> S(8) = 0.75 * 0.5 = 0.375
        let times = [4.0, 6.0, 8.0, 12.0];
        let flags = [1u8, 0u8, 1u8, 0u8];
        assert!((kaplan_meier_at(&times, &flags, 3.0) - 1.0).abs() < 1e-9);
        assert!((kaplan_meier_at(&times, &flags, 5.0) - 0.75).abs() < 1e-9);
        assert!((kaplan_meier_at(&times, &flags, 9.0) - 0.375).abs() < 1e-9);
    }

    #[test]
    fn kaplan_meier_handles_tied_event_times() {
        // 4 subjects: 2 simultaneous events at t=5.0 -> S(5.0) = 1 - 2/4 = 0.5
        let times = [5.0, 5.0, 10.0, 15.0];
        let flags = [1u8, 1u8, 0u8, 1u8];
        assert!((kaplan_meier_at(&times, &flags, 5.0) - 0.5).abs() < 1e-9);
        assert!((kaplan_meier_at(&times, &flags, 16.0) - 0.0).abs() < 1e-9);
    }

    #[test]
    fn empty_rays_occlusion_and_solver_fail_safe() {
        let rep = evaluate_counter_clear(&[], &[], 0.42, None);
        assert_eq!(rep.dry_hazard, 0.42);
        assert_eq!(rep.min_hazard, 0.42);
        let plan = solve_optimal_counter_clear(&[], 415.0, 950.0, 0.42);
        assert_eq!(plan.credit_cost, 350);
    }

    #[test]
    fn ray_smoke_cut_param_returns_earliest_blocking_dome() {
        let ray = SightlineRay { ox: 0.0, oy: 0.0, tx: 3000.0, ty: 0.0, weight: 1.0 };
        let far = UtilityPuck {
            x: 2100.0,
            y: 0.0,
            radius_cm: 400.0,
            kind: UtilityPuckKind::SmokeDome,
            cast_t: 0.0,
            bloom_delay: 0.5,
            duration: 15.0,
        };
        let near = UtilityPuck {
            x: 900.0,
            y: 0.0,
            ..far
        };
        let s = ray_smoke_cut_param(&ray, &[far, near], 4.0);
        // Near dome spans [500, 1300] -> s_enter = 500/3000 = 0.166667
        assert!((s - (500.0 / 3000.0)).abs() < 1e-6);
    }

    #[test]
    fn mechanic_and_puck_enum_conversions_cover_all_variants() {
        assert_eq!(MechanicKind::from_u32(0), MechanicKind::GravityArc);
        assert_eq!(MechanicKind::from_u32(1), MechanicKind::DirectLineRay);
        assert_eq!(MechanicKind::from_u32(2), MechanicKind::ChokeDomeSmoke);
        assert_eq!(MechanicKind::from_u32(99), MechanicKind::DisplacementDash);

        assert_eq!(UtilityPuckKind::from_u32(0), UtilityPuckKind::SmokeDome);
        assert_eq!(UtilityPuckKind::from_u32(1), UtilityPuckKind::ReconPulse);
        assert_eq!(UtilityPuckKind::from_u32(2), UtilityPuckKind::PopFlash);
    }
}
