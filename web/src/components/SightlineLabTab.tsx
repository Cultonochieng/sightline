import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Crosshair, RotateCcw, Sparkles, Timer } from 'lucide-react';
import type {
  ArenaBlueprint,
  CounterClearPlan,
  OcclusionResult,
  TeamProfile,
  UtilityKind,
  UtilityPuckState,
} from '../types';
import type { SightLineWasmKernel } from '../lib/wasmKernel';

interface Props {
  arena: ArenaBlueprint;
  profile: TeamProfile;
  kernel: SightLineWasmKernel;
  pucks: UtilityPuckState[];
  setPucks: React.Dispatch<React.SetStateAction<UtilityPuckState[]>>;
  lastPlan: CounterClearPlan | null;
  onSolveOptimal: () => void;
  onResetPucks: () => void;
}

const KIND_META: Record<UtilityKind, { name: string; color: string; fill: string; cost: number }> = {
  0: { name: 'Smoke Dome', color: '#38bdf8', fill: 'rgba(56, 189, 248, 0.19)', cost: 200 },
  1: { name: 'Recon Pulse', color: '#22d3ee', fill: 'rgba(34, 211, 238, 0.12)', cost: 0 },
  2: { name: 'Pop-Flash', color: '#f59e0b', fill: 'rgba(245, 158, 11, 0.14)', cost: 250 },
};

