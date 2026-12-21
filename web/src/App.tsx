import React, { useEffect, useMemo, useState } from 'react';
import { Activity, Compass, Crosshair, FileText } from 'lucide-react';
import type {
  ArenaBlueprint,
  CounterClearPlan,
  ParsedGridSummary,
  TeamProfile,
  TourPack,
  UtilityPuckState,
} from './types';
import { SightLineWasmKernel } from './lib/wasmKernel';
import { SightlineLabTab } from './components/SightlineLabTab';
import { OpForecasterTab } from './components/OpForecasterTab';
import { BallisticsTab } from './components/BallisticsTab';
import { CallSheetTab } from './components/CallSheetTab';

type TabKey = 'lab' | 'forecast' | 'ballistics' | 'callsheet';

function defaultPucksForProfile(arena: ArenaBlueprint, profile: TeamProfile): UtilityPuckState[] {
  const choke = arena.chokes.find((c) => c.label === profile.primary_choke) ?? arena.chokes[0];
  // Start slightly off-angle in mid-corridor so coaches immediately see the live unoccluded
  // sniper sightlines and the dramatic before-to-after severing when dragging or running the Wasm solver.
  const offsetSign = (choke?.x ?? 0) < 0 ? 1 : -1;
  const sx = (choke ? choke.x : 0) + offsetSign * 860;
  const sy = (choke ? choke.y : 0) - 220;
  return [
    {
      id: 'smoke-1',
      label: 'Smoke Dome',
      kind: 0,
      x: Math.round(sx),
      y: Math.round(sy),
      radiusCm: 415,
      castT: 1.5,
      bloomDelay: 1.1,
      duration: 15.0,
      enabled: true,
    },
    {
      id: 'recon-1',
      label: 'Recon Pulse',
      kind: 1,
      x: Math.round(profile.anchor.x + offsetSign * 920),
      y: Math.round(profile.anchor.y - 240),
      radiusCm: 900,
      castT: 2.0,
      bloomDelay: 1.0,
      duration: 4.5,
      enabled: false,
    },
    {
      id: 'flash-1',
      label: 'Pop-Flash',
      kind: 2,
      x: Math.round(profile.anchor.x + offsetSign * 780),
      y: Math.round(profile.anchor.y - 680),
      radiusCm: 950,
      castT: 3.2,
      bloomDelay: 0.7,
      duration: 2.0,
      enabled: false,
    },
  ];
}

