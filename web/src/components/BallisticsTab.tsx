import React, { useEffect, useMemo, useState } from 'react';
import { Compass } from 'lucide-react';
import type { ArenaBlueprint, BallisticSample, TeamProfile } from '../types';
import type { SightLineWasmKernel } from '../lib/wasmKernel';

interface Props {
  arena: ArenaBlueprint;
  profile: TeamProfile;
  kernel: SightLineWasmKernel;
}

const MECHANIC_NAMES = [
  'Gravity Arc (Molly / Grenade)',
  'Direct Line Ray (Recon / Flash)',
  'Choke Dome Smoke (Aim-Cone Snap)',
  'Displacement Dash (Post-Shot Escape)',
];

function estimateFloorJs(x: number, y: number, samples: { x: number; y: number; z: number }[], fallback: number): number {
  if (samples.length === 0) return fallback;
  const dists = samples
    .map((s) => ({ d2: (x - s.x) ** 2 + (y - s.y) ** 2, z: s.z }))
    .sort((a, b) => a.d2 - b.d2)
    .slice(0, 6);
  let wSum = 0;
  let wzSum = 0;
  for (const item of dists) {
    const w = 1 / (item.d2 + 625);
    wSum += w;
    wzSum += w * item.z;
  }
  return wSum > 0 ? wzSum / wSum : fallback;
}

