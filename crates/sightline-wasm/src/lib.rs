#![cfg_attr(target_arch = "wasm32", no_std)]

#[cfg(target_arch = "wasm32")]
use core::panic::PanicInfo;
use sightline_core::{
    evaluate_counter_clear, forecast_operator_buy, project_ability_landing, ray_smoke_cut_param,
    solve_optimal_counter_clear, ArenaBounds, BallisticInput, ChokePoint, FloorSample,
    MechanicKind, OpForecastInput, SightlineRay, UtilityPuck, UtilityPuckKind, Vec3,
};

const MAX_RAYS: usize = 64;
const MAX_PUCKS: usize = 16;
const MAX_FLOOR: usize = 128;
const MAX_CHOKES: usize = 32;
const TIMELINE_LEN: usize = 301;

// Static linear-memory arena buffers accessed zero-copy by JS Float64Array views.
static mut RAYS_BUF: [f64; MAX_RAYS * 5] = [0.0; MAX_RAYS * 5];
static mut PUCKS_BUF: [f64; MAX_PUCKS * 7] = [0.0; MAX_PUCKS * 7];
static mut FLOOR_BUF: [f64; MAX_FLOOR * 3] = [0.0; MAX_FLOOR * 3];
static mut CHOKES_BUF: [f64; MAX_CHOKES * 3] = [0.0; MAX_CHOKES * 3];
static mut RESULT_BUF: [f64; 32] = [0.0; 32];
static mut TIMELINE_BUF: [f64; TIMELINE_LEN] = [0.0; TIMELINE_LEN];
static mut CUTS_BUF: [f64; MAX_RAYS] = [1.0; MAX_RAYS];

#[cfg(target_arch = "wasm32")]
#[panic_handler]
fn panic(_info: &PanicInfo) -> ! {
    loop {}
}

#[no_mangle]
pub extern "C" fn rays_buf_ptr() -> *mut f64 {
    core::ptr::addr_of_mut!(RAYS_BUF) as *mut f64
}

#[no_mangle]
pub extern "C" fn pucks_buf_ptr() -> *mut f64 {
    core::ptr::addr_of_mut!(PUCKS_BUF) as *mut f64
}

#[no_mangle]
pub extern "C" fn floor_buf_ptr() -> *mut f64 {
    core::ptr::addr_of_mut!(FLOOR_BUF) as *mut f64
}

#[no_mangle]
pub extern "C" fn chokes_buf_ptr() -> *mut f64 {
    core::ptr::addr_of_mut!(CHOKES_BUF) as *mut f64
}

#[no_mangle]
pub extern "C" fn result_buf_ptr() -> *const f64 {
    core::ptr::addr_of!(RESULT_BUF) as *const f64
}

#[no_mangle]
pub extern "C" fn timeline_buf_ptr() -> *const f64 {
    core::ptr::addr_of!(TIMELINE_BUF) as *const f64
}

#[no_mangle]
pub extern "C" fn cuts_buf_ptr() -> *const f64 {
    core::ptr::addr_of!(CUTS_BUF) as *const f64
}

fn read_rays(count: usize, out: &mut [SightlineRay; MAX_RAYS]) -> usize {
    let n = if count > MAX_RAYS { MAX_RAYS } else { count };
    unsafe {
        let base = core::ptr::addr_of!(RAYS_BUF) as *const f64;
        let mut i = 0;
        while i < n {
            out[i] = SightlineRay {
                ox: *base.add(i * 5),
                oy: *base.add(i * 5 + 1),
                tx: *base.add(i * 5 + 2),
                ty: *base.add(i * 5 + 3),
                weight: *base.add(i * 5 + 4),
            };
            i += 1;
        }
    }
    n
}

