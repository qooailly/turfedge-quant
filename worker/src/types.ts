export interface D1PreparedStatement {
  bind(...values: unknown[]): D1PreparedStatement;
  all<T = Record<string, unknown>>(): Promise<{ results: T[]; success: boolean }>;
  first<T = Record<string, unknown>>(colName?: string): Promise<T | null>;
  run(): Promise<{ success: boolean; meta: { last_row_id?: number; changes?: number } }>;
}

export interface D1Database {
  prepare(query: string): D1PreparedStatement;
  batch<T = unknown>(statements: D1PreparedStatement[]): Promise<Array<{ results: T[]; success: boolean }>>;
  exec(query: string): Promise<{ count: number; duration: number }>;
}

export interface Fetcher {
  fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response>;
}

export interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
  TURFEDGE_ADMIN_TOKEN?: string;
  BETFAIR_APP_KEY?: string;
}

export interface SnapshotPoint {
  time: string;
  hk_odds: number;
  pla_odds?: number | null;
  aus_odds: number | null;
}

export interface VetSummary {
  n_prior_vet_events: number;
  ihr_within_180d: boolean;
  epistaxis_prior: boolean;
}

export interface AdvancedProfile {
  data_source: "HKJC_SECTIONAL" | "HKJC_HISTORY" | "ESTIMATED";
  runs_parsed: number;
  sectional_runs: number;
  avg_early_pos_pct: number | null;
  avg_mid_pos_pct: number | null;
  avg_finish_gain: number | null;
  recent_running_positions: string;
  avg_early_400m_vs_field: number | null;
  avg_final_400m_s: number | null;
  avg_final_400m_vs_field: number | null;
  avg_last_200m_s: number | null;
  avg_last_200m_fatigue: number | null;
  bt_date: string | null;
  bt_pos: string | null;
  bt_time: string | null;
  bt_comment_zh: string | null;
}

export interface AdvancedCoverage {
  total_runners: number;
  history_parsed: number;
  sectional_synced: number;
  barrier_trials_matched: number;
}

export interface RawRunner {
  horse_no: number;
  horse_name: string;
  horse_name_zh: string;
  brand_code: string;
  draw: number;
  jockey: string;
  jockey_zh: string;
  trainer: string;
  trainer_zh: string;
  wt: number;
  claim_lbs: number;
  age: number;
  hk_starts: number;
  days_since_last_run: number;
  horse_weight: number;
  body_weight_delta: number;
  official_rating: number;
  rating_delta: number;
  season_stakes: string;
  gear: string;
  import_type: string;
  best_time: string;
  running_style: string;
  style_source?: "HKJC_HISTORY" | "ESTIMATED";
  advanced_profile?: AdvancedProfile;
  has_prior_speed_figure: boolean;
  speed_figure_s2_peak3: number | null;
  base_form_vs_par: number;
  lifecycle_base: number;
  discrete_triggers_pts: number;
  v1_trigger_flags: string[];
  resid_dist: number;
  resid_surface: number;
  going_affinity: number;
  soft_ground_beta: number;
  drafting_incident_adj: number;
  connection_surface_delta: number;
  ce_logit: number;
  tote_odds: number;
  place_odds: number | null;
  t30_odds: number;
  open_odds: number;
  aus_odds: number | null;
  last_200m_split: number;
  last_200m_fatigue: number;
  hkdn_ability_rating: string;
  hkdn_trackwork_rating: string;
  hkdn_notes_en: string;
  hkdn_notes_zh: string;
  spatial_incident_note: string;
  spatial_incident_note_zh: string;
  stewards_extract_en: string;
  stewards_extract_zh: string;
  vet_summary: VetSummary;
  snapshots: SnapshotPoint[];
  last_6_runs: string;
  custom_override?: boolean;
}

export type RaceLifecycleStatus = "UPCOMING" | "LOCKING_SOON" | "LOCKED_PRE_RACE" | "FINISHED";

export interface LockedLegPick {
  horse_no: number;
  horse_name: string;
  horse_name_zh: string;
  odds: number;
  p_final: number;
  draw?: number;
}

export interface FrozenOddsSnapshot {
  win: Record<string, number>;
  pla: Record<string, number>;
  qin?: Record<string, number>;
  qpl?: Record<string, number>;
  fct?: Record<string, number>;
}

