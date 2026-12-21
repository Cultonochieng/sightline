export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface ArenaSite {
  label: string;
  cx: number;
  cy: number;
  radius: number;
}

export interface ArenaCallout {
  name: string;
  x: number;
  y: number;
}

export interface ArenaChoke {
  x: number;
  y: number;
  weight: number;
  label: string;
}

export interface ArenaBlueprint {
  id: string;
  name: string;
  subtitle: string;
  bounds: { minX: number; minY: number; maxX: number; maxY: number };
  walkable_hull: [number, number][];
  walls: [number, number, number, number][];
  sites: ArenaSite[];
  callouts: ArenaCallout[];
  floor_samples: Vec3[];
  chokes: ArenaChoke[];
}

export interface SightlineRay {
  id: number;
  ox: number;
  oy: number;
  tx: number;
  ty: number;
  weight: number;
  t_sec: number;
}

export interface BallisticSample {
  id: string;
  label: string;
  ability: string;
  mechanic: 0 | 1 | 2 | 3;
  quality: string;
  hz: number;
  pos: Vec3;
  view: Vec3;
  vel: Vec3;
  launch_speed: number;
  max_range: number;
  radius_cm: number;
}

export interface TeamSummary {
  id: string;
  name: string;
  league: string;
  sniper: string;
  agent: string;
}

export interface TeamProfile {
  key: string;
  team_id: string;
  team_name: string;
  league: string;
  arena_id: string;
  arena_name: string;
  sniper_name: string;
  sniper_agent: string;
  primary_choke: string;
  def_op_rate: number;
  def_op_ci95: [number, number];
  atk_op_rate: number;
  hero_drop_rate: number;
  league_prior: number;
  sample_n: number;
  evidence_status: string;
  dry_fb_rate: number;
  dry_fb_n: number;
  dry_fb_ci95: [number, number];
  occ_fb_rate: number;
  occ_fb_n: number;
  occ_fb_ci95: [number, number];
  escape_ability: string;
  median_escape_sec: number;
  repeek_rate: number;
  anchor: { x: number; y: number };
  escape_vector: { dx: number; dy: number };
  rays: SightlineRay[];
  ballistic_samples: BallisticSample[];
}

export interface CalibrationBin {
  bin_low: number;
  bin_high: number;
  predicted: number;
  observed: number;
  count: number;
}

export interface CalibrationSummary {
  source_label: string;
  brier_sightline: number;
  brier_naive_4700: number;
  auc_sightline: number;
  auc_naive_4700: number;
  ece: number;
  bins: CalibrationBin[];
}

export interface TourPack {
  mode: string;
  license_notice: string;
  seed: number;
  arenas: ArenaBlueprint[];
  teams: TeamSummary[];
  profiles: TeamProfile[];
  calibration_summary: CalibrationSummary;
  sample_grid_jsonl: string;
}

export type UtilityKind = 0 | 1 | 2; // 0 = SmokeDome, 1 = ReconPulse, 2 = PopFlash

export interface UtilityPuckState {
  id: string;
  label: string;
  kind: UtilityKind;
  x: number;
  y: number;
  radiusCm: number;
  castT: number;
  bloomDelay: number;
  duration: number;
  enabled: boolean;
}

export interface OcclusionResult {
  dryHazard: number;
  minHazard: number;
  hazardReduction: number;
  windowStartS: number;
  windowEndS: number;
  windowDurationS: number;
  raysSeveredFraction: number;
  timeline: number[];
  rayCuts: number[];
}

export interface CounterClearPlan {
  smokeX: number;
  smokeY: number;
  smokeCastT: number;
  flashX: number;
  flashY: number;
  flashCastT: number;
  creditCost: number;
  dryHazard: number;
  minHazard: number;
  windowStartS: number;
  windowEndS: number;
  raysSeveredFraction: number;
  solveMs: number;
}

export interface BallisticOutput {
  landX: number;
  landY: number;
  landZ: number;
  flightTimeS: number;
  horizontalDistCm: number;
  effectiveRadiusCm: number;
}

export interface OpForecastOutput {
  pOperator: number;
  pOutlaw: number;
  pHeroDrop: number;
  shrunkPrior: number;
  ciLow: number;
  ciHigh: number;
  alertTier: number;
}

export interface ParsedGridSummary {
  seriesId: string;
  mapName: string;
  validRounds: number;
  rolledBackGames: number;
  undonePurchases: number;
  heroDropsDetected: number;
  operatorKills: number;
  postShotEscapes: number;
  sniperName: string;
  defenderTeamName: string;
  bounds: { minX: number; minY: number; maxX: number; maxY: number };
  rays: SightlineRay[];
}