export const App: React.FC = () => {
  const [pack, setPack] = useState<TourPack | null>(null);
  const [kernel, setKernel] = useState<SightLineWasmKernel | null>(null);
  const [error, setError] = useState<string>('');
  const [activeTab, setActiveTab] = useState<TabKey>('lab');
  const [teamId, setTeamId] = useState<string>('');
  const [arenaId, setArenaId] = useState<string>('');
  const [pucks, setPucks] = useState<UtilityPuckState[]>([]);
  const [lastPlan, setLastPlan] = useState<CounterClearPlan | null>(null);
  const [localProfile, setLocalProfile] = useState<TeamProfile | null>(null);

  useEffect(() => {
    let alive = true;
    const base = import.meta.env.BASE_URL || './';
    Promise.all([
      fetch(`${base}data/synthetic/tour_pack.json`).then((r) => {
        if (!r.ok) throw new Error(`Failed to load tour pack: HTTP ${r.status}`);
        return r.json() as Promise<TourPack>;
      }),
      SightLineWasmKernel.loadFromUrl(`${base}sightline_wasm.wasm`),
    ])
      .then(([loadedPack, loadedKernel]) => {
        if (!alive) return;
        setPack(loadedPack);
        setKernel(loadedKernel);
        const firstTeam = loadedPack.teams[0]?.id ?? '';
        const firstArena = loadedPack.arenas[0]?.id ?? '';
        setTeamId(firstTeam);
        setArenaId(firstArena);
      })
      .catch((err: unknown) => {
        if (!alive) return;
        setError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      alive = false;
    };
  }, []);

  const activeArena = useMemo<ArenaBlueprint | null>(() => {
    if (!pack) return null;
    return pack.arenas.find((a) => a.id === arenaId) ?? pack.arenas[0] ?? null;
  }, [pack, arenaId]);

  const activeProfile = useMemo<TeamProfile | null>(() => {
    if (localProfile) return localProfile;
    if (!pack) return null;
    return (
      pack.profiles.find((p) => p.team_id === teamId && p.arena_id === arenaId) ??
      pack.profiles[0] ??
      null
    );
  }, [pack, teamId, arenaId, localProfile]);

  useEffect(() => {
    if (activeArena && activeProfile) {
      setPucks(defaultPucksForProfile(activeArena, activeProfile));
      setLastPlan(null);
    }
  }, [activeArena, activeProfile]);

  const handleSolveOptimal = () => {
    if (!kernel || !activeProfile) return;
    const plan = kernel.solveCounterClear(activeProfile.rays, 415, 950, activeProfile.dry_fb_rate);
    setLastPlan(plan);
    setPucks((prev) =>
      prev.map((p) => {
        if (p.kind === 0) {
          return { ...p, x: Math.round(plan.smokeX), y: Math.round(plan.smokeY), castT: Number(plan.smokeCastT.toFixed(1)), enabled: true };
        }
        if (p.kind === 2) {
          return { ...p, x: Math.round(plan.flashX), y: Math.round(plan.flashY), castT: Number(plan.flashCastT.toFixed(1)), enabled: true };
        }
        return p;
      }),
    );
  };

  const handleResetPucks = () => {
    if (!activeArena || !activeProfile) return;
    setPucks(defaultPucksForProfile(activeArena, activeProfile));
    setLastPlan(null);
  };

  const handleInspectLocalSeries = (parsed: ParsedGridSummary) => {
    if (!activeProfile) return;
    const avgOx = parsed.rays.reduce((a, r) => a + r.ox, 0) / Math.max(1, parsed.rays.length);
    const avgOy = parsed.rays.reduce((a, r) => a + r.oy, 0) / Math.max(1, parsed.rays.length);
    setLocalProfile({
      ...activeProfile,
      key: `local__${parsed.seriesId}`,
      team_id: 'local-grid',
      team_name: `${parsed.defenderTeamName} (Local GRID)`,
      arena_name: parsed.mapName,
      sniper_name: parsed.sniperName,
      sample_n: Math.max(1, parsed.validRounds),
      evidence_status: 'Local Client-Side Feed',
      anchor: { x: Math.round(avgOx), y: Math.round(avgOy) },
      rays: parsed.rays,
    });
    setActiveTab('lab');
  };

  if (error) {
    return (
      <div className="app-shell">
        <div className="panel">
          <h1 className="panel-title">SightLine Initialization Error</h1>
          <p className="panel-subtitle">{error}</p>
        </div>
      </div>
    );
  }

  if (!pack || !kernel || !activeArena || !activeProfile) {
    return (
      <div className="app-shell">
        <div className="panel">
          <p className="mono" style={{ margin: 0, color: '#8b9bb4' }}>
            Loading SightLine Rust/Wasm kernel and tactical arena pack...
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="app-shell">
      {/* Compact Header */}
      <header className="top-bar">
        <div className="brand-group">
          <svg width="34" height="34" viewBox="0 0 32 32" aria-hidden="true">
            <rect width="32" height="32" rx="7" fill="#0d111a" stroke="rgba(56,189,248,0.4)" strokeWidth="1.2" />
            <circle cx="16" cy="16" r="9.5" fill="none" stroke="#38bdf8" strokeWidth="1.8" />
            <line x1="16" y1="3" x2="16" y2="10" stroke="#38bdf8" strokeWidth="1.8" />
            <line x1="16" y1="22" x2="16" y2="29" stroke="#38bdf8" strokeWidth="1.8" />
            <line x1="3" y1="16" x2="10" y2="16" stroke="#f43f5e" strokeWidth="1.8" />
            <line x1="22" y1="16" x2="29" y2="16" stroke="#f43f5e" strokeWidth="1.8" />
            <circle cx="16" cy="16" r="2.2" fill="#f3f1eb" />
          </svg>
          <div>
            <h1 className="brand-title">SightLine</h1>
            <div className="brand-sub">VALORANT Operator Profiler &amp; 3D Utility Counter-Clear Engine</div>
          </div>
          <span className="pill pill-sky mono">Wasm {(kernel.byteLength / 1024).toFixed(0)} KB</span>
          <span className="pill">Zero AI · Pure Rust &amp; Math</span>
        </div>

        <div className="selector-row">
          {localProfile ? (
            <button type="button" className="btn btn-sm" onClick={() => setLocalProfile(null)}>
              Exit Local Feed ({localProfile.team_name})
            </button>
          ) : (
            <>
              <div className="select-wrap">
                <label className="select-label" htmlFor="team-select">
                  Opponent Roster
                </label>
                <select
                  id="team-select"
                  className="tactical-select"
                  value={teamId}
                  onChange={(e) => setTeamId(e.target.value)}
                >
                  {pack.teams.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name} ({t.sniper} · {t.agent})
                    </option>
                  ))}
                </select>
              </div>
              <div className="select-wrap">
                <label className="select-label" htmlFor="arena-select">
                  Tactical Arena
                </label>
                <select
                  id="arena-select"
                  className="tactical-select"
                  value={arenaId}
                  onChange={(e) => setArenaId(e.target.value)}
                >
                  {pack.arenas.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name} ({a.subtitle})
                    </option>
                  ))}
                </select>
              </div>
            </>
          )}
        </div>
      </header>

      {/* 4-Tab Navigation Rail */}
      <nav className="tab-rail" role="tablist" aria-label="SightLine coaching modules">
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'lab'}
          className={`tab-btn ${activeTab === 'lab' ? 'active' : ''}`}
          onClick={() => setActiveTab('lab')}
        >
          <Crosshair size={15} />
          Sightline &amp; Counter-Clear
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'forecast'}
          className={`tab-btn ${activeTab === 'forecast' ? 'active' : ''}`}
          onClick={() => setActiveTab('forecast')}
        >
          <Activity size={15} />
          Freeze-Time Op Forecaster
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'ballistics'}
          className={`tab-btn ${activeTab === 'ballistics' ? 'active' : ''}`}
          onClick={() => setActiveTab('ballistics')}
        >
          <Compass size={15} />
          3D Utility Ballistics
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'callsheet'}
          className={`tab-btn ${activeTab === 'callsheet' ? 'active' : ''}`}
          onClick={() => setActiveTab('callsheet')}
        >
          <FileText size={15} />
          IGL Call Sheet &amp; Local GRID
        </button>
      </nav>

      {/* Active Workspace */}
      <main>
        {activeTab === 'lab' && (
          <SightlineLabTab
            arena={activeArena}
            profile={activeProfile}
            kernel={kernel}
            pucks={pucks}
            setPucks={setPucks}
            lastPlan={lastPlan}
            onSolveOptimal={handleSolveOptimal}
            onResetPucks={handleResetPucks}
          />
        )}
        {activeTab === 'forecast' && (
          <OpForecasterTab
            profile={activeProfile}
            calibration={pack.calibration_summary}
            kernel={kernel}
          />
        )}
        {activeTab === 'ballistics' && (
          <BallisticsTab arena={activeArena} profile={activeProfile} kernel={kernel} />
        )}
        {activeTab === 'callsheet' && (
          <CallSheetTab
            arena={activeArena}
            profile={activeProfile}
            lastPlan={lastPlan}
            sampleGridJsonl={pack.sample_grid_jsonl}
            onInspectLocalSeries={handleInspectLocalSeries}
          />
        )}
      </main>

      <footer className="footer-bar">
        <span>{pack.license_notice}</span>
        <span className="mono">SightLine v1.0 · Deterministic Rust/Wasm + Python · Built in JetBrains PyCharm</span>
      </footer>
    </div>
  );
};

export default App;