export const BallisticsTab: React.FC<Props> = ({ arena, profile, kernel }) => {
  const [selectedSampleId, setSelectedSampleId] = useState<string>(profile.ballistic_samples[0]?.id ?? '');
  const [mechanic, setMechanic] = useState<0 | 1 | 2 | 3>(0);
  const [pitchDeg, setPitchDeg] = useState<number>(28);
  const [yawDeg, setYawDeg] = useState<number>(80);
  const [launchSpeed, setLaunchSpeed] = useState<number>(2180);
  const [strafeSpeed, setStrafeSpeed] = useState<number>(210);
  const [sampleHz, setSampleHz] = useState<5 | 1>(5);

  const activeSample: BallisticSample = useMemo(
    () => profile.ballistic_samples.find((s) => s.id === selectedSampleId) ?? profile.ballistic_samples[0],
    [profile.ballistic_samples, selectedSampleId],
  );

  // Sync sliders when preset changes
  useEffect(() => {
    if (!activeSample) return;
    setMechanic(activeSample.mechanic);
    const pDeg = Math.round((Math.asin(Math.max(-0.98, Math.min(0.98, activeSample.view.z))) * 180) / Math.PI);
    const yDeg = Math.round((Math.atan2(activeSample.view.y, activeSample.view.x) * 180) / Math.PI);
    setPitchDeg(pDeg);
    setYawDeg(yDeg);
    setLaunchSpeed(activeSample.launch_speed > 0 ? activeSample.launch_speed : 2200);
    setStrafeSpeed(Math.round(Math.hypot(activeSample.vel.x, activeSample.vel.y)));
    setSampleHz(activeSample.hz === 1 ? 1 : 5);
  }, [activeSample]);

  const viewVec = useMemo(() => {
    const pRad = (pitchDeg * Math.PI) / 180;
    const yRad = (yawDeg * Math.PI) / 180;
    const cp = Math.cos(pRad);
    return {
      x: cp * Math.cos(yRad),
      y: cp * Math.sin(yRad),
      z: Math.sin(pRad),
    };
  }, [pitchDeg, yawDeg]);

  const velVec = useMemo(() => {
    const yRad = (yawDeg * Math.PI) / 180;
    return { x: strafeSpeed * Math.cos(yRad), y: strafeSpeed * Math.sin(yRad), z: 0 };
  }, [strafeSpeed, yawDeg]);

  const castPos = activeSample?.pos ?? { x: 0, y: -1200, z: 300 };

  const ballistic = useMemo(
    () =>
      kernel.projectBallistic({
        pos: castPos,
        view: viewVec,
        vel: velVec,
        mechanic,
        launchSpeed,
        maxRange: activeSample?.max_range ?? 3600,
        effectRadius: activeSample?.radius_cm ?? 400,
        bounds: arena.bounds,
        floorSamples: arena.floor_samples,
        chokes: arena.chokes,
      }),
    [kernel, castPos, viewVec, velVec, mechanic, launchSpeed, activeSample, arena],
  );

  // Compute exact side-elevation parabolic trace matching sightline-core::project_ability_landing
  const elevationTrace = useMemo(() => {
    const pts: { d: number; z: number; floorZ: number }[] = [];
    if (mechanic === 0) {
      const v0 = launchSpeed > 100 ? launchSpeed : 2350;
      let vx = v0 * viewVec.x + 0.35 * velVec.x;
      let vy = v0 * viewVec.y + 0.35 * velVec.y;
      let vz = v0 * viewVec.z;
      let x = castPos.x;
      let y = castPos.y;
      let z = castPos.z + 115;
      const dt = 0.02;
      let t = 0;
      const { minX, minY, maxX, maxY } = arena.bounds;
      pts.push({ d: 0, z, floorZ: estimateFloorJs(x, y, arena.floor_samples, castPos.z) });
      for (let step = 0; step < 175; step += 1) {
        const prevX = x;
        const prevY = y;
        const prevZ = z;
        const prevFloor = estimateFloorJs(x, y, arena.floor_samples, castPos.z);
        x += vx * dt;
        y += vy * dt;
        vz -= 980 * dt;
        z += vz * dt;
        t += dt;
        if (x < minX) {
          x = minX;
          vx = -vx * 0.45;
        } else if (x > maxX) {
          x = maxX;
          vx = -vx * 0.45;
        }
        if (y < minY) {
          y = minY;
          vy = -vy * 0.45;
        } else if (y > maxY) {
          y = maxY;
          vy = -vy * 0.45;
        }
        const curFloor = estimateFloorJs(x, y, arena.floor_samples, castPos.z);
        if (t >= 0.08 && z <= curFloor) {
          const prevGap = prevZ - prevFloor;
          const curGap = z - curFloor;
          const denom = prevGap - curGap;
          const alpha = Math.abs(denom) > 1e-6 ? Math.max(0, Math.min(1, prevGap / denom)) : 1;
          const lx = prevX + alpha * (x - prevX);
          const ly = prevY + alpha * (y - prevY);
          const lz = prevFloor + alpha * (curFloor - prevFloor);
          pts.push({ d: Math.hypot(lx - castPos.x, ly - castPos.y), z: lz, floorZ: lz });
          break;
        }
        if (step % 2 === 0) {
          pts.push({ d: Math.hypot(x - castPos.x, y - castPos.y), z: Math.max(curFloor, z), floorZ: curFloor });
        }
      }
      return pts;
    }

    const steps = 32;
    for (let i = 0; i <= steps; i += 1) {
      const frac = i / steps;
      const wx = castPos.x + (ballistic.landX - castPos.x) * frac;
      const wy = castPos.y + (ballistic.landY - castPos.y) * frac;
      const floorZ = estimateFloorJs(wx, wy, arena.floor_samples, castPos.z);
      let wz: number;
      if (mechanic === 1) {
        wz = castPos.z + 125 + (ballistic.landZ - (castPos.z + 125)) * frac;
      } else {
        const arcLift = mechanic === 2 ? Math.sin(frac * Math.PI) * 320 : Math.sin(frac * Math.PI) * 45;
        wz = castPos.z + 80 + (ballistic.landZ - castPos.z) * frac + arcLift;
      }
      pts.push({ d: Math.hypot(wx - castPos.x, wy - castPos.y), z: Math.max(floorZ, wz), floorZ });
    }
    return pts;
  }, [ballistic, castPos, viewVec, velVec, launchSpeed, mechanic, arena]);

  // Side-elevation SVG scaling
  const svgW = 480;
  const svgH = 205;
  const maxD = Math.max(1200, ballistic.horizontalDistCm * 1.15, ...elevationTrace.map((p) => p.d * 1.08));
  const maxZ = Math.max(
    850,
    ...elevationTrace.map((p) => p.z + 120),
    ...elevationTrace.map((p) => p.floorZ + 120),
  );
  const minZ = 150;
  const sx = (d: number) => 46 + (d / maxD) * (svgW - 68);
  const sy = (z: number) => svgH - 30 - ((z - minZ) / Math.max(1, maxZ - minZ)) * (svgH - 46);

  const arcPath = elevationTrace.map((p, i) => `${i === 0 ? 'M' : 'L'}${sx(p.d).toFixed(1)},${sy(p.z).toFixed(1)}`).join(' ');
  const floorPath = elevationTrace
    .map((p, i) => `${i === 0 ? 'M' : 'L'}${sx(p.d).toFixed(1)},${sy(p.floorZ).toFixed(1)}`)
    .join(' ');

  // Top-down mini arena projection
  const topW = 440;
  const topH = 225;
  const spanX = arena.bounds.maxX - arena.bounds.minX;
  const spanY = arena.bounds.maxY - arena.bounds.minY;
  const tScale = Math.min((topW - 44) / spanX, (topH - 44) / spanY);
  const tx = (wx: number) => (topW - spanX * tScale) / 2 + (wx - arena.bounds.minX) * tScale;
  const ty = (wy: number) => (topH - spanY * tScale) / 2 + (arena.bounds.maxY - wy) * tScale;

  return (
    <div className="workspace-even">
      {/* Left: Side-Elevation Parabolic Reconstruction & Controls */}
      <section className="panel">
        <div className="panel-header">
          <div>
            <h2 className="panel-title">3D-to-2D Utility Landing Reconstruction</h2>
            <p className="panel-subtitle">
              Reconstructs unobserved landing coordinates from GRID supplement position, view, and velocity
            </p>
          </div>
          <span className={`pill mono ${sampleHz === 5 ? 'pill-emerald' : 'pill-amber'}`}>
            {sampleHz === 5 ? '5 Hz Supplement (ok)' : '1 Hz Gap Fallback'}
          </span>
        </div>

        {/* Preset Pills */}
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 12 }}>
          {profile.ballistic_samples.map((s) => (
            <button
              key={s.id}
              type="button"
              className={`btn btn-sm ${selectedSampleId === s.id ? 'btn-primary' : ''}`}
              onClick={() => setSelectedSampleId(s.id)}
            >
              {s.ability}
            </button>
          ))}
          <button
            type="button"
            className={`btn btn-sm ${sampleHz === 1 ? 'btn-primary' : ''}`}
            onClick={() => setSampleHz((h) => (h === 5 ? 1 : 5))}
          >
            Toggle 5 Hz / 1 Hz Rate
          </button>
        </div>

        {/* Side-Elevation Parabolic SVG */}
        <div style={{ background: '#06080d', border: '1px solid var(--border-subtle)', borderRadius: 10, padding: 8 }}>
          <svg viewBox={`0 0 ${svgW} ${svgH}`} width="100%" role="img" aria-label="Side elevation ballistic trajectory">
            {/* Elevation ticks */}
            {[200, 400, 600, 800].map((zTick) =>
              zTick <= maxZ ? (
                <g key={zTick}>
                  <line
                    x1={46}
                    y1={sy(zTick)}
                    x2={svgW - 18}
                    y2={sy(zTick)}
                    stroke="rgba(148,163,184,0.12)"
                  />
                  <text x={40} y={sy(zTick) + 4} textAnchor="end" fill="#8b9bb4" fontSize={10} fontFamily="JetBrains Mono">
                    {zTick}
                  </text>
                </g>
              ) : null,
            )}

            {/* Walkable Floor Elevation Profile z_floor(x, y) */}
            <path d={floorPath} fill="none" stroke="#64748b" strokeWidth={2} strokeDasharray="5 4" />

            {/* Ballistic Trajectory Arc */}
            <path d={arcPath} fill="none" stroke="#38bdf8" strokeWidth={2.6} />

            {/* Release & Impact Markers */}
            <circle cx={sx(0)} cy={sy(castPos.z + 115)} r={5} fill="#cbd5e1" />
            <circle
              cx={sx(ballistic.horizontalDistCm)}
              cy={sy(ballistic.landZ)}
              r={6.5}
              fill="#10b981"
              stroke="#06080d"
              strokeWidth={2}
            />
            <text
              x={sx(ballistic.horizontalDistCm)}
              y={sy(ballistic.landZ) - 11}
              textAnchor="middle"
              fill="#6ee7b7"
              fontSize={10}
              fontFamily="JetBrains Mono"
            >
              Impact {(ballistic.horizontalDistCm / 100).toFixed(1)}m
            </text>

            <text x={svgW / 2} y={svgH - 6} textAnchor="middle" fill="#8b9bb4" fontSize={11}>
              Horizontal Travel (cm) vs Walkable Floor Elevation z_floor (cm)
            </text>
          </svg>
        </div>

        {/* Kinematic Controls */}
        <div style={{ marginTop: 14 }}>
          <div className="control-group">
            <div className="control-row">
              <span>Ability Mechanic Family</span>
              <span className="mono">{MECHANIC_NAMES[mechanic]}</span>
            </div>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              {[0, 1, 2, 3].map((m) => (
                <button
                  key={m}
                  type="button"
                  className={`btn btn-sm ${mechanic === m ? 'btn-primary' : ''}`}
                  onClick={() => setMechanic(m as 0 | 1 | 2 | 3)}
                >
                  {['Gravity Arc', 'Direct Ray', 'Choke Smoke', 'Dash Escape'][m]}
                </button>
              ))}
            </div>
          </div>

          <div className="metric-grid-2">
            <div className="control-group">
              <div className="control-row">
                <span>Aim Pitch</span>
                <span className="mono">{pitchDeg} deg</span>
              </div>
              <input
                type="range"
                min={-20}
                max={60}
                step={1}
                value={pitchDeg}
                onChange={(e) => setPitchDeg(Number(e.target.value))}
                aria-label="Aim pitch degrees"
              />
            </div>

            <div className="control-group">
              <div className="control-row">
                <span>Aim Yaw</span>
                <span className="mono">{yawDeg} deg</span>
              </div>
              <input
                type="range"
                min={-180}
                max={180}
                step={2}
                value={yawDeg}
                onChange={(e) => setYawDeg(Number(e.target.value))}
                aria-label="Aim yaw degrees"
              />
            </div>
          </div>

          <div className="metric-grid-2">
            <div className="control-group" style={{ marginBottom: 0 }}>
              <div className="control-row">
                <span>Launch Speed</span>
                <span className="mono">{launchSpeed} cm/s</span>
              </div>
              <input
                type="range"
                min={1200}
                max={3600}
                step={50}
                value={launchSpeed}
                onChange={(e) => setLaunchSpeed(Number(e.target.value))}
                aria-label="Launch speed cm per second"
              />
            </div>

            <div className="control-group" style={{ marginBottom: 0 }}>
              <div className="control-row">
                <span>Caster Momentum</span>
                <span className="mono">{strafeSpeed} cm/s</span>
              </div>
              <input
                type="range"
                min={0}
                max={540}
                step={15}
                value={strafeSpeed}
                onChange={(e) => setStrafeSpeed(Number(e.target.value))}
                aria-label="Caster velocity cm per second"
              />
            </div>
          </div>
        </div>
      </section>

      {/* Right: Top-Down Arena Landing Projection & Readout */}
      <section className="panel">
        <div className="panel-header">
          <div>
            <h2 className="panel-title">Top-Down Arena Landing Footprint</h2>
            <p className="panel-subtitle">
              <Compass size={13} style={{ verticalAlign: '-2px', marginRight: 5 }} />
              {arena.name} walkable floor mesh ({arena.floor_samples.length} elevation anchors)
            </p>
          </div>
          <span className="pill pill-sky mono">Wasm Ballistics</span>
        </div>

        <div style={{ background: '#06080d', border: '1px solid var(--border-subtle)', borderRadius: 10, padding: 8 }}>
          <svg viewBox={`0 0 ${topW} ${topH}`} width="100%" role="img" aria-label="Top down landing projection">
            {/* Walkable hull */}
            <polygon
              points={arena.walkable_hull.map(([hx, hy]) => `${tx(hx).toFixed(1)},${ty(hy).toFixed(1)}`).join(' ')}
              fill="rgba(18,25,39,0.75)"
              stroke="rgba(148,163,184,0.25)"
              strokeWidth={1.2}
            />

            {/* Floor sample points */}
            {arena.floor_samples.map((fs, i) => (
              <g key={i}>
                <circle cx={tx(fs.x)} cy={ty(fs.y)} r={3} fill="rgba(148,163,184,0.45)" />
                <text x={tx(fs.x) + 5} y={ty(fs.y) + 3} fill="#64748b" fontSize={8.5} fontFamily="JetBrains Mono">
                  z={fs.z}
                </text>
              </g>
            ))}

            {/* Choke saddles */}
            {arena.chokes.map((ch) => (
              <circle
                key={ch.label}
                cx={tx(ch.x)}
                cy={ty(ch.y)}
                r={5}
                fill="none"
                stroke="#f59e0b"
                strokeWidth={1.4}
              />
            ))}

            {/* Aim vector line */}
            <line
              x1={tx(castPos.x)}
              y1={ty(castPos.y)}
              x2={tx(ballistic.landX)}
              y2={ty(ballistic.landY)}
              stroke="#38bdf8"
              strokeWidth={2}
              strokeDasharray="5 4"
            />

            {/* Landing footprint circle */}
            <circle
              cx={tx(ballistic.landX)}
              cy={ty(ballistic.landY)}
              r={Math.max(8, ballistic.effectiveRadiusCm * tScale)}
              fill="rgba(16, 185, 129, 0.16)"
              stroke="#10b981"
              strokeWidth={2}
            />
            <circle cx={tx(castPos.x)} cy={ty(castPos.y)} r={4.5} fill="#f3f1eb" />
            <circle cx={tx(ballistic.landX)} cy={ty(ballistic.landY)} r={4} fill="#10b981" />
          </svg>
        </div>

        <div className="metric-grid-2" style={{ marginTop: 14 }}>
          <div className="metric-card">
            <div className="metric-label">Flight Duration</div>
            <div className="metric-val mono">{ballistic.flightTimeS.toFixed(2)}s</div>
            <div className="metric-note">Deterministic dt = 20 ms</div>
          </div>
          <div className="metric-card">
            <div className="metric-label">Horizontal Travel</div>
            <div className="metric-val mono" style={{ color: '#38bdf8' }}>
              {(ballistic.horizontalDistCm / 100).toFixed(1)} m
            </div>
            <div className="metric-note">Effect radius {(ballistic.effectiveRadiusCm / 100).toFixed(1)} m</div>
          </div>
          <div className="metric-card">
            <div className="metric-label">Projected Landing (X, Y)</div>
            <div className="metric-val mono" style={{ fontSize: 16 }}>
              {Math.round(ballistic.landX)}, {Math.round(ballistic.landY)}
            </div>
            <div className="metric-note">Centimetres in arena frame</div>
          </div>
          <div className="metric-card">
            <div className="metric-label">Floor Mesh Elevation Z</div>
            <div className="metric-val mono" style={{ fontSize: 16, color: '#6ee7b7' }}>
              {ballistic.landZ.toFixed(1)} cm
            </div>
            <div className="metric-note">k-NN inverse-distance mesh</div>
          </div>
        </div>
      </section>
    </div>
  );
};