fn read_pucks(count: usize, out: &mut [UtilityPuck; MAX_PUCKS]) -> usize {
    let n = if count > MAX_PUCKS { MAX_PUCKS } else { count };
    unsafe {
        let base = core::ptr::addr_of!(PUCKS_BUF) as *const f64;
        let mut i = 0;
        while i < n {
            out[i] = UtilityPuck {
                x: *base.add(i * 7),
                y: *base.add(i * 7 + 1),
                radius_cm: *base.add(i * 7 + 2),
                kind: UtilityPuckKind::from_u32(*base.add(i * 7 + 3) as u32),
                cast_t: *base.add(i * 7 + 4),
                bloom_delay: *base.add(i * 7 + 5),
                duration: *base.add(i * 7 + 6),
            };
            i += 1;
        }
    }
    n
}

#[no_mangle]
pub extern "C" fn wasm_eval_occlusion(
    ray_count: u32,
    puck_count: u32,
    dry_hazard: f64,
    inspect_t: f64,
) -> u32 {
    let mut rays = [SightlineRay { ox: 0.0, oy: 0.0, tx: 0.0, ty: 0.0, weight: 1.0 }; MAX_RAYS];
    let mut pucks = [UtilityPuck {
        x: 0.0,
        y: 0.0,
        radius_cm: 0.0,
        kind: UtilityPuckKind::SmokeDome,
        cast_t: 0.0,
        bloom_delay: 0.0,
        duration: 0.0,
    }; MAX_PUCKS];
    let nr = read_rays(ray_count as usize, &mut rays);
    let np = read_pucks(puck_count as usize, &mut pucks);

    let mut tl = [0.0; TIMELINE_LEN];
    let rep = evaluate_counter_clear(&rays[..nr], &pucks[..np], dry_hazard, Some(&mut tl));

    unsafe {
        let res = core::ptr::addr_of_mut!(RESULT_BUF) as *mut f64;
        *res.add(0) = rep.dry_hazard;
        *res.add(1) = rep.min_hazard;
        *res.add(2) = rep.hazard_reduction;
        *res.add(3) = rep.window_start_s;
        *res.add(4) = rep.window_end_s;
        *res.add(5) = rep.window_duration_s;
        *res.add(6) = rep.rays_severed_fraction;

        let tl_dst = core::ptr::addr_of_mut!(TIMELINE_BUF) as *mut f64;
        let mut t = 0;
        while t < TIMELINE_LEN {
            *tl_dst.add(t) = tl[t];
            t += 1;
        }

        let cuts = core::ptr::addr_of_mut!(CUTS_BUF) as *mut f64;
        let mut i = 0;
        while i < nr {
            *cuts.add(i) = ray_smoke_cut_param(&rays[i], &pucks[..np], inspect_t);
            i += 1;
        }
    }
    nr as u32
}

#[no_mangle]
pub extern "C" fn wasm_solve_counter_clear(
    ray_count: u32,
    smoke_radius_cm: f64,
    flash_radius_cm: f64,
    dry_hazard: f64,
) -> u32 {
    let mut rays = [SightlineRay { ox: 0.0, oy: 0.0, tx: 0.0, ty: 0.0, weight: 1.0 }; MAX_RAYS];
    let nr = read_rays(ray_count as usize, &mut rays);
    let plan = solve_optimal_counter_clear(&rays[..nr], smoke_radius_cm, flash_radius_cm, dry_hazard);

    unsafe {
        let res = core::ptr::addr_of_mut!(RESULT_BUF) as *mut f64;
        *res.add(0) = plan.smoke_x;
        *res.add(1) = plan.smoke_y;
        *res.add(2) = plan.smoke_cast_t;
        *res.add(3) = plan.flash_x;
        *res.add(4) = plan.flash_y;
        *res.add(5) = plan.flash_cast_t;
        *res.add(6) = plan.credit_cost as f64;
        *res.add(7) = plan.report.dry_hazard;
        *res.add(8) = plan.report.min_hazard;
        *res.add(9) = plan.report.window_start_s;
        *res.add(10) = plan.report.window_end_s;
        *res.add(11) = plan.report.rays_severed_fraction;
    }
    1
}