export interface PreRaceLock {
  meeting_date: string;
  venue: string;
  race_no: number;
  post_time_hkt: string;
  locked_at: string;
  minutes_before_post: number | null;
  lock_source: string;
  banker_no: number | null;
  banker_name_zh: string;
  banker_odds: number | null;
  banker_p_final: number | null;
  legs: LockedLegPick[];
  final_odds: FrozenOddsSnapshot;
  runners_eval?: Array<{
    horse_no: number;
    p_model: number;
    p_public: number;
    p_final: number;
    tote_odds: number;
  }>;
  alpha_used: number | null;
}

export interface OfficialFinisher {
  pos: number | null;
  pos_label: string;
  horse_no: number;
  horse_name_zh: string;
  brand_code: string;
  jockey_zh: string;
  trainer_zh: string;
  wt: number | null;
  horse_weight: number | null;
  draw: number | null;
  margin: string;
  running_pos: string;
  running_pos_nums: number[];
  finish_time: string;
  win_odds: number | null;
}

export interface DividendEntry {
  comb: string;
  nums: number[];
  dividend: number;
}

export type DividendsMap = Record<string, DividendEntry[]>;

export interface OfficialRaceResult {
  meeting_date: string;
  venue: string;
  race_no: number;
  race_name_zh: string;
  surface: string;
  rail_config: string;
  distance: number;
  going_zh: string;
  race_class_zh: string;
  field_size: number;
  top4: number[];
  finishers: OfficialFinisher[];
  dividends: DividendsMap;
  winner_draw: number | null;
  winner_early_pos: number | null;
  top3_avg_draw_pct: number | null;
  top3_avg_early_pct: number | null;
  sectional_synced: boolean;
  fetched_at: string;
}

export interface RaceResultEvaluation {
  has_pre_race_lock: boolean;
  banker_no: number | null;
  legs: number[];
  top4: number[];
  winner_no: number | null;
  winner_win_div: number | null;
  banker_won: boolean;
  banker_placed: boolean;
  qin_1b4l_hit: boolean;
  qin_1b4l_return: number;
  qpl_1b4l_hits: number;
  qpl_1b4l_return: number;
  tri_1b4l_hit: boolean;
  tri_1b4l_return: number;
  model_logloss: number | null;
  pub_logloss: number | null;
  final_logloss: number | null;
  final_brier: number | null;
  pub_brier: number | null;
}

export interface SurfaceEmpiricalBias {
  today_n: number;
  hist_n: number;
  raw_today_rail: number;
  raw_today_pace: number;
  raw_hist_rail: number;
  raw_hist_pace: number;
  theta_rail: number;
  theta_pace: number;
  note_zh: string;
  note_en: string;
}

export interface IntradayConnectionStat {
  name: string;
  rides: number;
  wins: number;
  seconds: number;
  thirds: number;
  fourths: number;
  actual_score: number;
  expected_score: number;
  surplus: number;
  form_pts: number;
}

export interface IntradayFormSummary {
  finished_races: number;
  jockeys: Record<string, IntradayConnectionStat>;
  trainers: Record<string, IntradayConnectionStat>;
  top_jockeys: IntradayConnectionStat[];
  top_trainers: IntradayConnectionStat[];
  note_zh: string;
  note_en: string;
}

export interface EmpiricalBiasSummary {
  Turf: SurfaceEmpiricalBias;
  Turf_Straight?: SurfaceEmpiricalBias;
  AWT: SurfaceEmpiricalBias;
  total_today_finished: number;
  total_hist_archived: number;
}

export interface RawRace {
  race_no: number;
  race_name: string;
  race_name_zh: string;
  post_time_hkt: string;
  venue: string;
  class: string;
  class_zh: string;
  rating_band: string;
  distance: number;
  surface: "Turf" | "AWT";
  surface_zh: string;
  rail_config: string;
  going: string;
  going_zh: string;
  penetrometer: number;
  penetrometer_official: number | null;
  clegg_hammer: number | null;
  wind_kph: number;
  pace_regime: string;
  pace_regime_zh: string;
  straight_m: number;
  track_width_m: number;
  real_qin_odds?: Record<string, number>;
  real_qpl_odds?: Record<string, number>;
  real_fct_odds?: Record<string, number>;
  pool_investments?: Record<string, number>;
  odds_last_update?: string | null;
  race_status?: RaceLifecycleStatus;
  minutes_to_post?: number | null;
  pre_race_lock?: PreRaceLock | null;
  official_result?: OfficialRaceResult | null;
  result_evaluation?: RaceResultEvaluation | null;
  restored_from_archive?: boolean;
  runners: RawRunner[];
}

