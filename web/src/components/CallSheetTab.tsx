import React, { useMemo, useRef, useState } from 'react';
import { Check, Copy, FileJson, ShieldCheck, Upload } from 'lucide-react';
import type { ArenaBlueprint, CounterClearPlan, ParsedGridSummary, TeamProfile } from '../types';
import { parseGridJsonlClient } from '../lib/gridBrowserParser';

interface Props {
  arena: ArenaBlueprint;
  profile: TeamProfile;
  lastPlan: CounterClearPlan | null;
  sampleGridJsonl: string;
  onInspectLocalSeries: (parsed: ParsedGridSummary) => void;
}

export const CallSheetTab: React.FC<Props> = ({
  arena,
  profile,
  lastPlan,
  sampleGridJsonl,
  onInspectLocalSeries,
}) => {
  const [copied, setCopied] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [parsed, setParsed] = useState<ParsedGridSummary | null>(null);
  const [fileName, setFileName] = useState<string>('');
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const callSheetMarkdown = useMemo(() => {
    const smokeCoords = lastPlan
      ? `(${Math.round(lastPlan.smokeX)}, ${Math.round(lastPlan.smokeY)}) cm at t=${lastPlan.smokeCastT.toFixed(1)}s`
      : `(${Math.round(arena.chokes[0]?.x ?? 0)}, ${Math.round(arena.chokes[0]?.y ?? 0)}) cm at t=2.0s`;
    const flashCoords = lastPlan
      ? `(${Math.round(lastPlan.flashX)}, ${Math.round(lastPlan.flashY)}) cm at t=${lastPlan.flashCastT.toFixed(1)}s`
      : `(${Math.round(profile.anchor.x)}, ${Math.round(profile.anchor.y - 360)}) cm at t=3.2s`;
    const entryWin = lastPlan
      ? `${lastPlan.windowStartS.toFixed(1)}s to ${lastPlan.windowEndS.toFixed(1)}s`
      : `3.4s to 12.0s`;

    return [
      `# Freeze-Time Anti-Sniper Call Sheet | ${profile.team_name} on ${arena.name}`,
      `Evidence: ${profile.evidence_status} | Sample n=${profile.sample_n} rounds | Zero-AI Deterministic Wasm`,
      ``,
      `1. BUY ALERT (${profile.sniper_name}, ${profile.sniper_agent})`,
      `   - Defender Op rate: ${(profile.def_op_rate * 100).toFixed(1)}% (95% CI ${(profile.def_op_ci95[0] * 100).toFixed(0)}-${(profile.def_op_ci95[1] * 100).toFixed(0)}%)`,
      `   - Hero-Drop watch: ${(profile.hero_drop_rate * 100).toFixed(1)}% of buys come from teammate surplus when sniper < 4,700 cr.`,
      ``,
      `2. DO NOT DRY-PEEK ${profile.primary_choke.toUpperCase()}`,
      `   - Dry First-Blood risk: ${(profile.dry_fb_rate * 100).toFixed(1)}% (95% CI ${(profile.dry_fb_ci95[0] * 100).toFixed(0)}-${(profile.dry_fb_ci95[1] * 100).toFixed(0)}%, n=${profile.dry_fb_n})`,
      `   - Counter-cleared risk: ${(profile.occ_fb_rate * 100).toFixed(1)}% (95% CI ${(profile.occ_fb_ci95[0] * 100).toFixed(0)}-${(profile.occ_fb_ci95[1] * 100).toFixed(0)}%, n=${profile.occ_fb_n})`,
      ``,
      `3. OPTIMAL COUNTER-CLEAR SEQUENCE (Wasm Solver, 450 cr)`,
      `   - Smoke Dome: ${smokeCoords}`,
      `   - Pop-Flash:  ${flashCoords}`,
      `   - Safe Entry Window: ${entryWin}`,
      ``,
      `4. POST-SHOT ESCAPE PUNISH`,
      `   - Typical escape: ${profile.escape_ability} in ${profile.median_escape_sec.toFixed(2)}s (re-peek rate ${(profile.repeek_rate * 100).toFixed(0)}%).`,
      `   - Follow smoke bloom with immediate trade swing before escape cooldown resets.`,
    ].join('\n');
  }, [arena, profile, lastPlan]);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(callSheetMarkdown);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  };

  const ingestText = (text: string, label: string) => {
    const res = parseGridJsonlClient(text);
    setParsed(res);
    setFileName(label);
  };

  const handleFiles = (files: FileList | null) => {
    const file = files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        ingestText(reader.result, file.name);
      }
    };
    reader.readAsText(file);
  };

  return (
    <div className="workspace-even">
      {/* Left: 20-Second Freeze-Time IGL Call Sheet */}
      <section className="panel">
        <div className="panel-header">
          <div>
            <h2 className="panel-title">20-Second Freeze-Time IGL Call Sheet</h2>
            <p className="panel-subtitle">Copyable plain-English match briefing with 95% Wilson CIs</p>
          </div>
          <button type="button" className="btn btn-primary btn-sm" onClick={handleCopy}>
            {copied ? <Check size={14} /> : <Copy size={14} />}
            {copied ? 'Copied Call Sheet' : 'Copy Markdown'}
          </button>
        </div>

        <pre className="callsheet-pre">{callSheetMarkdown}</pre>
      </section>

      {/* Right: Zero-Upload Client-Side Local GRID .jsonl Analyzer */}
      <section className="panel">
        <div className="panel-header">
          <div>
            <h2 className="panel-title">Zero-Upload Local GRID Feed Analyzer</h2>
            <p className="panel-subtitle">100% browser RAM parsing (strict Cloud9 x GRID license protection)</p>
          </div>
          <span className="pill pill-emerald">
            <ShieldCheck size={12} />
            Zero Network Upload
          </span>
        </div>

        <div
          className={`dropzone ${dragOver ? 'drag-over' : ''}`}
          onDragOver={(e) => {
            e.preventDefault();
            setDragOver(true);
          }}
          onDragLeave={() => setDragOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragOver(false);
            handleFiles(e.dataTransfer.files);
          }}
          onClick={() => fileInputRef.current?.click()}
          role="button"
          tabIndex={0}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') fileInputRef.current?.click();
          }}
        >
          <Upload size={24} color="#38bdf8" style={{ marginBottom: 8 }} />
          <div style={{ fontWeight: 600, fontSize: 14 }}>
            Drop any local GRID VALORANT .jsonl file here
          </div>
          <p style={{ margin: '4px 0 0', fontSize: 12, color: '#8b9bb4' }}>
            Decompress locally with <code>zstd -d</code> if needed. Parses rollbacks, undone buys, Hero-Drops, and Op sightlines offline.
          </p>
          <input
            ref={fileInputRef}
            type="file"
            accept=".jsonl,.json,.txt"
            style={{ display: 'none' }}
            onChange={(e) => handleFiles(e.target.files)}
          />
        </div>

        <div style={{ display: 'flex', gap: 10, marginTop: 12, flexWrap: 'wrap' }}>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => ingestText(sampleGridJsonl, 'synthetic_grid_series_990001.jsonl')}
          >
            <FileJson size={14} />
            Load Sample GRID JSONL Stream
          </button>
          {parsed && parsed.rays.length > 0 && (
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={() => onInspectLocalSeries(parsed)}
            >
              Inspect Parsed Sightlines in Lab
            </button>
          )}
        </div>

        {parsed && (
          <div style={{ marginTop: 14 }}>
            <div className="control-row" style={{ marginBottom: 8 }}>
              <span style={{ fontWeight: 600 }}>Parsed: {fileName}</span>
              <span className="pill pill-sky mono">
                Series {parsed.seriesId} | {parsed.mapName}
              </span>
            </div>
            <div className="metric-grid-3">
              <div className="metric-card">
                <div className="metric-label">Valid Rounds</div>
                <div className="metric-val mono">{parsed.validRounds}</div>
                <div className="metric-note">{parsed.rolledBackGames} rollbacks dropped</div>
              </div>
              <div className="metric-card">
                <div className="metric-label">Hero-Drops</div>
                <div className="metric-val mono" style={{ color: '#f59e0b' }}>
                  {parsed.heroDropsDetected}
                </div>
                <div className="metric-note">{parsed.undonePurchases} undo buys cleared</div>
              </div>
              <div className="metric-card">
                <div className="metric-label">Op Sightlines</div>
                <div className="metric-val mono" style={{ color: '#f43f5e' }}>
                  {parsed.operatorKills}
                </div>
                <div className="metric-note">{parsed.postShotEscapes} post-shot dashes</div>
              </div>
            </div>
          </div>
        )}
      </section>
    </div>
  );
};
