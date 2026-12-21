import React, { useMemo, useState } from 'react';
import { AlertTriangle, CheckCircle2, ShieldAlert } from 'lucide-react';
import type { CalibrationSummary, TeamProfile } from '../types';
import type { SightLineWasmKernel } from '../lib/wasmKernel';

interface Props {
  profile: TeamProfile;
  calibration: CalibrationSummary;
  kernel: SightLineWasmKernel;
}

const TIER_LABELS = ['Low Risk', 'Elevated Watch', 'High Op Threat', 'Critical Op Alert'];

export const OpForecasterTab: React.FC<Props> = ({ profile, calibration, kernel }) => {
  const [roundNo, setRoundNo] = useState<number>(6);
  const [isDefender, setIsDefender] = useState<boolean>(true);
  const [sniperCredits, setSniperCredits] = useState<number>(2400);
  const [maxTeammateCredits, setMaxTeammateCredits] = useState<number>(6300);
  const [teamTotalCredits, setTeamTotalCredits] = useState<number>(21800);
  const [retainedOp, setRetainedOp] = useState<boolean>(false);
  const [ultReady, setUltReady] = useState<boolean>(true);

  const forecast = useMemo(
    () =>
      kernel.forecastOp({
        sniperCredits,
        maxTeammateCredits,
        teamTotalCredits,
        roundNumber: roundNo,
        isDefender,
        sniperRetainedOp: retainedOp,
        ultReady,
        teamOpRatePrior: isDefender ? profile.def_op_rate : profile.atk_op_rate,
        teamSampleN: profile.sample_n,
        leagueMapSidePrior: profile.league_prior,
      }),
    [
      kernel,
      sniperCredits,
      maxTeammateCredits,
      teamTotalCredits,
      roundNo,
      isDefender,
      retainedOp,
      ultReady,
      profile.def_op_rate,
      profile.atk_op_rate,
      profile.sample_n,
      profile.league_prior,
    ],
  );

  const applyPreset = (name: 'hero' | 'outlaw' | 'full' | 'pistol') => {
    if (name === 'hero') {
      setRoundNo(6);
      setIsDefender(true);
      setSniperCredits(2350);
      setMaxTeammateCredits(6450);
      setTeamTotalCredits(22400);
      setRetainedOp(false);
      setUltReady(true);
    } else if (name === 'outlaw') {
      setRoundNo(3);
      setIsDefender(true);
      setSniperCredits(3200);
      setMaxTeammateCredits(3400);
      setTeamTotalCredits(15200);
      setRetainedOp(false);
      setUltReady(false);
    } else if (name === 'full') {
      setRoundNo(9);
      setIsDefender(true);
      setSniperCredits(6800);
      setMaxTeammateCredits(6200);
      setTeamTotalCredits(29500);
      setRetainedOp(false);
      setUltReady(true);
    } else {
      setRoundNo(1);
      setIsDefender(true);
      setSniperCredits(800);
      setMaxTeammateCredits(800);
      setTeamTotalCredits(4000);
      setRetainedOp(false);
      setUltReady(false);
    }
  };

  const naiveSeesZero = !retainedOp && sniperCredits < 4700;
  const heroDropActive = naiveSeesZero && forecast.pHeroDrop >= 0.15;

  // Calibration chart dimensions
  const chartW = 480;
  const chartH = 260;
  const padL = 44;
  const padR = 18;
  const padT = 18;
  const padB = 34;
  const plotW = chartW - padL - padR;
  const plotH = chartH - padT - padB;
  const mapX = (v: number) => padL + v * plotW;
  const mapY = (v: number) => padT + (1 - v) * plotH;

  const polylinePts = calibration.bins
    .map((b) => `${mapX(b.predicted).toFixed(1)},${mapY(b.observed).toFixed(1)}`)
    .join(' ');

  const rawPrior = isDefender ? profile.def_op_rate : profile.atk_op_rate;

  return (
    <div className="workspace-even">
      {/* Left: Live Freeze-Time Economy Forecaster */}
      <section className="panel">
        <div className="panel-header">
          <div>
            <h2 className="panel-title">Freeze-Time Operator &amp; Hero-Drop Forecaster</h2>
            <p className="panel-subtitle">
              Pre-barrier Wasm inference for {profile.team_name} ({profile.sniper_name}) on {profile.arena_name}
            </p>
          </div>
          <span
            className={`pill ${
              forecast.alertTier >= 2 ? 'pill-crimson' : forecast.alertTier === 1 ? 'pill-amber' : 'pill-emerald'
            }`}
          >
            {retainedOp ? 'Confirmed Carryover' : (TIER_LABELS[forecast.alertTier] ?? 'Watch')}
          </span>
        </div>

        {/* Scenario Presets */}
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 14 }}>
          <button type="button" className="btn btn-sm" onClick={() => applyPreset('hero')}>
            Round 6 Hero-Drop
          </button>
          <button type="button" className="btn btn-sm" onClick={() => applyPreset('outlaw')}>
            Round 3 Outlaw Bonus
          </button>
          <button type="button" className="btn btn-sm" onClick={() => applyPreset('full')}>
            Full-Buy Anchor
          </button>
          <button type="button" className="btn btn-sm" onClick={() => applyPreset('pistol')}>
            Pistol Zero-Floor
          </button>
        </div>

        {/* 3 Focal Output Cards */}
        <div className="metric-grid-3" style={{ marginBottom: 14 }}>
          <div className="metric-card">
            <div className="metric-label">Operator Prob</div>
            <div
              className="metric-val mono"
              style={{ color: forecast.pOperator >= 0.45 ? '#f43f5e' : forecast.pOperator >= 0.2 ? '#f59e0b' : '#10b981' }}
            >
              {(forecast.pOperator * 100).toFixed(1)}%
            </div>
            <div className="metric-note mono">
              95% CI {(forecast.ciLow * 100).toFixed(0)}-{(forecast.ciHigh * 100).toFixed(0)}%
            </div>
          </div>
          <div className="metric-card">
            <div className="metric-label">Hero-Drop Risk</div>
            <div className="metric-val mono" style={{ color: forecast.pHeroDrop >= 0.15 ? '#f59e0b' : '#8b9bb4' }}>
              {(forecast.pHeroDrop * 100).toFixed(1)}%
            </div>
            <div className="metric-note">Teammate credit surplus</div>
          </div>
          <div className="metric-card">
            <div className="metric-label">Outlaw Risk</div>
            <div className="metric-val mono" style={{ color: forecast.pOutlaw >= 0.25 ? '#38bdf8' : '#8b9bb4' }}>
              {(forecast.pOutlaw * 100).toFixed(1)}%
            </div>
            <div className="metric-note">2,400 cr half-armor punish</div>
          </div>
        </div>

        {/* Contextual Diagnostic Alert */}
        {heroDropActive ? (
          <div className="alert-banner amber" style={{ marginBottom: 14 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 600, color: '#fcd34d' }}>
              <AlertTriangle size={16} />
              Teammate Hero-Drop Detected (Naive 4,700 Threshold Misses This)
            </div>
            <p style={{ margin: '6px 0 0', fontSize: 12, color: '#cbd5e1' }}>
              {profile.sniper_name} holds only {sniperCredits.toLocaleString()} credits, so a naive 4,700 credit check
              predicts 0%. Because a teammate holds {maxTeammateCredits.toLocaleString()} credits with{' '}
              {teamTotalCredits.toLocaleString()} team bank, SightLine forecasts a{' '}
              <span className="mono">{(forecast.pHeroDrop * 100).toFixed(1)}%</span> drop chance.
            </p>
          </div>
        ) : forecast.alertTier >= 2 ? (
          <div className="alert-banner crimson" style={{ marginBottom: 14 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 600, color: '#fda4af' }}>
              <ShieldAlert size={16} />
              High Sniper Threat: Commit Smoke + Pop-Flash to {profile.primary_choke}
            </div>
            <p style={{ margin: '6px 0 0', fontSize: 12, color: '#cbd5e1' }}>
              Do not dry-peek {profile.primary_choke}. Pre-call counter-clear sequence before barrier drops.
            </p>
          </div>
        ) : (
          <div className="alert-banner emerald" style={{ marginBottom: 14 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 600, color: '#6ee7b7' }}>
              <CheckCircle2 size={16} />
              Low Operator Probability: Conserve Anti-Sniper Utility
            </div>
            <p style={{ margin: '6px 0 0', fontSize: 12, color: '#cbd5e1' }}>
              Economy and prior rate do not support a full Operator buy on Round {roundNo}. Watch light-shield Outlaw if
              round is bonus.
            </p>
          </div>
        )}

        {/* Sliders */}
        <div className="control-group">
          <div className="control-row">
            <span>Round Number</span>
            <span className="mono">Round {roundNo} ({isDefender ? 'Defender' : 'Attacker'})</span>
          </div>
          <input
            type="range"
            min={1}
            max={24}
            step={1}
            value={roundNo}
            onChange={(e) => setRoundNo(Number(e.target.value))}
            aria-label="Round number"
          />
        </div>

        <div className="control-group">
          <div className="control-row">
            <span>Primary Sniper Pre-Buy Credits</span>
            <span className="mono">{sniperCredits.toLocaleString()} cr</span>
          </div>
          <input
            type="range"
            min={0}
            max={9000}
            step={50}
            value={sniperCredits}
            onChange={(e) => setSniperCredits(Number(e.target.value))}
            aria-label="Sniper credits"
          />
        </div>

        <div className="control-group">
          <div className="control-row">
            <span>Highest Teammate Pre-Buy Credits</span>
            <span className="mono">{maxTeammateCredits.toLocaleString()} cr</span>
          </div>
          <input
            type="range"
            min={0}
            max={9000}
            step={50}
            value={maxTeammateCredits}
            onChange={(e) => setMaxTeammateCredits(Number(e.target.value))}
            aria-label="Highest teammate credits"
          />
        </div>

        <div className="control-group">
          <div className="control-row">
            <span>Team Combined Bank</span>
            <span className="mono">{teamTotalCredits.toLocaleString()} cr</span>
          </div>
          <input
            type="range"
            min={4000}
            max={45000}
            step={500}
            value={teamTotalCredits}
            onChange={(e) => setTeamTotalCredits(Number(e.target.value))}
            aria-label="Team total credits"
          />
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 16, marginTop: 8 }}>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, cursor: 'pointer', fontSize: 13 }}>
            <input type="checkbox" checked={isDefender} onChange={(e) => setIsDefender(e.target.checked)} />
            Defender Side
          </label>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, cursor: 'pointer', fontSize: 13 }}>
            <input type="checkbox" checked={retainedOp} onChange={(e) => setRetainedOp(e.target.checked)} />
            Retained Operator
          </label>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, cursor: 'pointer', fontSize: 13 }}>
            <input type="checkbox" checked={ultReady} onChange={(e) => setUltReady(e.target.checked)} />
            Mobility Ult Ready
          </label>
        </div>
      </section>

      {/* Right: Empirical-Bayes Shrinkage & Held-Out Calibration Proof */}
      <section className="panel">
        <div className="panel-header">
          <div>
            <h2 className="panel-title">Held-Out Forward-in-Time Calibration</h2>
            <p className="panel-subtitle">{calibration.source_label}</p>
          </div>
          <span className="pill pill-sky mono">Zero Round Leakage</span>
        </div>

        <div className="metric-grid-3" style={{ marginBottom: 14 }}>
          <div className="metric-card">
            <div className="metric-label">Brier Score</div>
            <div className="metric-val mono" style={{ color: '#10b981' }}>
              {calibration.brier_sightline.toFixed(3)}
            </div>
            <div className="metric-note mono">vs Naive {calibration.brier_naive_4700.toFixed(3)}</div>
          </div>
          <div className="metric-card">
            <div className="metric-label">ROC-AUC</div>
            <div className="metric-val mono" style={{ color: '#38bdf8' }}>
              {calibration.auc_sightline.toFixed(3)}
            </div>
            <div className="metric-note mono">vs Naive {calibration.auc_naive_4700.toFixed(3)}</div>
          </div>
          <div className="metric-card">
            <div className="metric-label">Calibration ECE</div>
            <div className="metric-val mono">{calibration.ece.toFixed(3)}</div>
            <div className="metric-note">8-bin reliability error</div>
          </div>
        </div>

        {/* Reliability Curve SVG */}
        <div
          style={{
            background: '#06080d',
            border: '1px solid var(--border-subtle)',
            borderRadius: 10,
            padding: 10,
          }}
        >
          <svg viewBox={`0 0 ${chartW} ${chartH}`} width="100%" role="img" aria-label="Calibration reliability plot">
            {/* Gridlines */}
            {[0, 0.25, 0.5, 0.75, 1].map((v) => (
              <g key={v}>
                <line
                  x1={padL}
                  y1={mapY(v)}
                  x2={chartW - padR}
                  y2={mapY(v)}
                  stroke="rgba(148,163,184,0.12)"
                  strokeWidth={1}
                />
                <line
                  x1={mapX(v)}
                  y1={padT}
                  x2={mapX(v)}
                  y2={chartH - padB}
                  stroke="rgba(148,163,184,0.12)"
                  strokeWidth={1}
                />
                <text
                  x={padL - 8}
                  y={mapY(v) + 4}
                  textAnchor="end"
                  fill="#8b9bb4"
                  fontSize={10}
                  fontFamily="JetBrains Mono, monospace"
                >
                  {(v * 100).toFixed(0)}%
                </text>
                <text
                  x={mapX(v)}
                  y={chartH - padB + 15}
                  textAnchor="middle"
                  fill="#8b9bb4"
                  fontSize={10}
                  fontFamily="JetBrains Mono, monospace"
                >
                  {(v * 100).toFixed(0)}%
                </text>
              </g>
            ))}

            {/* Perfect Calibration Diagonal */}
            <line
              x1={mapX(0)}
              y1={mapY(0)}
              x2={mapX(1)}
              y2={mapY(1)}
              stroke="rgba(203,213,225,0.4)"
              strokeDasharray="5 5"
              strokeWidth={1.5}
            />

            {/* SightLine Observed Curve */}
            <polyline fill="none" stroke="#38bdf8" strokeWidth={2.4} points={polylinePts} />
            {calibration.bins.map((b) => (
              <g key={`${b.bin_low}-${b.bin_high}`}>
                <circle
                  cx={mapX(b.predicted)}
                  cy={mapY(b.observed)}
                  r={Math.max(4, Math.min(8, Math.sqrt(b.count) * 0.42))}
                  fill="#38bdf8"
                  stroke="#06080d"
                  strokeWidth={1.5}
                >
                  <title>{`Predicted ${(b.predicted * 100).toFixed(1)}%, Observed ${(b.observed * 100).toFixed(1)}% (n=${b.count})`}</title>
                </circle>
              </g>
            ))}

            <text x={chartW / 2} y={chartH - 4} textAnchor="middle" fill="#cbd5e1" fontSize={11}>
              Predicted Operator Probability
            </text>
            <text
              x={12}
              y={chartH / 2}
              textAnchor="middle"
              fill="#cbd5e1"
              fontSize={11}
              transform={`rotate(-90 12 ${chartH / 2})`}
            >
              Observed Rate
            </text>
          </svg>
        </div>

        {/* Empirical-Bayes Shrinkage Explanation */}
        <div className="puck-card" style={{ marginTop: 14, marginBottom: 0 }}>
          <div className="control-row" style={{ marginBottom: 6 }}>
            <span style={{ fontWeight: 600 }}>Empirical-Bayes Prior Shrinkage (k = 12)</span>
            <span className="mono" style={{ color: '#38bdf8' }}>
              n = {profile.sample_n} rounds
            </span>
          </div>
          <div className="metric-grid-3" style={{ gap: 8 }}>
            <div>
              <div className="metric-label">Team Raw Rate</div>
              <div className="mono" style={{ fontSize: 15, fontWeight: 600 }}>
                {(rawPrior * 100).toFixed(1)}%
              </div>
            </div>
            <div>
              <div className="metric-label">League Prior</div>
              <div className="mono" style={{ fontSize: 15, fontWeight: 600, color: '#8b9bb4' }}>
                {(profile.league_prior * 100).toFixed(1)}%
              </div>
            </div>
            <div>
              <div className="metric-label">Shrunk Estimate</div>
              <div className="mono" style={{ fontSize: 15, fontWeight: 600, color: '#6ee7b7' }}>
                {(forecast.shrunkPrior * 100).toFixed(1)}%
              </div>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
};
