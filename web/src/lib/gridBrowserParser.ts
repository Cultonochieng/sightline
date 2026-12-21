import type { ParsedGridSummary, SightlineRay } from '../types';

interface RawPlayer {
  id?: string;
  name?: string;
  money?: number;
  position?: { x: number; y: number };
  inventory?: { items?: Array<{ id?: string; name?: string }> } | Array<{ id?: string; name?: string }>;
}

interface RawTeam {
  id?: string;
  name?: string;
  side?: string;
  players?: RawPlayer[];
}

interface RawGame {
  id?: string;
  map?: {
    name?: string;
    bounds?: { min?: { x: number; y: number }; max?: { x: number; y: number } };
  };
  teams?: RawTeam[];
}

function getInventoryIds(player: RawPlayer): Set<string> {
  const out = new Set<string>();
  const inv = player.inventory;
  const items = Array.isArray(inv) ? inv : inv?.items ?? [];
  for (const item of items) {
    const id = String(item?.id ?? item?.name ?? '').trim().toLowerCase();
    if (id) out.add(id);
  }
  return out;
}

function extractKillWeapon(ev: Record<string, unknown>): string {
  const actor = (ev.actor ?? {}) as Record<string, unknown>;
  const delta = (actor.stateDelta ?? {}) as Record<string, unknown>;
  for (const scope of ['round', 'game', 'series']) {
    const sub = (delta[scope] ?? {}) as Record<string, unknown>;
    const wk = sub.weaponKills as Record<string, number> | undefined;
    if (wk && typeof wk === 'object') {
      for (const [k, v] of Object.entries(wk)) {
        if (v) return k.toLowerCase();
      }
    }
  }
  return 'unknown';
}

function extractXY(node: Record<string, unknown>): { x: number; y: number } | null {
  const st = (node.state ?? {}) as Record<string, unknown>;
  const game = (st.game ?? {}) as Record<string, unknown>;
  const pos = (game.position ?? st.position) as { x?: number; y?: number } | undefined;
  if (pos && typeof pos.x === 'number' && typeof pos.y === 'number') {
    return { x: pos.x, y: pos.y };
  }
  return null;
}

const DASH_ABILITIES = new Set([
  'tail-wind',
  'tailwind',
  'rendezvous',
  'gatecrash',
  'dismiss',
  'updraft',
]);

/**
 * Pure client-side GRID JSONL parser with zero network uploads.
 * Handles series-!started-game rollbacks, player-!purchased-item undos,
 * Teammate Hero-Drop transfers, Operator sightlines, and post-shot dash escapes.
 */
