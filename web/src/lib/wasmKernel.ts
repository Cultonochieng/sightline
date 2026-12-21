import type {
  ArenaChoke,
  BallisticOutput,
  CounterClearPlan,
  OcclusionResult,
  OpForecastOutput,
  SightlineRay,
  UtilityPuckState,
  Vec3,
} from '../types';

interface WasmExports {
  memory: WebAssembly.Memory;
  rays_buf_ptr(): number;
  pucks_buf_ptr(): number;
  floor_buf_ptr(): number;
  chokes_buf_ptr(): number;
  result_buf_ptr(): number;
  timeline_buf_ptr(): number;
  cuts_buf_ptr(): number;
  wasm_eval_occlusion(rayCount: number, puckCount: number, dryHazard: number, inspectT: number): number;
  wasm_solve_counter_clear(
    rayCount: number,
    smokeRadiusCm: number,
    flashRadiusCm: number,
    dryHazard: number,
  ): number;
  wasm_project_ballistic(
    px: number,
    py: number,
    pz: number,
    vx: number,
    vy: number,
    vz: number,
    velX: number,
    velY: number,
    velZ: number,
    mechanic: number,
    launchSpeed: number,
    maxRange: number,
    effectRadius: number,
    minX: number,
    minY: number,
    maxX: number,
    maxY: number,
    floorCount: number,
    chokeCount: number,
  ): number;
  wasm_forecast_op(
    sniperCredits: number,
    maxTeammateCredits: number,
    teamTotalCredits: number,
    roundNumber: number,
    isDefender: number,
    sniperRetainedOp: number,
    ultReady: number,
    teamOpRatePrior: number,
    teamSampleN: number,
    leagueMapSidePrior: number,
  ): number;
}

const TIMELINE_LEN = 301;

export class SightLineWasmKernel {
  private readonly ex: WasmExports;
  public readonly byteLength: number;

  private constructor(exports: WasmExports, byteLength: number) {
    this.ex = exports;
    this.byteLength = byteLength;
  }

  static async fromBytes(bytes: ArrayBuffer | Uint8Array): Promise<SightLineWasmKernel> {
    const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    const copy = new Uint8Array(view.byteLength);
    copy.set(view);
    const instantiated = await WebAssembly.instantiate(copy.buffer, {});
    return new SightLineWasmKernel(
      instantiated.instance.exports as unknown as WasmExports,
      copy.byteLength,
    );
  }

  static async loadFromUrl(url: string): Promise<SightLineWasmKernel> {
    const resp = await fetch(url);
    if (!resp.ok) {
      throw new Error(`Failed to fetch Wasm module at ${url}: HTTP ${resp.status}`);
    }
    const buf = await resp.arrayBuffer();
    return SightLineWasmKernel.fromBytes(buf);
  }

  private viewF64(bytePtr: number, len: number): Float64Array {
    return new Float64Array(this.ex.memory.buffer, bytePtr, len);
  }

  private writeRays(rays: SightlineRay[]): number {
    const n = Math.min(rays.length, 64);
    const buf = this.viewF64(this.ex.rays_buf_ptr(), n * 5);
    for (let i = 0; i < n; i += 1) {
      const r = rays[i];
      buf[i * 5] = r.ox;
      buf[i * 5 + 1] = r.oy;
      buf[i * 5 + 2] = r.tx;
      buf[i * 5 + 3] = r.ty;
      buf[i * 5 + 4] = r.weight;
    }
    return n;
  }

  evalOcclusion(
    rays: SightlineRay[],
    pucks: UtilityPuckState[],
    dryHazard: number,
    inspectT: number,
  ): OcclusionResult {
    const nr = this.writeRays(rays);
    const active = pucks.filter((p) => p.enabled).slice(0, 16);
    const pBuf = this.viewF64(this.ex.pucks_buf_ptr(), active.length * 7);
    for (let i = 0; i < active.length; i += 1) {
      const p = active[i];
      pBuf[i * 7] = p.x;
      pBuf[i * 7 + 1] = p.y;
      pBuf[i * 7 + 2] = p.radiusCm;
      pBuf[i * 7 + 3] = p.kind;
      pBuf[i * 7 + 4] = p.castT;
      pBuf[i * 7 + 5] = p.bloomDelay;
      pBuf[i * 7 + 6] = p.duration;
    }

    this.ex.wasm_eval_occlusion(nr, active.length, dryHazard, inspectT);

    const res = this.viewF64(this.ex.result_buf_ptr(), 7);
    const tl = Array.from(this.viewF64(this.ex.timeline_buf_ptr(), TIMELINE_LEN));
    const cuts = Array.from(this.viewF64(this.ex.cuts_buf_ptr(), nr));

    return {
      dryHazard: res[0],
      minHazard: res[1],
      hazardReduction: res[2],
      windowStartS: res[3],
      windowEndS: res[4],
      windowDurationS: res[5],
      raysSeveredFraction: res[6],
      timeline: tl,
      rayCuts: cuts,
    };
  }