export interface PoolSchedule {
  source: "HKJC_LIVE" | "DERIVED";
  six_up: number[];
  triple_trio: number[];
  double_trio: number[][];
  treble: number[][];
  doubles: number[][];
}

export interface RawMeeting {
  data_mode: "HKJC_LIVE" | "OFFLINE_SEED";
  meeting_date: string;
  venue: string;
  venue_zh: string;
  rail_summary: string;
  pool_schedule?: PoolSchedule;
  advanced_coverage?: AdvancedCoverage;
  empirical_bias?: EmpiricalBiasSummary;
  intraday_form?: IntradayFormSummary;
  telemetry: {
    going: string;
    going_zh: string;
    penetrometer: number | null;
    clegg_hammer: number | null;
    temperature_c: number | null;
    rainfall_mm: number | null;
    humidity_pct: number | null;
    weather: string;
    weather_zh: string;
    wind_label: string;
    wind_zh: string;
    wind_dir_zh?: string | null;
    wind_kph?: number | null;
    wind_gust_kph?: number | null;
    wind_regime?: "HEADWIND" | "TAILWIND" | "CROSSWIND" | "CALM";
    wind_regime_zh?: string;
    hko_update_time: string | null;
  };
  source_status: Record<
    string,
    {
      status: string;
      detail_zh: string;
      detail_en: string;
    }
  >;
  races: RawRace[];
  last_synced_at: string;
}

export interface RunnerSixD {
  dims: {
    form_class: number;
    pace_track_weather: number;
    trial_gear_fitness: number;
    jockey_trainer: number;
    going_distance: number;
    weight_draw: number;
  };
  total_12: number;
  blind_rank: number;
  qual_tier: "HIGH" | "MEDIUM" | "LOW";
  anti_bias_excluded: boolean;
  smart_place_flag: boolean;
  late_drift_5pct: boolean;
  dual_resonance: boolean;
  six_d_role:
    | "OFFICIAL_BANKER"
    | "OPINION_BANKER"
    | "COMPLEMENTARY_KNIFE"
    | "SMART_PLACE_LEG"
    | "FOCUS3"
    | "NONE";
  weight_signal: "HEALTH_DROP" | "TRIMMED_FIT" | "NORMAL";
  evidence_zh: string;
}

export interface DrawCliffInfo {
  status: "NONE" | "INNER_DEAD" | "OUTER_DEAD";
  streak: number;
  bucket: string;
  penalty_pts: number;
  note_zh: string;
  note_en: string;
}

export interface RaceSixDSummary {
  margin_gap_1_3: number;
  margin_gap_1_4: number;
  margin_tier: "ADVANTAGE" | "BALANCED" | "TIGHT";
  overlay_tier: "HIGH" | "MEDIUM" | "LOW";
  structure: "knife+banker" | "banker" | "knife" | "PASS";
  suggested_stake_hkd: number;
  strict_gate_reasons_zh: string[];
  official_banker_no: number | null;
  opinion_banker_no: number | null;
  opinion_reason_zh: string | null;
  knife_no: number | null;
  knife_complementary: boolean;
  smart_place_nos: number[];
  dual_resonance_nos: number[];
  focus3_nos: number[];
  drift_warning_zh: string | null;
  draw_cliff: DrawCliffInfo;
  focus3_winner_hit: boolean | null;
  structure_hole_zh: string | null;
}

export interface MeetingConfig {
  mode: "Mode A" | "Mode B" | "T-2m Lock";
  bankroll_hkd: number;
  daily_cap_hkd: number;
  kelly_fraction_mult: number;
  rebate_active: boolean;
  min_ev: number;
  exclude_purton_chadwick?: boolean;
  intraday_bias: {
    Turf: { theta_rail: number; theta_pace: number };
    AWT: { theta_rail: number; theta_pace: number };
  };
}

export interface OverlayMap {
  [key: string]: {
    tote_odds?: number;
    aus_odds?: number;
    base_form_vs_par?: number;
  };
}

export interface PortfolioTicket {
  pool: "WIN" | "QIN" | "FCT";
  selection: string;
  horse_nos: number[];
  label: string;
  label_en: string;
  prob: number;
  odds: number;
  ev: number;
  kelly_fraction: number;
  raw_stake: number;
  preview_stake_hkd: number;
  stake_hkd: number;
  status: string;
  score: number;
  uses_faded_fav: boolean;
}