export function parseGridJsonlClient(rawText: string): ParsedGridSummary {
  const lines = rawText.split(/\r?\n/).filter((l) => l.trim().length > 0);
  const rolledBack = new Set<string>();
  const playerNames = new Map<string, string>();
  const teamNames = new Map<string, string>();

  let seriesId = 'local';
  let mapName = 'unknown';
  let defenderTeamName = 'Defender';
  let sniperName = 'Primary Sniper';
  let bounds = { minX: -3200, minY: -2800, maxX: 3200, maxY: 2800 };

  let currentGameId = '';
  let inFreeze = false;
  let roundT0 = 0;
  let undonePurchases = 0;

  let preMoney = new Map<string, number>();
  let preHasOp = new Set<string>();
  let droppedOpActors = new Set<string>();
  let pickedOpReceivers = new Set<string>();
  let lastOpKillTime = new Map<string, number>();

  interface PendingRound {
    gameId: string;
    heroDrops: number;
    opKills: number;
    escapes: number;
    rays: SightlineRay[];
  }
  const rounds: PendingRound[] = [];
  let activeRound: PendingRound | null = null;
  let nextRayId = 1;

  for (const line of lines) {
    let env: Record<string, unknown>;
    try {
      env = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }
    if (env.seriesId) seriesId = String(env.seriesId);
    const whenMs = env.occurredAt ? Date.parse(String(env.occurredAt)) : 0;
    const events = (env.events as Array<Record<string, unknown>>) ?? [];

    for (const ev of events) {
      const typ = String(ev.type ?? '');
      const actor = (ev.actor ?? {}) as Record<string, unknown>;
      const target = (ev.target ?? {}) as Record<string, unknown>;
      const seriesState = (ev.seriesState ?? {}) as { games?: RawGame[] };
      const games = seriesState.games ?? [];
      const g = games.find((item) => item.id === currentGameId) ?? games[games.length - 1];

      if (typ === 'grid-started-feed') {
        activeRound = null;
        inFreeze = false;
        currentGameId = '';
        continue;
      }

      if (typ === 'series-!started-game') {
        const gid = String(target.id ?? '');
        if (gid) rolledBack.add(gid);
        if (activeRound && activeRound.gameId === gid) activeRound = null;
        continue;
      }

      if (typ === 'series-started-game' && g) {
        currentGameId = String(g.id ?? target.id ?? '');
        if (g.map?.name) mapName = g.map.name.toLowerCase();
        if (g.map?.bounds?.min && g.map?.bounds?.max) {
          bounds = {
            minX: g.map.bounds.min.x,
            minY: g.map.bounds.min.y,
            maxX: g.map.bounds.max.x,
            maxY: g.map.bounds.max.y,
          };
        }
      }

      if (g?.teams) {
        for (const tm of g.teams) {
          if (tm.id && tm.name) teamNames.set(tm.id, tm.name);
          if (tm.side?.toLowerCase() === 'defender' && tm.name) {
            defenderTeamName = tm.name;
          }
          for (const pl of tm.players ?? []) {
            if (pl.id && pl.name) playerNames.set(pl.id, pl.name);
          }
        }
      }

      if (typ === 'round-started-freezetime' && g) {
        inFreeze = true;
        preMoney = new Map();
        preHasOp = new Set();
        droppedOpActors = new Set();
        pickedOpReceivers = new Set();
        for (const tm of g.teams ?? []) {
          for (const pl of tm.players ?? []) {
            if (!pl.id) continue;
            preMoney.set(pl.id, Number(pl.money ?? 0));
            if (getInventoryIds(pl).has('operator')) preHasOp.add(pl.id);
          }
        }
        continue;
      }

      if (inFreeze && typ === 'player-dropped-item') {
        const itemId = String(target.id ?? '').toLowerCase();
        if (itemId === 'operator' || itemId === 'outlaw') {
          droppedOpActors.add(String(actor.id ?? ''));
        }
        continue;
      }

      if (inFreeze && typ === 'player-!purchased-item') {
        undonePurchases += 1;
        droppedOpActors.delete(String(actor.id ?? ''));
        continue;
      }

      if (inFreeze && typ === 'player-pickedUp-item') {
        const itemId = String(target.id ?? '').toLowerCase();
        const recv = String(actor.id ?? '');
        if ((itemId === 'operator' || itemId === 'outlaw') && droppedOpActors.size > 0 && !droppedOpActors.has(recv)) {
          pickedOpReceivers.add(recv);
        }
        continue;
      }

      if (typ === 'round-ended-freezetime' && g) {
        inFreeze = false;
        roundT0 = whenMs;
        lastOpKillTime = new Map();
        let heroDrops = 0;
        for (const tm of g.teams ?? []) {
          for (const pl of tm.players ?? []) {
            if (!pl.id) continue;
            const hasOp = getInventoryIds(pl).has('operator');
            const retained = preHasOp.has(pl.id);
            const bank = preMoney.get(pl.id) ?? 0;
            if (hasOp) {
              sniperName = playerNames.get(pl.id) ?? pl.name ?? sniperName;
            }
            if (hasOp && !retained && (pickedOpReceivers.has(pl.id) || (bank > 0 && bank < 4700))) {
              heroDrops += 1;
            }
          }
        }
        activeRound = {
          gameId: currentGameId || 'game-1',
          heroDrops,
          opKills: 0,
          escapes: 0,
          rays: [],
        };
        continue;
      }

      if (!activeRound) continue;
      const tSec = Math.max(0, (whenMs - roundT0) / 1000);

      if (typ === 'player-killed-player') {
        const weapon = extractKillWeapon(ev);
        const kxy = extractXY(actor);
        const vxy = extractXY(target);
        if (weapon === 'operator' && kxy && vxy) {
          activeRound.opKills += 1;
          const kid = String(actor.id ?? '');
          if (playerNames.has(kid)) sniperName = playerNames.get(kid) ?? sniperName;
          lastOpKillTime.set(kid, tSec);
          activeRound.rays.push({
            id: nextRayId++,
            ox: kxy.x,
            oy: kxy.y,
            tx: vxy.x,
            ty: vxy.y,
            weight: 1.5,
            t_sec: Number(tSec.toFixed(1)),
          });
        }
        continue;
      }

      if (typ === 'player-used-ability') {
        const pid = String(actor.id ?? '');
        const ab = String(target.id ?? '').toLowerCase();
        const killT = lastOpKillTime.get(pid);
        if (killT !== undefined && DASH_ABILITIES.has(ab) && tSec - killT >= 0 && tSec - killT <= 2.8) {
          activeRound.escapes += 1;
        }
        continue;
      }

      if (typ === 'game-ended-round') {
        rounds.push(activeRound);
        activeRound = null;
      }
    }
  }

  const valid = rounds.filter((r) => !rolledBack.has(r.gameId));
  return {
    seriesId,
    mapName,
    validRounds: valid.length,
    rolledBackGames: rolledBack.size,
    undonePurchases,
    heroDropsDetected: valid.reduce((a, r) => a + r.heroDrops, 0),
    operatorKills: valid.reduce((a, r) => a + r.opKills, 0),
    postShotEscapes: valid.reduce((a, r) => a + r.escapes, 0),
    sniperName,
    defenderTeamName,
    bounds,
    rays: valid.flatMap((r) => r.rays),
  };
}