export const SightlineLabTab: React.FC<Props> = ({
  arena,
  profile,
  kernel,
  pucks,
  setPucks,
  lastPlan,
  onSolveOptimal,
  onResetPucks,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const draggingIdRef = useRef<string | null>(null);
  const [inspectT, setInspectT] = useState<number>(6.0);
  const [hoverPuckId, setHoverPuckId] = useState<string | null>(null);

  const occlusion: OcclusionResult = useMemo(
    () => kernel.evalOcclusion(profile.rays, pucks, profile.dry_fb_rate, inspectT),
    [kernel, profile.rays, pucks, profile.dry_fb_rate, inspectT],
  );

  // Sync inspectT into the peak entry window when a fresh solver plan lands
  useEffect(() => {
    if (lastPlan && lastPlan.windowEndS > lastPlan.windowStartS) {
      const mid = Number(((lastPlan.windowStartS + lastPlan.windowEndS) / 2).toFixed(1));
      setInspectT(Math.max(0.5, Math.min(29.5, mid)));
    }
  }, [lastPlan]);

  // Coordinate transforms between world centimetres and canvas pixels
  const getTransform = (width: number, height: number) => {
    const pad = 32;
    const { minX, minY, maxX, maxY } = arena.bounds;
    const spanX = Math.max(1, maxX - minX);
    const spanY = Math.max(1, maxY - minY);
    const scale = Math.min((width - pad * 2) / spanX, (height - pad * 2) / spanY);
    const offsetX = (width - spanX * scale) / 2 - minX * scale;
    const offsetY = (height - spanY * scale) / 2 + maxY * scale;

    return {
      scale,
      toCanvasX: (wx: number) => wx * scale + offsetX,
      toCanvasY: (wy: number) => offsetY - wy * scale,
      toWorldX: (cx: number) => (cx - offsetX) / scale,
      toWorldY: (cy: number) => (offsetY - cy) / scale,
    };
  };

  // Render HiDPI 60fps tactical arena
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = Math.max(2, window.devicePixelRatio || 1);
    const rect = canvas.getBoundingClientRect();
    const cssW = Math.max(640, rect.width || 800);
    const cssH = Math.max(420, rect.height || 525);
    if (canvas.width !== Math.round(cssW * dpr) || canvas.height !== Math.round(cssH * dpr)) {
      canvas.width = Math.round(cssW * dpr);
      canvas.height = Math.round(cssH * dpr);
    }

    ctx.save();
    ctx.scale(dpr, dpr);
    const tf = getTransform(cssW, cssH);

    // 1. Deep slate background
    ctx.fillStyle = '#06080d';
    ctx.fillRect(0, 0, cssW, cssH);

    // 2. Subtle tactical coordinate grid (every 1000 cm = 10 m)
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.07)';
    ctx.lineWidth = 1;
    for (let gx = -3000; gx <= 3000; gx += 1000) {
      const px = tf.toCanvasX(gx);
      ctx.beginPath();
      ctx.moveTo(px, 14);
      ctx.lineTo(px, cssH - 14);
      ctx.stroke();
    }
    for (let gy = -2500; gy <= 2500; gy += 1000) {
      const py = tf.toCanvasY(gy);
      ctx.beginPath();
      ctx.moveTo(14, py);
      ctx.lineTo(cssW - 14, py);
      ctx.stroke();
    }

    // 3. Walkable hull polygon
    if (arena.walkable_hull.length >= 3) {
      ctx.beginPath();
      arena.walkable_hull.forEach(([hx, hy], idx) => {
        const px = tf.toCanvasX(hx);
        const py = tf.toCanvasY(hy);
        if (idx === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      ctx.closePath();
      ctx.fillStyle = 'rgba(18, 25, 39, 0.72)';
      ctx.fill();
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.22)';
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }

    // 4. Elevation contour halos around high-ground floor samples
    for (const fs of arena.floor_samples) {
      if (fs.z >= 380) {
        const px = tf.toCanvasX(fs.x);
        const py = tf.toCanvasY(fs.y);
        const r = 420 * tf.scale;
        ctx.beginPath();
        ctx.arc(px, py, r, 0, Math.PI * 2);
        ctx.strokeStyle = 'rgba(148, 163, 184, 0.14)';
        ctx.setLineDash([4, 4]);
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.setLineDash([]);
      }
    }

    // 5. Cover wall segments
    ctx.strokeStyle = 'rgba(203, 213, 225, 0.34)';
    ctx.lineWidth = 3.5;
    ctx.lineCap = 'round';
    for (const [x1, y1, x2, y2] of arena.walls) {
      ctx.beginPath();
      ctx.moveTo(tf.toCanvasX(x1), tf.toCanvasY(y1));
      ctx.lineTo(tf.toCanvasX(x2), tf.toCanvasY(y2));
      ctx.stroke();
    }

    // 6. Site zones
    for (const site of arena.sites) {
      const sx = tf.toCanvasX(site.cx);
      const sy = tf.toCanvasY(site.cy);
      const sr = site.radius * tf.scale;
      ctx.beginPath();
      ctx.arc(sx, sy, sr, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(56, 189, 248, 0.045)';
      ctx.fill();
      ctx.strokeStyle = 'rgba(56, 189, 248, 0.22)';
      ctx.lineWidth = 1.25;
      ctx.stroke();

      ctx.fillStyle = 'rgba(226, 232, 240, 0.55)';
      ctx.font = '700 13px "Plus Jakarta Sans", sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(`SITE ${site.label}`, sx, sy - sr + 14);
    }

    // 7. Callout labels
    ctx.fillStyle = 'rgba(139, 155, 180, 0.65)';
    ctx.font = '500 11px "Plus Jakarta Sans", sans-serif';
    ctx.textAlign = 'center';
    for (const c of arena.callouts) {
      ctx.fillText(c.name, tf.toCanvasX(c.x), tf.toCanvasY(c.y));
    }

    // 8. Choke saddle markers
    for (const ch of arena.chokes) {
      const cx = tf.toCanvasX(ch.x);
      const cy = tf.toCanvasY(ch.y);
      ctx.beginPath();
      ctx.arc(cx, cy, 4, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(148, 163, 184, 0.45)';
      ctx.fill();
    }

    // 9. Historical Operator Sightline Rays with Wasm Analytic Smoke Severing
    profile.rays.forEach((ray, idx) => {
      const ox = tf.toCanvasX(ray.ox);
      const oy = tf.toCanvasY(ray.oy);
      const tx = tf.toCanvasX(ray.tx);
      const ty = tf.toCanvasY(ray.ty);
      const cutS = occlusion.rayCuts[idx] ?? 1.0;

      if (cutS < 0.999) {
        const cx = ox + (tx - ox) * cutS;
        const cy = oy + (ty - oy) * cutS;

        // Safe severed segment behind smoke
        ctx.beginPath();
        ctx.moveTo(cx, cy);
        ctx.lineTo(tx, ty);
        ctx.strokeStyle = 'rgba(100, 116, 139, 0.34)';
        ctx.lineWidth = 1.6;
        ctx.setLineDash([5, 5]);
        ctx.stroke();
        ctx.setLineDash([]);

        // Live stub from sniper to smoke edge
        ctx.beginPath();
        ctx.moveTo(ox, oy);
        ctx.lineTo(cx, cy);
        ctx.strokeStyle = 'rgba(244, 63, 94, 0.85)';
        ctx.lineWidth = 2.2;
        ctx.stroke();

        // Severed contact point ring
        ctx.beginPath();
        ctx.arc(cx, cy, 3.8, 0, Math.PI * 2);
        ctx.fillStyle = '#38bdf8';
        ctx.fill();
      } else {
        // Unoccluded live Operator sightline
        ctx.beginPath();
        ctx.moveTo(ox, oy);
        ctx.lineTo(tx, ty);
        ctx.strokeStyle = 'rgba(244, 63, 94, 0.72)';
        ctx.lineWidth = 2.1;
        ctx.stroke();

        // Target death marker
        ctx.beginPath();
        ctx.arc(tx, ty, 3, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(244, 63, 94, 0.85)';
        ctx.fill();
      }
    });

    // 10. Sniper Anchor Cluster & Post-Shot Dash Escape Vector
    const ax = tf.toCanvasX(profile.anchor.x);
    const ay = tf.toCanvasY(profile.anchor.y);
    const ex = tf.toCanvasX(profile.anchor.x + profile.escape_vector.dx);
    const ey = tf.toCanvasY(profile.anchor.y + profile.escape_vector.dy);

    ctx.beginPath();
    ctx.moveTo(ax, ay);
    ctx.lineTo(ex, ey);
    ctx.strokeStyle = '#f59e0b';
    ctx.lineWidth = 2;
    ctx.setLineDash([6, 4]);
    ctx.stroke();
    ctx.setLineDash([]);

    // Arrowhead on escape vector
    const ang = Math.atan2(ey - ay, ex - ax);
    ctx.beginPath();
    ctx.moveTo(ex, ey);
    ctx.lineTo(ex - 9 * Math.cos(ang - 0.45), ey - 9 * Math.sin(ang - 0.45));
    ctx.lineTo(ex - 9 * Math.cos(ang + 0.45), ey - 9 * Math.sin(ang + 0.45));
    ctx.closePath();
    ctx.fillStyle = '#f59e0b';
    ctx.fill();

    // Sniper anchor diamond
    ctx.beginPath();
    ctx.arc(ax, ay, 8, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(244, 63, 94, 0.22)';
    ctx.fill();
    ctx.beginPath();
    ctx.arc(ax, ay, 4.5, 0, Math.PI * 2);
    ctx.fillStyle = '#f43f5e';
    ctx.fill();
    ctx.strokeStyle = '#06080d';
    ctx.lineWidth = 1.5;
    ctx.stroke();

    ctx.fillStyle = '#fda4af';
    ctx.font = '600 11px "JetBrains Mono", monospace';
    ctx.textAlign = 'left';
    ctx.fillText(`${profile.sniper_name} (${profile.sniper_agent})`, ax + 11, ay - 6);

    ctx.fillStyle = '#fcd34d';
    ctx.font = '500 10px "JetBrains Mono", monospace';
    ctx.fillText(`${profile.escape_ability} ${profile.median_escape_sec}s`, ex + 6, ey + 3);

    // 11. Draggable Counter-Utility Pucks
    for (const puck of pucks) {
      if (!puck.enabled) continue;
      const meta = KIND_META[puck.kind];
      const px = tf.toCanvasX(puck.x);
      const py = tf.toCanvasY(puck.y);
      const pr = puck.radiusCm * tf.scale;
      const activeAtT =
        inspectT >= puck.castT + puck.bloomDelay &&
        inspectT <= puck.castT + puck.bloomDelay + puck.duration;

      ctx.beginPath();
      ctx.arc(px, py, pr, 0, Math.PI * 2);
      ctx.fillStyle = activeAtT ? meta.fill : 'rgba(148, 163, 184, 0.05)';
      ctx.fill();
      ctx.strokeStyle = activeAtT ? meta.color : 'rgba(148, 163, 184, 0.35)';
      ctx.lineWidth = hoverPuckId === puck.id ? 2.5 : 1.75;
      if (!activeAtT) ctx.setLineDash([4, 4]);
      ctx.stroke();
      ctx.setLineDash([]);

      // Drag handle core
      ctx.beginPath();
      ctx.arc(px, py, 7.5, 0, Math.PI * 2);
      ctx.fillStyle = '#0d111a';
      ctx.fill();
      ctx.strokeStyle = meta.color;
      ctx.lineWidth = 2.2;
      ctx.stroke();

      ctx.fillStyle = '#f3f1eb';
      ctx.font = '600 11px "JetBrains Mono", monospace';
      ctx.textAlign = 'center';
      ctx.fillText(puck.label, px, py - 14);
    }

    // 12. Subtle telemetry corner watermark inside canvas
    ctx.fillStyle = 'rgba(139, 155, 180, 0.72)';
    ctx.font = '500 11px "JetBrains Mono", monospace';
    ctx.textAlign = 'left';
    ctx.fillText(
      `t = ${inspectT.toFixed(1)}s | Severed ${(occlusion.raysSeveredFraction * 100).toFixed(0)}% | Drag pucks to simulate`,
      14,
      cssH - 12,
    );

    ctx.restore();
  }, [arena, profile, pucks, occlusion, inspectT, hoverPuckId]);

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const cx = e.clientX - rect.left;
    const cy = e.clientY - rect.top;
    const tf = getTransform(rect.width, rect.height);

    let hitId: string | null = null;
    let bestD = 36;
    for (const p of pucks) {
      if (!p.enabled) continue;
      const d = Math.hypot(tf.toCanvasX(p.x) - cx, tf.toCanvasY(p.y) - cy);
      if (d < bestD) {
        bestD = d;
        hitId = p.id;
      }
    }
    if (hitId) {
      draggingIdRef.current = hitId;
      setHoverPuckId(hitId);
      canvas.setPointerCapture(e.pointerId);
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const cx = e.clientX - rect.left;
    const cy = e.clientY - rect.top;
    const tf = getTransform(rect.width, rect.height);

    if (draggingIdRef.current) {
      const wx = Math.max(arena.bounds.minX + 180, Math.min(arena.bounds.maxX - 180, tf.toWorldX(cx)));
      const wy = Math.max(arena.bounds.minY + 180, Math.min(arena.bounds.maxY - 180, tf.toWorldY(cy)));
      const targetId = draggingIdRef.current;
      setPucks((prev) =>
        prev.map((p) => (p.id === targetId ? { ...p, x: Math.round(wx), y: Math.round(wy) } : p)),
      );
      return;
    }

    let found: string | null = null;
    for (const p of pucks) {
      if (!p.enabled) continue;
      if (Math.hypot(tf.toCanvasX(p.x) - cx, tf.toCanvasY(p.y) - cy) < 28) {
        found = p.id;
        break;
      }
    }
    setHoverPuckId(found);
  };

  const handlePointerUp = () => {
    draggingIdRef.current = null;
  };

  const timelineSampled = useMemo(() => {
    // Downsample 301 ticks into 60 visual buckets of 0.5s each for crisp rendering
    const buckets: { t: number; val: number }[] = [];
    for (let i = 0; i < 60; i += 1) {
      const idx = Math.min(occlusion.timeline.length - 1, i * 5);
      buckets.push({ t: i * 0.5, val: occlusion.timeline[idx] ?? 1.0 });
    }
    return buckets;
  }, [occlusion.timeline]);

  const reductionPct = Math.round(
    occlusion.dryHazard > 0 ? (occlusion.hazardReduction / occlusion.dryHazard) * 100 : 0,
  );

  return (
    <div className="workspace-split">
      {/* Left Focal Stage: Interactive 60fps Wasm Canvas + 0.1s Entry Timeline */}
      <section className="panel">
        <div className="panel-header">
          <div>
            <h2 className="panel-title">
              {arena.name} Sightline Occlusion &amp; Counter-Clear Sandbox
            </h2>
            <p className="panel-subtitle">
              {profile.team_name} vs {profile.primary_choke} anchor ({profile.rays.length} Operator sightlines)
            </p>
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button type="button" className="btn btn-primary btn-sm" onClick={onSolveOptimal}>
              <Sparkles size={14} />
              Solve Optimal Counter-Clear (Wasm)
            </button>
            <button type="button" className="btn btn-sm" onClick={onResetPucks}>
              <RotateCcw size={14} />
              Reset
            </button>
          </div>
        </div>

        <div className="canvas-stage" style={{ cursor: hoverPuckId ? 'grab' : 'default' }}>
          <canvas
            ref={canvasRef}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerCancel={handlePointerUp}
            aria-label="Interactive tactical arena sightline canvas"
          />
        </div>

        <div className="canvas-legend">
          <span className="legend-item">
            <span className="legend-dot" style={{ background: '#f43f5e' }} />
            Active Sniper Ray
          </span>
          <span className="legend-item">
            <span className="legend-dot" style={{ background: '#38bdf8' }} />
            Smoke Dome Sever Point
          </span>
          <span className="legend-item">
            <span className="legend-dot" style={{ background: '#f59e0b' }} />
            Post-Shot Escape Vector / Flash
          </span>
          <span className="legend-item">
            <span className="legend-dot" style={{ background: '#22d3ee' }} />
            Recon Flush Radius
          </span>
        </div>

        {/* 0.1s Entry Window Timeline */}
        <div className="timeline-box">
          <div className="control-row">
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontWeight: 600 }}>
              <Timer size={14} color="#38bdf8" />
              Safe Entry Window Timeline (0.1s Rust/Wasm sweep)
            </span>
            <span className="mono" style={{ color: '#cbd5e1' }}>
              Inspect clock: {inspectT.toFixed(1)}s
            </span>
          </div>
          <div className="timeline-track" role="group" aria-label="Entry window safety timeline">
            {timelineSampled.map((b) => {
              const isSafe = b.val <= 0.35;
              const isPartial = b.val > 0.35 && b.val <= 0.72;
              const bg = isSafe
                ? '#10b981'
                : isPartial
                  ? '#f59e0b'
                  : 'rgba(244, 63, 94, 0.45)';
              const isCurrent = Math.abs(b.t - inspectT) < 0.3;
              return (
                <button
                  key={b.t}
                  type="button"
                  title={`t=${b.t.toFixed(1)}s residual=${(b.val * 100).toFixed(0)}%`}
                  onClick={() => setInspectT(b.t)}
                  style={{
                    flex: 1,
                    border: 'none',
                    padding: 0,
                    background: bg,
                    cursor: 'pointer',
                    boxShadow: isCurrent ? 'inset 0 0 0 2px #f3f1eb' : 'none',
                  }}
                />
              );
            })}
          </div>
          <div style={{ marginTop: 8 }}>
            <input
              type="range"
              min={0}
              max={29.5}
              step={0.5}
              value={inspectT}
              onChange={(e) => setInspectT(Number(e.target.value))}
              aria-label="Inspect round clock seconds"
            />
          </div>
        </div>
      </section>

      {/* Right Coaching Inspector */}
      <aside className="panel">
        <div className="panel-header">
          <div>
            <h2 className="panel-title">Counter-Clear Telemetry</h2>
            <p className="panel-subtitle">Real-time Wasm evaluation from linear memory</p>
          </div>
          {lastPlan && (
            <span className="pill pill-emerald mono">
              Solved {lastPlan.solveMs.toFixed(2)} ms
            </span>
          )}
        </div>

        <div className="metric-grid-3">
          <div className="metric-card">
            <div className="metric-label">Rays Severed</div>
            <div className="metric-val mono" style={{ color: '#38bdf8' }}>
              {(occlusion.raysSeveredFraction * 100).toFixed(0)}%
            </div>
            <div className="metric-note">at t = {inspectT.toFixed(1)}s</div>
          </div>
          <div className="metric-card">
            <div className="metric-label">Safe Window</div>
            <div className="metric-val mono" style={{ color: '#10b981' }}>
              {occlusion.windowDurationS.toFixed(1)}s
            </div>
            <div className="metric-note mono">
              {occlusion.windowDurationS > 0
                ? `${occlusion.windowStartS.toFixed(1)}s - ${occlusion.windowEndS.toFixed(1)}s`
                : 'No clear window'}
            </div>
          </div>
          <div className="metric-card">
            <div className="metric-label">Hazard Drop</div>
            <div className="metric-val mono" style={{ color: reductionPct >= 50 ? '#10b981' : '#f59e0b' }}>
              -{reductionPct}%
            </div>
            <div className="metric-note mono">
              {(occlusion.dryHazard * 100).toFixed(1)}% -&gt; {(occlusion.minHazard * 100).toFixed(1)}%
            </div>
          </div>
        </div>

        {/* Historical First-Blood Hazard Proof Card */}
        <div className="alert-banner emerald" style={{ marginBottom: 14 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ fontWeight: 600, fontSize: 13 }}>
              <Crosshair size={13} style={{ verticalAlign: '-2px', marginRight: 6 }} />
              Empirical First-Blood Hazard ({profile.team_name})
            </span>
            <span className="pill mono">{profile.evidence_status}</span>
          </div>
          <div className="mono" style={{ fontSize: 12, marginTop: 6, color: '#cbd5e1' }}>
            Dry Peek FB: {(profile.dry_fb_rate * 100).toFixed(1)}% (95% CI {(profile.dry_fb_ci95[0] * 100).toFixed(0)}-{(profile.dry_fb_ci95[1] * 100).toFixed(0)}%, n={profile.dry_fb_n})
          </div>
          <div className="mono" style={{ fontSize: 12, marginTop: 2, color: '#6ee7b7' }}>
            Occluded FB: {(profile.occ_fb_rate * 100).toFixed(1)}% (95% CI {(profile.occ_fb_ci95[0] * 100).toFixed(0)}-{(profile.occ_fb_ci95[1] * 100).toFixed(0)}%, n={profile.occ_fb_n})
          </div>
        </div>

        {/* Utility Puck Controls */}
        <div className="panel-title" style={{ fontSize: 13, marginBottom: 8 }}>
          Active Counter-Utility Kit (Drag on Canvas)
        </div>
        {pucks.map((puck) => {
          const meta = KIND_META[puck.kind];
          return (
            <div key={puck.id} className="puck-card">
              <div className="puck-card-top">
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, cursor: 'pointer', fontWeight: 600, fontSize: 13 }}>
                  <input
                    type="checkbox"
                    checked={puck.enabled}
                    onChange={(e) => {
                      const next = e.target.checked;
                      setPucks((prev) =>
                        prev.map((item) => (item.id === puck.id ? { ...item, enabled: next } : item)),
                      );
                    }}
                  />
                  <span style={{ color: meta.color }}>{puck.label}</span>
                </label>
                <span className="mono" style={{ fontSize: 11, color: '#8b9bb4' }}>
                  ({puck.x}, {puck.y}) cm
                </span>
              </div>
              <div className="control-row" style={{ fontSize: 11 }}>
                <span>Cast Time: {puck.castT.toFixed(1)}s (bloom +{puck.bloomDelay}s, lasts {puck.duration}s)</span>
                <span className="mono">{meta.cost} cr</span>
              </div>
              <input
                type="range"
                min={0}
                max={20}
                step={0.5}
                value={puck.castT}
                onChange={(e) => {
                  const val = Number(e.target.value);
                  setPucks((prev) =>
                    prev.map((item) => (item.id === puck.id ? { ...item, castT: val } : item)),
                  );
                }}
                aria-label={`${puck.label} cast time`}
              />
            </div>
          );
        })}
      </aside>
    </div>
  );
};
