export type Lang = 'zh' | 'en';
export type Theme = 'midnight' | 'carbon' | 'ivory';
export type ExecMode = 'Mode A' | 'Mode B' | 'T-2m Lock';
export type TopSection = 'summary' | 'race' | 'backtest' | 'ledger';
export type RaceSubTab = 'overview' | 'speedmap' | 'evmatrix' | 'simulator';

export interface MeetingQueryParams {
  mode: ExecMode;
  bankroll: number;
  daily_cap: number;
  kelly: number;
  rebate: boolean;
  min_ev: number;
  turf_rail: number;
  turf_pace: number;
  awt_rail: number;
  awt_pace: number;
  exclude_pc?: boolean;
  meeting_date?: string;
  venue?: string;
}

export interface SnapshotPoint {
  time: string;
  hk_odds: number;
  pla_odds?: number | null;
  aus_odds: number | null;
}

export interface AdvancedProfile {
  data_source: 'HKJC_SECTIONAL' | 'HKJC_HISTORY' | 'ESTIMATED';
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

export interface Runner {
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
  age: number;
  hk_starts: number;
  days_since_last_run: number;
  body_weight_delta: number;
  official_rating: number;
  running_style: string;
  style_group: string;
  style_source?: 'HKJC_HISTORY' | 'ESTIMATED';
  advanced_profile?: AdvancedProfile;
  has_prior_speed_figure: boolean;
  speed_figure_s2_peak3: number | null;
  stage1_components: {
    base_form_vs_par: number;
    lifecycle_conditioning: number;
    discrete_v1_triggers: number;
    orthogonal_residuals_net: number;
    spatial_rail_map_adj: number;
    drafting_incident_adj: number;
    connection_surface_delta: number;
  };
  orthogonal_residuals: {
    resid_dist: number;
    resid_surface: number;
    resid_going: number;
  };
  intraday_adj_breakdown: {
    static_spatial: number;
    live_rail_adj: number;
    live_pace_adj: number;
    jockey_form_adj?: number;
    trainer_form_adj?: number;
    track_bucket?: string;
  };
  v1_trigger_flags: string[];
  ih_index_v1: number;
  p_model: number;
  p_public: number;
  p_aus: number | null;
  p_final: number;
  p_top2: number;
  p_top3: number;
  p_place: number;
  place_ev?: number | null;
  fair_win_odds: number;
  tote_odds: number;
  place_odds?: number | null;
  t30_odds: number;
  open_odds: number;
  aus_odds: number | null;
  horse_weight?: number;
  rating_delta?: number;
  season_stakes?: string;
  gear?: string;
  import_type?: string;
  best_time?: string;
  expected_value: number;
  win_trigger_odds: number;
  edge_pct: number;
  model_vs_market_ratio: number;
  hkausdiff_signal: {
    overlay_ratio: number;
    p_hk_norm: number;
    p_aus_norm: number;
    steam_tag: string | null;
    tier: string | null;
  } | null;
  steam_tag: string | null;
  tier: string | null;
  late_drifter_haircut: boolean;
  role: string | null;
  is_public_fav: boolean;
  tags: string[];
  kelly_fraction: number;
  stake_hkd: number;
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
  vet_summary: {
    n_prior_vet_events: number;
    ihr_within_180d: boolean;
    epistaxis_prior: boolean;
  };
  snapshots: SnapshotPoint[];
  last_6_runs: string;
  custom_override?: boolean;
  six_d?: RunnerSixD;
}

export interface PortfolioTicket {
  pool: 'WIN' | 'QIN' | 'FCT';
  selection: string;
  horse_nos: number[];
  label: string;
  label_en: string;
  prob: number;
  odds: number;
  ev: number;
  kelly_fraction: number;
  preview_stake_hkd: number;
  stake_hkd: number;
  status: string;
  uses_faded_fav: boolean;
}

export interface RaceData {
  race_no: number;
  race_name: string;
  race_name_zh: string;
  post_time_hkt: string;
  venue: string;
  class: string;
  class_zh: string;
  rating_band: string;
  distance: number;
  surface: 'Turf' | 'AWT';
  surface_zh: string;
  rail_config: string;
  going: string;
  going_zh: string;
  penetrometer: number;
  clegg_hammer: number;
  wind_kph: number;
  pace_regime: string;
  pace_regime_zh: string;
  straight_m: number;
  track_width_m: number;
  pool_investments?: Record<string, number>;
  odds_last_update?: string | null;
  race_status?: RaceLifecycleStatus;
  minutes_to_post?: number | null;
  pre_race_lock?: PreRaceLock | null;
  official_result?: OfficialRaceResult | null;
  result_evaluation?: RaceResultEvaluation | null;
  restored_from_archive?: boolean;
  weights: {
    alpha: number;
    gamma: number;
    delta_weight: number;
    prior_speed_coverage: number;
    overseas_coverage: number;
    rationale_zh: string;
    rationale_en: string;
  };
  intraday_bias: {
    theta_rail: number;
    theta_pace: number;
  };
  hkausdiff: {
    status: string;
    overround_hk: number;
    overround_aus: number | null;
    qualifying_overlays: Array<{
      horse_no: number;
      horse_name: string;
      horse_name_zh: string;
      overlay_ratio: number;
      tote_odds: number;
      aus_odds: number;
    }>;
  };
  strategy: {
    decision_status: 'GO' | 'WATCHLIST' | 'PASS';
    strategy_type: string;
    fade_favorite: boolean;
    fade_reasons_zh: string[];
    fade_reasons_en: string[];
    public_favorite: {
      horse_no: number;
      horse_name: string;
      horse_name_zh: string;
      tote_odds: number;
      p_public: number;
      p_model: number;
      expected_value: number;
      model_vs_market_ratio: number;
    };
    value_anchor: {
      horse_no: number;
      horse_name: string;
      horse_name_zh: string;
      tote_odds: number;
      p_final: number;
      p_place: number;
      expected_value: number;
    } | null;
    comparison: {
      traditional_banker_avg_qin_ev: number;
      traditional_combos: Array<{ pair: string; odds: number; ev: number }>;
      turfedge_portfolio_avg_ev: number;
      ev_uplift: number;
    };
    effective_min_ev: number;
    portfolio_tickets: PortfolioTicket[];
    total_preview_stake_hkd: number;
    total_armed_stake_hkd: number;
    has_steam: boolean;
  };
  runners: Runner[];
  exotic_matrix: {
    horse_nos: number[];
    odds_source?: 'HKJC_LIVE' | 'SYNTHETIC';
    qin_prob: number[][];
    qpl_prob?: number[][];
    fct_prob: number[][];
    live_qin_odds: (number | null)[][];
    live_qpl_odds?: (number | null)[][];
    live_fct_odds: (number | null)[][];
    live_qin_ev: (number | null)[][];
    live_qpl_ev?: (number | null)[][];
    live_fct_ev: (number | null)[][];
    stern_params: { l2: number; l3: number; l4: number };
  };
  deployment?: RaceDeployment;
  six_d_summary?: RaceSixDSummary;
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
  qual_tier: 'HIGH' | 'MEDIUM' | 'LOW';
  anti_bias_excluded: boolean;
  smart_place_flag: boolean;
  late_drift_5pct: boolean;
  dual_resonance: boolean;
  six_d_role:
    | 'OFFICIAL_BANKER'
    | 'OPINION_BANKER'
    | 'COMPLEMENTARY_KNIFE'
    | 'SMART_PLACE_LEG'
    | 'FOCUS3'
    | 'NONE';
  weight_signal: 'HEALTH_DROP' | 'TRIMMED_FIT' | 'NORMAL';
  evidence_zh: string;
}

export interface DrawCliffInfo {
  status: 'NONE' | 'INNER_DEAD' | 'OUTER_DEAD';
  streak: number;
  bucket: string;
  penalty_pts: number;
  note_zh: string;
  note_en: string;
}

export interface RaceSixDSummary {
  margin_gap_1_3: number;
  margin_gap_1_4: number;
  margin_tier: 'ADVANTAGE' | 'BALANCED' | 'TIGHT';
  overlay_tier: 'HIGH' | 'MEDIUM' | 'LOW';
  structure: 'knife+banker' | 'banker' | 'knife' | 'PASS';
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

export type ExoticPoolCode = 'QIN' | 'QPL' | 'FCT' | 'TRI' | 'TCE' | 'FF' | 'QTT';

export interface PoolDeploymentStat {
  combos: number;
  hit_prob: number;
  min_avg_odds_plus5?: number | null;
  live_avg_odds?: number | null;
  best_live_ev?: number;
  breakeven_10?: number | null;
  target_plus5_10?: number | null;
  takeout_pct: number;
}

export interface RaceDeployment {
  banker_no: number;
  leg_nos: number[];
  value_banker_no: number | null;
  pools: Record<ExoticPoolCode, PoolDeploymentStat>;
}

export interface DeploymentPick {
  horse_no: number;
  horse_name: string;
  horse_name_zh: string;
  tote_odds: number;
  place_odds: number | null;
  p_final: number;
  p_top2: number;
  p_top3: number;
  expected_value: number;
  is_faded_fav: boolean;
  draw?: number;
  six_d_total?: number;
}

export interface TrioLegDeployment {
  leg_no?: number;
  race_no: number;
  race_name_zh: string;
  race_name?: string;
  class_zh?: string;
  class?: string;
  distance: number;
  surface: 'Turf' | 'AWT';
  rail_config?: string;
  post_time_hkt?: string;
  banker: DeploymentPick;
  legs: DeploymentPick[];
  combos: number;
  trio_hit_prob: number;
  anti_stack_note_zh?: string | null;
  smart_place_included?: boolean;
}

export interface WinLegDeployment {
  race_no: number;
  race_name_zh: string;
  distance: number;
  surface: 'Turf' | 'AWT';
  picks: DeploymentPick[];
  combined_win_prob: number;
}

export interface MeetingDeployment {
  schedule_source: 'HKJC_LIVE' | 'DERIVED';
  six_up: {
    races: number[];
    legs: Array<{
      leg_no: number;
      race_no: number;
      race_name_zh: string;
      race_name: string;
      distance: number;
      surface: 'Turf' | 'AWT';
      rail_config: string;
      post_time_hkt: string;
      banker: DeploymentPick;
      backup: DeploymentPick;
      dark_horse: DeploymentPick | null;
      pair_top2_prob: number;
      compact_pick_nos: number[];
      compact_hit_prob: number;
      six_d_pair?: [DeploymentPick, DeploymentPick];
      six_d_pair_top2_prob?: number;
    }>;
    compact: {
      combos: number;
      cost_10_hkd: number;
      flexi_unit_hkd: number;
      flexi_total_hkd: number;
      joint_hit_prob: number;
    };
    standard_2x6: {
      combos: number;
      cost_10_hkd: number;
      flexi_unit_hkd: number;
      flexi_total_hkd: number;
      joint_hit_prob: number;
    };
    six_d_2x6?: {
      combos: number;
      cost_10_hkd: number;
      flexi_unit_hkd: number;
      flexi_total_hkd: number;
      joint_hit_prob: number;
    };
  };
  triple_trio: {
    races: number[];
    legs: TrioLegDeployment[];
    total_combos: number;
    cost_10_hkd: number;
    flexi_unit_hkd: number;
    flexi_total_hkd: number;
    joint_hit_prob: number;
  };
  double_trio: Array<{
    pool_no: number;
    races: number[];
    legs: TrioLegDeployment[];
    combos: number;
    cost_10_hkd: number;
    flexi_unit_hkd: number;
    flexi_total_hkd: number;
    joint_hit_prob: number;
    is_top_pick: boolean;
  }>;
  treble: Array<{
    pool_no: number;
    races: number[];
    legs: WinLegDeployment[];
    combos: number;
    cost_10_hkd: number;
    joint_win_prob: number;
  }>;
  doubles: Array<{
    races: number[];
    legs: WinLegDeployment[];
    combos: number;
    cost_10_hkd: number;
    joint_win_prob: number;
    is_final_double: boolean;
  }>;
  value_watchlist: Array<{
    race_no: number;
    horse_no: number;
    horse_name: string;
    horse_name_zh: string;
    tote_odds: number;
    place_odds: number | null;
    p_final: number;
    p_place: number;
    ih_index_v1: number;
    win_ev: number;
    place_ev: number | null;
    best_qpl_partner_no: number | null;
    best_qpl_odds: number | null;
    best_qpl_ev: number | null;
    best_ev: number;
    verdict: 'PLAY' | 'WATCH';
  }>;
}

export interface MeetingResponse {
  engine_version: string;
  data_mode?: 'HKJC_LIVE' | 'HKJC_ARCHIVE' | 'OFFLINE_SEED';
  is_historical?: boolean;
  meeting_date: string;
  venue: string;
  venue_zh: string;
  rail_summary: string;
  advanced_coverage?: AdvancedCoverage;
  telemetry: {
    going: string;
    going_zh: string;
    penetrometer: number | null;
    clegg_hammer: number | null;
    temperature_c?: number | null;
    rainfall_mm?: number | null;
    wind_label: string;
    wind_zh: string;
    wind_dir_zh?: string | null;
    wind_kph?: number | null;
    wind_gust_kph?: number | null;
    wind_regime?: 'HEADWIND' | 'TAILWIND' | 'CROSSWIND' | 'CALM';
    wind_regime_zh?: string;
    weather: string;
    weather_zh: string;
    humidity_pct: number | null;
  };
  config: MeetingQueryParams & {
    bankroll_hkd: number;
    daily_cap_hkd: number;
    kelly_fraction_mult: number;
    rebate_active: boolean;
    exclude_purton_chadwick?: boolean;
    intraday_bias: {
      Turf: { theta_rail: number; theta_pace: number };
      AWT: { theta_rail: number; theta_pace: number };
    };
  };
  meeting_summary: {
    total_races: number;
    fade_favorite_races: number;
    pass_races: number;
    steam_races: number;
    total_armed_stake_hkd: number;
    raw_armed_before_cap_hkd: number;
    daily_cap_utilization: number;
    daily_cap_scaled: boolean;
    cap_scale_factor: number;
    live_pool_total_hkd?: number;
  };
  meeting_deployment?: MeetingDeployment;
  source_status: Record<
    string,
    {
      status: string;
      detail_zh: string;
      detail_en: string;
    }
  >;
  races: RaceData[];
  empirical_bias?: EmpiricalBiasSummary | null;
  intraday_form?: IntradayFormSummary | null;
  meta?: {
    state_version: number;
    last_synced_at: string;
    cache_hits: number;
    cache_misses: number;
    custom_overlays_count: number;
    betfair_mode: string;
  };
}

export type RaceLifecycleStatus = 'UPCOMING' | 'LOCKING_SOON' | 'LOCKED_PRE_RACE' | 'FINISHED';

export interface LockedLegPick {
  horse_no: number;
  horse_name: string;
  horse_name_zh: string;
  odds: number;
  p_final: number;
  draw?: number;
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
  final_odds: {
    win: Record<string, number>;
    pla: Record<string, number>;
    qin?: Record<string, number>;
    qpl?: Record<string, number>;
    fct?: Record<string, number>;
  };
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
  dividends: Record<string, DividendEntry[]>;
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

export interface ResultsArchiveResponse {
  total_archived_races: number;
  total_meetings: number;
  pre_race_locked_races: number;
  kpis: {
    banker_win_pct: number;
    banker_place_pct: number;
    qin_hits: number;
    qin_stake_hkd: number;
    qin_return_hkd: number;
    qin_roi_pct: number;
    qpl_hits: number;
    qpl_stake_hkd: number;
    qpl_return_hkd: number;
    qpl_roi_pct: number;
    tri_hits: number;
    tri_stake_hkd: number;
    tri_return_hkd: number;
    tri_roi_pct: number;
    final_logloss: number | null;
    pub_logloss: number | null;
    final_brier: number | null;
    pub_brier: number | null;
  };
  races: Array<{
    meeting_date: string;
    venue: string;
    race_no: number;
    race_name_zh: string;
    surface: string;
    rail_config: string;
    distance: number;
    sectional_synced: boolean;
    has_pre_race_lock: boolean;
    locked_at: string | null;
    minutes_before_post: number | null;
    banker_no: number | null;
    banker_name_zh: string;
    banker_odds: number | null;
    legs: number[];
    top4: number[];
    winner_no: number | null;
    winner_draw: number | null;
    banker_won: boolean;
    banker_placed: boolean;
    qin_1b4l_hit: boolean;
    qin_1b4l_return: number;
    qpl_1b4l_hits: number;
    qpl_1b4l_return: number;
    tri_1b4l_hit: boolean;
    tri_1b4l_return: number;
    win_div: number | null;
    qin_div: number | null;
    tri_div: number | null;
    qtt_div: number | null;
    final_logloss: number | null;
    pub_logloss: number | null;
  }>;
}

export interface BacktestResponse {
  total_races: number;
  seasons: string;
  kpis: {
    pub_logloss: number;
    model_logloss: number;
    final_logloss: number;
    logloss_delta: number;
    pub_brier: number;
    final_brier: number;
    turfedge_stake_hkd: number;
    turfedge_pnl_hkd: number;
    turfedge_roi_pct: number;
    turfedge_max_drawdown_hkd: number;
    trad_stake_hkd: number;
    trad_pnl_hkd: number;
    trad_roi_pct: number;
    trad_max_drawdown_hkd: number;
    passed_races: number;
    passed_pct: number;
    fade_fav_races: number;
    fade_fav_roi_pct: number;
  };
  calibration_curve: Array<{ pred: number; pub_actual: number; final_actual: number }>;
  equity_curve: Array<{
    race_idx: number;
    race_date: string;
    turfedge_pnl: number;
    turfedge_roi_pct: number;
    trad_pnl: number;
    trad_roi_pct: number;
  }>;
  surface_breakdown: Array<{
    surface: string;
    races: number;
    pub_logloss: number;
    final_logloss: number;
    turfedge_roi_pct: number;
    trad_roi_pct: number;
  }>;
}

export interface HistoricalMeetingItem {
  meeting_date: string;
  venue: string;
  venue_zh: string;
  total_races: number;
  finished_races: number;
  locked_races: number;
  is_live: boolean;
}

export interface MeetingsHistoryResponse {
  live_meeting_date: string;
  live_venue: string;
  meetings: HistoricalMeetingItem[];
}

export interface LedgerArchiveDetail {
  banker_no: number | null;
  banker_name_zh: string;
  banker_odds: number | null;
  legs: number[];
  banker_won: boolean;
  banker_placed: boolean;
  qin_1b4l_hit: boolean;
  qin_1b4l_return: number;
  qpl_1b4l_hits: number;
  qpl_1b4l_return: number;
  tri_1b4l_hit: boolean;
  tri_1b4l_return: number;
  win_div: number | null;
  qin_div: number | null;
  tri_div: number | null;
  winner_draw: number | null;
  surface: string;
  distance: number;
  rail_config: string;
  has_pre_race_lock: boolean;
}

export interface LedgerEntry {
  id: number;
  meeting_date: string;
  venue?: string;
  race_no: number;
  race_name_zh: string;
  race_name_en: string;
  locked_at: string;
  execution_mode: string;
  alpha_used: number;
  strategy_type: string;
  tickets: PortfolioTicket[];
  total_stake_hkd: number;
  avg_ev: number;
  status: 'LOCKED' | 'SETTLED';
  result_top4: number[] | null;
  payout_hkd: number | null;
  pnl_hkd: number | null;
  settled_at: string | null;
  record_source?: 'MANUAL_T2M' | 'AUTO_PRE_RACE_LOCK' | 'OFFICIAL_ARCHIVE';
  can_manual_settle?: boolean;
  archive_detail?: LedgerArchiveDetail | null;
}

export interface LedgerResponse {
  summary: {
    total_entries: number;
    locked_count: number;
    settled_count: number;
    locked_stake_hkd: number;
    settled_stake_hkd: number;
    settled_pnl_hkd: number;
    settled_roi_pct: number;
    manual_entries_count?: number;
    live_archive_count?: number;
    meetings_count?: number;
    archive_kpis?: ResultsArchiveResponse['kpis'] | null;
  };
  entries: LedgerEntry[];
}
