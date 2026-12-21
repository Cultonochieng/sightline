import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { describe, expect, it, beforeAll, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { SightLineWasmKernel } from '../lib/wasmKernel';
import { parseGridJsonlClient } from '../lib/gridBrowserParser';
import App from '../App';
import type { SightlineRay, TourPack, UtilityPuckState } from '../types';

const WASM_PATH = resolve(__dirname, '../../public/sightline_wasm.wasm');
const PACK_PATH = resolve(__dirname, '../../public/data/synthetic/tour_pack.json');

let wasmBytes: Uint8Array;
let packJson: TourPack;
let kernel: SightLineWasmKernel;

beforeAll(async () => {
  wasmBytes = new Uint8Array(await readFile(WASM_PATH));
  packJson = JSON.parse(await readFile(PACK_PATH, 'utf-8')) as TourPack;
  kernel = await SightLineWasmKernel.fromBytes(wasmBytes);
});

describe('SightLine real Rust/Wasm kernel', () => {
  it('loads the compiled no_std Wasm module under 48 KB', () => {
    expect(kernel.byteLength).toBeGreaterThan(8_000);
    expect(kernel.byteLength).toBeLessThan(48_000);
  });

  it('severs an Operator sightline analytically when a Smoke Dome intersects with chord >= 180 cm', () => {
    const rays: SightlineRay[] = [{ id: 1, ox: 0, oy: 1200, tx: 0, ty: -800, weight: 1.5, t_sec: 7.0 }];
    const pucks: UtilityPuckState[] = [
      {
        id: 's1',
        label: 'Smoke Dome',
        kind: 0,
        x: 0,
        y: 200,
        radiusCm: 415,
        castT: 1.0,
        bloomDelay: 1.0,
        duration: 15.0,
        enabled: true,
      },
    ];
    const res = kernel.evalOcclusion(rays, pucks, 0.45, 5.0);
    expect(res.raysSeveredFraction).toBeCloseTo(1.0, 2);
    expect(res.rayCuts[0]).toBeLessThan(0.5);
    expect(res.windowDurationS).toBeGreaterThan(10.0);
    expect(res.minHazard).toBeLessThan(0.12);
  });

  it('runs deterministic 2-stage optimal counter-clear solver across multi-ray fans', () => {
    const rays = packJson.profiles[0].rays;
    const planA = kernel.solveCounterClear(rays, 415, 950, 0.48);
    const planB = kernel.solveCounterClear(rays, 415, 950, 0.48);
    expect(planA.smokeX).toBeCloseTo(planB.smokeX, 6);
    expect(planA.smokeY).toBeCloseTo(planB.smokeY, 6);
    expect(planA.raysSeveredFraction).toBeGreaterThan(0.5);
    expect(planA.minHazard).toBeLessThan(planA.dryHazard);
  });

  it('detects Teammate Hero-Drop Operator buys when sniper bank < 4700 cr', () => {
    const out = kernel.forecastOp({
      sniperCredits: 2350,
      maxTeammateCredits: 6450,
      teamTotalCredits: 22400,
      roundNumber: 6,
      isDefender: true,
      sniperRetainedOp: false,
      ultReady: true,
      teamOpRatePrior: 0.56,
      teamSampleN: 64,
      leagueMapSidePrior: 0.34,
    });
    expect(out.pHeroDrop).toBeGreaterThan(0.15);
    expect(out.pOperator).toBeGreaterThan(0.15);
  });

  it('enforces zero Operator probability on pistol rounds and raises Outlaw risk on Round 3', () => {
    const pistol = kernel.forecastOp({
      sniperCredits: 800,
      maxTeammateCredits: 800,
      teamTotalCredits: 4000,
      roundNumber: 1,
      isDefender: true,
      sniperRetainedOp: false,
      ultReady: false,
      teamOpRatePrior: 0.55,
      teamSampleN: 50,
      leagueMapSidePrior: 0.34,
    });
    expect(pistol.pOperator).toBe(0);

    const bonus = kernel.forecastOp({
      sniperCredits: 3200,
      maxTeammateCredits: 3300,
      teamTotalCredits: 15000,
      roundNumber: 3,
      isDefender: true,
      sniperRetainedOp: false,
      ultReady: false,
      teamOpRatePrior: 0.45,
      teamSampleN: 50,
      leagueMapSidePrior: 0.34,
    });
    expect(bonus.pOutlaw).toBeGreaterThan(0.25);
  });

  it('projects 3D parabolic gravity arc onto k-NN walkable floor mesh', () => {
    const arena = packJson.arenas[0];
    const out = kernel.projectBallistic({
      pos: { x: -1800, y: -600, z: 300 },
      view: { x: 0.0, y: 0.866, z: 0.5 },
      vel: { x: 0, y: 180, z: 0 },
      mechanic: 0,
      launchSpeed: 2150,
      maxRange: 3800,
      effectRadius: 390,
      bounds: arena.bounds,
      floorSamples: arena.floor_samples,
      chokes: arena.chokes,
    });
    expect(out.flightTimeS).toBeGreaterThan(0.5);
    expect(out.horizontalDistCm).toBeGreaterThan(1200);
    expect(out.landZ).toBeGreaterThan(250);
  });
});

describe('Client-side zero-upload GRID JSONL parser', () => {
  it('parses the embedded sample GRID stream with Hero-Drop, Op kill, and post-shot dash', () => {
    const res = parseGridJsonlClient(packJson.sample_grid_jsonl);
    expect(res.validRounds).toBe(1);
    expect(res.heroDropsDetected).toBe(1);
    expect(res.operatorKills).toBe(1);
    expect(res.postShotEscapes).toBe(1);
    expect(res.rays.length).toBe(1);
  });

  it('drops rolled-back games and clears undone purchases cleanly', () => {
    const extraRollback = JSON.stringify({
      occurredAt: '2026-03-14T19:01:00.000Z',
      seriesId: '990001',
      events: [{ id: 'rb', type: 'series-!started-game', target: { id: 'g-foundry-1' } }],
    });
    const res = parseGridJsonlClient(`${packJson.sample_grid_jsonl}\n${extraRollback}`);
    expect(res.rolledBackGames).toBe(1);
    expect(res.validRounds).toBe(0);
    expect(res.rays.length).toBe(0);
  });
});

describe('SightLine tactical console UI integration', () => {
  it('boots with real Wasm and switches cleanly across all 4 coaching tabs', async () => {
    // Mock HTMLCanvasElement.getContext for jsdom
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      save: vi.fn(),
      restore: vi.fn(),
      scale: vi.fn(),
      fillRect: vi.fn(),
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      closePath: vi.fn(),
      fill: vi.fn(),
      stroke: vi.fn(),
      arc: vi.fn(),
      setLineDash: vi.fn(),
      fillText: vi.fn(),
    } as unknown as CanvasRenderingContext2D);

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.endsWith('.wasm')) {
          return {
            ok: true,
            status: 200,
            arrayBuffer: async () => wasmBytes.buffer.slice(wasmBytes.byteOffset, wasmBytes.byteOffset + wasmBytes.byteLength),
          };
        }
        return {
          ok: true,
          status: 200,
          json: async () => packJson,
        };
      }),
    );

    render(<App />);

    await waitFor(() => {
      expect(screen.getByText(/Sightline Occlusion & Counter-Clear Sandbox/i)).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /Solve Optimal Counter-Clear/i }));
    await waitFor(() => {
      expect(screen.getByText(/Solved/i)).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('tab', { name: /Freeze-Time Op Forecaster/i }));
    expect(screen.getByText(/Teammate Hero-Drop Detected/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('tab', { name: /3D Utility Ballistics/i }));
    expect(screen.getByText(/3D-to-2D Utility Landing Reconstruction/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('tab', { name: /IGL Call Sheet & Local GRID/i }));
    fireEvent.click(screen.getByRole('button', { name: /Load Sample GRID JSONL Stream/i }));
    expect(screen.getByText(/synthetic_grid_series_990001.jsonl/i)).toBeInTheDocument();
  });
});