  solveCounterClear(
    rays: SightlineRay[],
    smokeRadiusCm: number,
    flashRadiusCm: number,
    dryHazard: number,
  ): CounterClearPlan {
    const t0 = performance.now();
    const nr = this.writeRays(rays);
    this.ex.wasm_solve_counter_clear(nr, smokeRadiusCm, flashRadiusCm, dryHazard);
    const solveMs = performance.now() - t0;

    const res = this.viewF64(this.ex.result_buf_ptr(), 12);
    return {
      smokeX: res[0],
      smokeY: res[1],
      smokeCastT: res[2],
      flashX: res[3],
      flashY: res[4],
      flashCastT: res[5],
      creditCost: Math.round(res[6]),
      dryHazard: res[7],
      minHazard: res[8],
      windowStartS: res[9],
      windowEndS: res[10],
      raysSeveredFraction: res[11],
      solveMs,
    };
  }

  projectBallistic(params: {
    pos: Vec3;
    view: Vec3;
    vel: Vec3;
    mechanic: 0 | 1 | 2 | 3;
    launchSpeed: number;
    maxRange: number;
    effectRadius: number;
    bounds: { minX: number; minY: number; maxX: number; maxY: number };
    floorSamples: Vec3[];
    chokes: ArenaChoke[];
  }): BallisticOutput {
    const nf = Math.min(params.floorSamples.length, 128);
    const fBuf = this.viewF64(this.ex.floor_buf_ptr(), nf * 3);
    for (let i = 0; i < nf; i += 1) {
      const f = params.floorSamples[i];
      fBuf[i * 3] = f.x;
      fBuf[i * 3 + 1] = f.y;
      fBuf[i * 3 + 2] = f.z;
    }

    const nc = Math.min(params.chokes.length, 32);
    const cBuf = this.viewF64(this.ex.chokes_buf_ptr(), nc * 3);
    for (let i = 0; i < nc; i += 1) {
      const c = params.chokes[i];
      cBuf[i * 3] = c.x;
      cBuf[i * 3 + 1] = c.y;
      cBuf[i * 3 + 2] = c.weight;
    }

    this.ex.wasm_project_ballistic(
      params.pos.x,
      params.pos.y,
      params.pos.z,
      params.view.x,
      params.view.y,
      params.view.z,
      params.vel.x,
      params.vel.y,
      params.vel.z,
      params.mechanic,
      params.launchSpeed,
      params.maxRange,
      params.effectRadius,
      params.bounds.minX,
      params.bounds.minY,
      params.bounds.maxX,
      params.bounds.maxY,
      nf,
      nc,
    );

    const res = this.viewF64(this.ex.result_buf_ptr(), 6);
    return {
      landX: res[0],
      landY: res[1],
      landZ: res[2],
      flightTimeS: res[3],
      horizontalDistCm: res[4],
      effectiveRadiusCm: res[5],
    };
  }

  forecastOp(params: {
    sniperCredits: number;
    maxTeammateCredits: number;
    teamTotalCredits: number;
    roundNumber: number;
    isDefender: boolean;
    sniperRetainedOp: boolean;
    ultReady: boolean;
    teamOpRatePrior: number;
    teamSampleN: number;
    leagueMapSidePrior: number;
  }): OpForecastOutput {
    this.ex.wasm_forecast_op(
      params.sniperCredits,
      params.maxTeammateCredits,
      params.teamTotalCredits,
      params.roundNumber,
      params.isDefender ? 1 : 0,
      params.sniperRetainedOp ? 1 : 0,
      params.ultReady ? 1 : 0,
      params.teamOpRatePrior,
      params.teamSampleN,
      params.leagueMapSidePrior,
    );

    const res = this.viewF64(this.ex.result_buf_ptr(), 7);
    return {
      pOperator: res[0],
      pOutlaw: res[1],
      pHeroDrop: res[2],
      shrunkPrior: res[3],
      ciLow: res[4],
      ciHigh: res[5],
      alertTier: Math.round(res[6]),
    };
  }
}