#[no_mangle]
pub extern "C" fn wasm_project_ballistic(
    px: f64,
    py: f64,
    pz: f64,
    vx: f64,
    vy: f64,
    vz: f64,
    vel_x: f64,
    vel_y: f64,
    vel_z: f64,
    mechanic: u32,
    launch_speed: f64,
    max_range: f64,
    effect_radius: f64,
    min_x: f64,
    min_y: f64,
    max_x: f64,
    max_y: f64,
    floor_count: u32,
    choke_count: u32,
) -> u32 {
    let mut floors = [FloorSample { x: 0.0, y: 0.0, z: 0.0 }; MAX_FLOOR];
    let mut chokes = [ChokePoint { x: 0.0, y: 0.0, weight: 1.0 }; MAX_CHOKES];
    let nf = if (floor_count as usize) > MAX_FLOOR {
        MAX_FLOOR
    } else {
        floor_count as usize
    };
    let nc = if (choke_count as usize) > MAX_CHOKES {
        MAX_CHOKES
    } else {
        choke_count as usize
    };

    unsafe {
        let fb = core::ptr::addr_of!(FLOOR_BUF) as *const f64;
        let mut i = 0;
        while i < nf {
            floors[i] = FloorSample {
                x: *fb.add(i * 3),
                y: *fb.add(i * 3 + 1),
                z: *fb.add(i * 3 + 2),
            };
            i += 1;
        }
        let cb = core::ptr::addr_of!(CHOKES_BUF) as *const f64;
        let mut j = 0;
        while j < nc {
            chokes[j] = ChokePoint {
                x: *cb.add(j * 3),
                y: *cb.add(j * 3 + 1),
                weight: *cb.add(j * 3 + 2),
            };
            j += 1;
        }
    }

    let out = project_ability_landing(
        &BallisticInput {
            pos: Vec3 { x: px, y: py, z: pz },
            view: Vec3 { x: vx, y: vy, z: vz },
            vel: Vec3 { x: vel_x, y: vel_y, z: vel_z },
            mechanic: MechanicKind::from_u32(mechanic),
            launch_speed_cm_s: launch_speed,
            max_range_cm: max_range,
            effect_radius_cm: effect_radius,
        },
        &ArenaBounds { min_x, min_y, max_x, max_y },
        &floors[..nf],
        &chokes[..nc],
    );

    unsafe {
        let res = core::ptr::addr_of_mut!(RESULT_BUF) as *mut f64;
        *res.add(0) = out.land_x;
        *res.add(1) = out.land_y;
        *res.add(2) = out.land_z;
        *res.add(3) = out.flight_time_s;
        *res.add(4) = out.horizontal_dist_cm;
        *res.add(5) = out.effective_radius_cm;
    }
    1
}

#[no_mangle]
pub extern "C" fn wasm_forecast_op(
    sniper_credits: f64,
    max_teammate_credits: f64,
    team_total_credits: f64,
    round_number: u32,
    is_defender: u32,
    sniper_retained_op: u32,
    ult_ready: u32,
    team_op_rate_prior: f64,
    team_sample_n: u32,
    league_map_side_prior: f64,
) -> u32 {
    let out = forecast_operator_buy(&OpForecastInput {
        sniper_credits,
        max_teammate_credits,
        team_total_credits,
        round_number,
        is_defender: is_defender != 0,
        sniper_retained_op: sniper_retained_op != 0,
        ult_ready: ult_ready != 0,
        team_op_rate_prior,
        team_sample_n,
        league_map_side_prior,
    });

    unsafe {
        let res = core::ptr::addr_of_mut!(RESULT_BUF) as *mut f64;
        *res.add(0) = out.p_operator;
        *res.add(1) = out.p_outlaw;
        *res.add(2) = out.p_hero_drop;
        *res.add(3) = out.shrunk_prior;
        *res.add(4) = out.ci_low;
        *res.add(5) = out.ci_high;
        *res.add(6) = out.alert_tier as f64;
    }
    1
}
