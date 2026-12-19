import { RaceData, Runner } from '../types';

export type SimRuns = 10000 | 100000;
export type PaceScenarioMode = 'auto' | 'slow' | 'normal' | 'fast';
export type SimOutcomePool = 'FCT' | 'QIN' | 'TCE' | 'TRI' | 'QTT' | 'FF';

export interface SimConfig {
  runs: SimRuns;
  paceMode: PaceScenarioMode;
  intensity: number; // 0, 1.0, 1.5
  seed: number;
}

export interface SimOutcomeRow {
  horseNos: number[];
  count: number;
  prob: number;
  fairOdds: number;
  liveOdds: number | null;
  liveEv: number | null;
}

export interface SimRunnerStat {
  horse_no: number;
  horse_name: string;
  horse_name_zh: string;
  draw: number;
  running_style: string;
  style_group: string;
  styleSource: 'HKJC_HISTORY' | 'ESTIMATED';
  recentPositions: string;
  avgFinal400m: number | null;
  avgFinal400mVsField: number | null;
  avgLast200m: number | null;
  sectionalRuns: number;
  tote_odds: number;
  p_final: number;
  winPct: number;
  secondPct: number;
  thirdPct: number;
  fourthPct: number;
  top3Pct: number;
  top4Pct: number;
  slowWinPct: number;
  normalWinPct: number;
  fastWinPct: number;
  minRegimeTop3Pct: number;
  sigma: number;
  volLabelZh: string;
  volLabelEn: string;
}

export interface RaceSimulationResult {
  runs: number;
  elapsedMs: number;
  seed: number;
  historyCoverageCount: number;
  sectionalCoverageCount: number;
  paceWeights: { slow: number; normal: number; fast: number };
  paceTrials: { slow: number; normal: number; fast: number };
  runners: SimRunnerStat[];
  mostLikelyWinner: SimRunnerStat;
  mostStableBanker: SimRunnerStat;
  topOutcomes: Record<SimOutcomePool, SimOutcomeRow[]>;
}

export const SIM_POOL_ORDER: SimOutcomePool[] = ['FCT', 'QIN', 'TCE', 'TRI', 'QTT', 'FF'];

export const SIM_POOL_META: Record<
  SimOutcomePool,
  { zh: string; en: string; ordered: boolean; size: number; hasLiveApi: boolean }
> = {
  FCT: { zh: '二重彩 (1-2)', en: 'Forecast (1-2)', ordered: true, size: 2, hasLiveApi: true },
  QIN: { zh: '連贏 ({1,2})', en: 'Quinella ({1,2})', ordered: false, size: 2, hasLiveApi: true },
  TCE: { zh: '三重彩 (1-2-3)', en: 'Tierce (1-2-3)', ordered: true, size: 3, hasLiveApi: false },
  TRI: { zh: '單T ({1,2,3})', en: 'Trio ({1,2,3})', ordered: false, size: 3, hasLiveApi: false },
  QTT: { zh: '四重彩 (1-2-3-4)', en: 'Quartet (1-2-3-4)', ordered: true, size: 4, hasLiveApi: false },
  FF: { zh: '四連環 ({1,2,3,4})', en: 'First 4 ({1,2,3,4})', ordered: false, size: 4, hasLiveApi: false },
};

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function getPaceShifts(r: Runner): [number, number, number] {
  const ap = r.advanced_profile;
  if (ap && ap.runs_parsed >= 1 && ap.avg_early_pos_pct !== null) {
    const earlyIdx = clamp(
      (0.5 - ap.avg_early_pos_pct) * 1.1 + (ap.avg_early_400m_vs_field ?? 0) * 0.25,
      -0.85,
      0.85,
    );
    const closeIdx =
      ap.sectional_runs >= 1
        ? clamp(
            (ap.avg_final_400m_vs_field ?? 0) * 0.38 -
              clamp((ap.avg_last_200m_fatigue ?? 0.55) - 0.55, -0.4, 0.8) * 0.16,
            -0.7,
            0.85,
          )
        : clamp((ap.avg_finish_gain ?? 0) * 0.05, -0.45, 0.55);
    const fatPen =
      ap.sectional_runs >= 1
        ? Math.max(0, (ap.avg_last_200m_fatigue ?? 0.5) - 0.55) * 0.22
        : 0;
    const slowShift = earlyIdx * 0.42 - Math.max(0, closeIdx) * 0.18;
    const normalShift = closeIdx * 0.08;
    const fastShift = -earlyIdx * 0.36 + closeIdx * 0.48 - fatPen;
    return [slowShift, normalShift, fastShift];
  }

  const styleGroup = r.style_group;
  if (styleGroup === 'Lead') return [0.26, 0.0, -0.28];
  if (styleGroup === 'Stalk') return [0.10, 0.04, -0.08];
  if (styleGroup === 'Mid') return [-0.06, 0.0, 0.08];
  return [-0.24, 0.0, 0.26];
}

function computeRunnerSigma(r: Runner, race: RaceData): number {
  let s = 0.08;
  const ap = r.advanced_profile;
  if (!r.has_prior_speed_figure || r.hk_starts === 0) {
    s += 0.28;
  } else if (r.hk_starts <= 2) {
    s += 0.14;
  }
  if (r.days_since_last_run > 90) {
    s += 0.16;
  }
  if (Math.abs(r.body_weight_delta) > 15) {
    s += 0.12;
  }
  if (race.class.includes('Class 5') || race.class_zh.includes('第五班')) {
    s += 0.06;
  }
  if (ap && ap.sectional_runs >= 2) {
    s -= 0.03;
  }
  return Math.max(0.06, s);
}

function computePaceWeights(
  runners: Runner[],
  paceMode: PaceScenarioMode,
  intensity: number,
): { slow: number; normal: number; fast: number } {
  if (intensity === 0) {
    return { slow: 0, normal: 1, fast: 0 };
  }
  if (paceMode === 'slow') return { slow: 0.72, normal: 0.22, fast: 0.06 };
  if (paceMode === 'normal') return { slow: 0.15, normal: 0.70, fast: 0.15 };
  if (paceMode === 'fast') return { slow: 0.06, normal: 0.22, fast: 0.72 };

  const histRunners = runners.filter(
    (r) => r.advanced_profile && r.advanced_profile.runs_parsed >= 1 && r.advanced_profile.avg_early_pos_pct !== null,
  );
  let frontCnt = 0;
  if (histRunners.length >= Math.max(3, Math.ceil(runners.length * 0.5))) {
    for (let i = 0; i < runners.length; i++) {
      const ap = runners[i].advanced_profile;
      if (ap && ap.avg_early_pos_pct !== null) {
        if (ap.avg_early_pos_pct <= 0.18) frontCnt += 1;
        else if (ap.avg_early_pos_pct <= 0.30) frontCnt += 0.6;
      } else if (runners[i].style_group === 'Lead') {
        frontCnt += 0.8;
      }
    }
  } else {
    for (let i = 0; i < runners.length; i++) {
      const grp = runners[i].style_group;
      if (grp === 'Lead') frontCnt += 1;
      else if (grp === 'Stalk') frontCnt += 0.5;
    }
  }
  if (frontCnt <= 2.2) return { slow: 0.44, normal: 0.42, fast: 0.14 };
  if (frontCnt >= 4.2) return { slow: 0.14, normal: 0.42, fast: 0.44 };
  return { slow: 0.24, normal: 0.52, fast: 0.24 };
}

function extractTopK(
  arr: Int32Array,
  k: number,
  runs: number,
  decode: (code: number) => number[],
  lookupLive?: (horseNos: number[]) => { liveOdds: number | null; liveEv: number | null },
): SimOutcomeRow[] {
  const topCodes = new Int32Array(k);
  const topCounts = new Int32Array(k);
  let len = 0;
  let minVal = 0;

  for (let code = 0; code < arr.length; code++) {
    const c = arr[code];
    if (c === 0) continue;
    if (len < k || c > minVal) {
      let pos = len < k ? len++ : k - 1;
      while (pos > 0 && c > topCounts[pos - 1]) {
        topCounts[pos] = topCounts[pos - 1];
        topCodes[pos] = topCodes[pos - 1];
        pos--;
      }
      topCounts[pos] = c;
      topCodes[pos] = code;
      minVal = topCounts[len - 1];
    }
  }

  const out: SimOutcomeRow[] = [];
  for (let i = 0; i < len; i++) {
    const count = topCounts[i];
    const horseNos = decode(topCodes[i]);
    const prob = count / runs;
    const live = lookupLive ? lookupLive(horseNos) : { liveOdds: null, liveEv: null };
    out.push({
      horseNos,
      count,
      prob,
      fairOdds: prob > 0 ? 1 / prob : 0,
      liveOdds: live.liveOdds,
      liveEv: live.liveEv,
    });
  }
  return out;
}

export function runRaceSimulation(race: RaceData, config: SimConfig): RaceSimulationResult {
  const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const runners = race.runners.slice(0, 16);
  const M = runners.length;
  const runs = config.runs;
  const intensity = config.intensity;
  const seed = config.seed >>> 0;

  const paceWeights = computePaceWeights(runners, config.paceMode, intensity);
  const pSlow = paceWeights.slow;
  const pSlowNorm = paceWeights.slow + paceWeights.normal;

  const baseLog = new Float64Array(M);
  const paceShift = new Float64Array(3 * M);
  const railCoef = new Float64Array(M);
  const sigma = new Float64Array(M);
  const horseNos = new Int32Array(M);

  const railScale = race.rail_config === 'C+3' || race.rail_config === 'C' ? 0.46 : 0.34;
  const drawDenom = Math.max(M - 1, 1);
  const thetaRail = race.intraday_bias?.theta_rail ?? 0;

  let historyCoverageCount = 0;
  let sectionalCoverageCount = 0;

  for (let i = 0; i < M; i++) {
    const r = runners[i];
    horseNos[i] = r.horse_no;
    baseLog[i] = Math.log(Math.max(r.p_final, 1e-5));
    const shifts = getPaceShifts(r);
    paceShift[i] = shifts[0];
    paceShift[M + i] = shifts[1];
    paceShift[2 * M + i] = shifts[2];
    const normDraw = (r.draw - 1) / drawDenom;
    railCoef[i] = (0.5 - normDraw) * railScale;
    sigma[i] = computeRunnerSigma(r, race);
    if (r.advanced_profile && r.advanced_profile.runs_parsed > 0) historyCoverageCount++;
    if (r.advanced_profile && r.advanced_profile.sectional_runs > 0) sectionalCoverageCount++;
  }

  const winCount = new Int32Array(M);
  const secCount = new Int32Array(M);
  const thdCount = new Int32Array(M);
  const fthCount = new Int32Array(M);
  const paceWin = new Int32Array(3 * M);
  const paceTop3 = new Int32Array(3 * M);
  const paceTrialsArr = new Int32Array(3);

  const fctCounts = new Int32Array(256);
  const qinCounts = new Int32Array(256);
  const tceCounts = new Int32Array(4096);
  const triCounts = new Int32Array(4096);
  const qttCounts = new Int32Array(65536);
  const ffCounts = new Int32Array(65536);

  const rand = mulberry32(seed);
  let hasSpare = false;
  let spare = 0;
  const TWO_PI = Math.PI * 2;
  const nextNormal = (): number => {
    if (hasSpare) {
      hasSpare = false;
      return spare;
    }
    let u1 = rand();
    if (u1 < 1e-12) u1 = 1e-12;
    const u2 = rand();
    const mag = Math.sqrt(-2.0 * Math.log(u1));
    spare = mag * Math.sin(TWO_PI * u2);
    hasSpare = true;
    return mag * Math.cos(TWO_PI * u2);
  };

  const useScenario = intensity !== 0;

  for (let t = 0; t < runs; t++) {
    let reg = 1;
    let zRail = 0;
    if (useScenario) {
      const rp = rand();
      reg = rp < pSlow ? 0 : rp < pSlowNorm ? 1 : 2;
      zRail = (nextNormal() * 0.45 + thetaRail * 0.35) * intensity;
    }
    paceTrialsArr[reg]++;
    const regOff = reg * M;

    let i1 = -1;
    let i2 = -1;
    let i3 = -1;
    let i4 = -1;
    let s1 = -1e30;
    let s2 = -1e30;
    let s3 = -1e30;
    let s4 = -1e30;

    for (let i = 0; i < M; i++) {
      let u = rand();
      if (u < 1e-12) u = 1e-12;
      else if (u > 1 - 1e-12) u = 1 - 1e-12;
      const gumbel = -Math.log(-Math.log(u));
      const score = useScenario
        ? baseLog[i] +
          intensity * paceShift[regOff + i] +
          railCoef[i] * zRail +
          intensity * sigma[i] * nextNormal() +
          gumbel
        : baseLog[i] + gumbel;

      if (score > s1) {
        s4 = s3;
        i4 = i3;
        s3 = s2;
        i3 = i2;
        s2 = s1;
        i2 = i1;
        s1 = score;
        i1 = i;
      } else if (score > s2) {
        s4 = s3;
        i4 = i3;
        s3 = s2;
        i3 = i2;
        s2 = score;
        i2 = i;
      } else if (score > s3) {
        s4 = s3;
        i4 = i3;
        s3 = score;
        i3 = i;
      } else if (score > s4) {
        s4 = score;
        i4 = i;
      }
    }

    if (i1 >= 0) {
      winCount[i1]++;
      paceWin[regOff + i1]++;
      paceTop3[regOff + i1]++;
    }
    if (i2 >= 0) {
      secCount[i2]++;
      paceTop3[regOff + i2]++;
      fctCounts[(i1 << 4) | i2]++;
      const lo2 = i1 < i2 ? i1 : i2;
      const hi2 = i1 < i2 ? i2 : i1;
      qinCounts[(lo2 << 4) | hi2]++;
    }
    if (i3 >= 0) {
      thdCount[i3]++;
      paceTop3[regOff + i3]++;
      tceCounts[(i1 << 8) | (i2 << 4) | i3]++;
      let a = i1;
      let b = i2;
      let c = i3;
      let tmp: number;
      if (a > b) {
        tmp = a;
        a = b;
        b = tmp;
      }
      if (b > c) {
        tmp = b;
        b = c;
        c = tmp;
      }
      if (a > b) {
        tmp = a;
        a = b;
        b = tmp;
      }
      triCounts[(a << 8) | (b << 4) | c]++;
    }
    if (i4 >= 0) {
      fthCount[i4]++;
      qttCounts[(i1 << 12) | (i2 << 8) | (i3 << 4) | i4]++;
      let a = i1;
      let b = i2;
      let c = i3;
      let d = i4;
      let tmp: number;
      if (a > b) {
        tmp = a;
        a = b;
        b = tmp;
      }
      if (c > d) {
        tmp = c;
        c = d;
        d = tmp;
      }
      if (a > c) {
        tmp = a;
        a = c;
        c = tmp;
      }
      if (b > d) {
        tmp = b;
        b = d;
        d = tmp;
      }
      if (b > c) {
        tmp = b;
        b = c;
        c = tmp;
      }
      ffCounts[(a << 12) | (b << 8) | (c << 4) | d]++;
    }
  }

  const mx = race.exotic_matrix;
  const mxIdxByNo = new Map<number, number>();
  for (let i = 0; i < mx.horse_nos.length; i++) {
    mxIdxByNo.set(mx.horse_nos[i], i);
  }

  const lookupQin = (nos: number[]) => {
    const a = mxIdxByNo.get(nos[0]);
    const b = mxIdxByNo.get(nos[1]);
    if (a === undefined || b === undefined) return { liveOdds: null, liveEv: null };
    return {
      liveOdds: mx.live_qin_odds?.[a]?.[b] ?? null,
      liveEv: mx.live_qin_ev?.[a]?.[b] ?? null,
    };
  };

  const lookupFct = (nos: number[]) => {
    const a = mxIdxByNo.get(nos[0]);
    const b = mxIdxByNo.get(nos[1]);
    if (a === undefined || b === undefined) return { liveOdds: null, liveEv: null };
    return {
      liveOdds: mx.live_fct_odds?.[a]?.[b] ?? null,
      liveEv: mx.live_fct_ev?.[a]?.[b] ?? null,
    };
  };

  const topOutcomes: Record<SimOutcomePool, SimOutcomeRow[]> = {
    FCT: extractTopK(
      fctCounts,
      10,
      runs,
      (code) => [horseNos[(code >> 4) & 15], horseNos[code & 15]],
      lookupFct,
    ),
    QIN: extractTopK(
      qinCounts,
      10,
      runs,
      (code) => [horseNos[(code >> 4) & 15], horseNos[code & 15]],
      lookupQin,
    ),
    TCE: extractTopK(tceCounts, 10, runs, (code) => [
      horseNos[(code >> 8) & 15],
      horseNos[(code >> 4) & 15],
      horseNos[code & 15],
    ]),
    TRI: extractTopK(triCounts, 10, runs, (code) => [
      horseNos[(code >> 8) & 15],
      horseNos[(code >> 4) & 15],
      horseNos[code & 15],
    ]),
    QTT: extractTopK(qttCounts, 10, runs, (code) => [
      horseNos[(code >> 12) & 15],
      horseNos[(code >> 8) & 15],
      horseNos[(code >> 4) & 15],
      horseNos[code & 15],
    ]),
    FF: extractTopK(ffCounts, 10, runs, (code) => [
      horseNos[(code >> 12) & 15],
      horseNos[(code >> 8) & 15],
      horseNos[(code >> 4) & 15],
      horseNos[code & 15],
    ]),
  };

  const slowTrials = paceTrialsArr[0];
  const normTrials = paceTrialsArr[1];
  const fastTrials = paceTrialsArr[2];

  const runnerStats: SimRunnerStat[] = [];
  for (let i = 0; i < M; i++) {
    const r = runners[i];
    const ap = r.advanced_profile;
    const w = winCount[i];
    const s2 = secCount[i];
    const s3 = thdCount[i];
    const s4 = fthCount[i];
    const sig = sigma[i];

    const slowWinPct = slowTrials > 0 ? paceWin[i] / slowTrials : 0;
    const normalWinPct = normTrials > 0 ? paceWin[M + i] / normTrials : 0;
    const fastWinPct = fastTrials > 0 ? paceWin[2 * M + i] / fastTrials : 0;

    let minRegimeTop3Pct = 1;
    if (slowTrials > 0) minRegimeTop3Pct = Math.min(minRegimeTop3Pct, paceTop3[i] / slowTrials);
    if (normTrials > 0) minRegimeTop3Pct = Math.min(minRegimeTop3Pct, paceTop3[M + i] / normTrials);
    if (fastTrials > 0) minRegimeTop3Pct = Math.min(minRegimeTop3Pct, paceTop3[2 * M + i] / fastTrials);
    if (minRegimeTop3Pct === 1 && slowTrials === 0 && normTrials === 0 && fastTrials === 0) {
      minRegimeTop3Pct = 0;
    }

    runnerStats.push({
      horse_no: r.horse_no,
      horse_name: r.horse_name,
      horse_name_zh: r.horse_name_zh,
      draw: r.draw,
      running_style: r.running_style,
      style_group: r.style_group,
      styleSource: r.style_source === 'HKJC_HISTORY' ? 'HKJC_HISTORY' : 'ESTIMATED',
      recentPositions: ap?.recent_running_positions || '',
      avgFinal400m: ap?.avg_final_400m_s ?? null,
      avgFinal400mVsField: ap?.avg_final_400m_vs_field ?? null,
      avgLast200m: ap?.avg_last_200m_s ?? null,
      sectionalRuns: ap?.sectional_runs ?? 0,
      tote_odds: r.tote_odds,
      p_final: r.p_final,
      winPct: w / runs,
      secondPct: s2 / runs,
      thirdPct: s3 / runs,
      fourthPct: s4 / runs,
      top3Pct: (w + s2 + s3) / runs,
      top4Pct: (w + s2 + s3 + s4) / runs,
      slowWinPct,
      normalWinPct,
      fastWinPct,
      minRegimeTop3Pct,
      sigma: sig,
      volLabelZh: sig >= 0.30 ? '高波幅' : sig >= 0.18 ? '中波幅' : '穩健',
      volLabelEn: sig >= 0.30 ? 'High Vol' : sig >= 0.18 ? 'Med Vol' : 'Steady',
    });
  }

  runnerStats.sort((a, b) => b.winPct - a.winPct);

  const mostLikelyWinner = runnerStats[0];
  let mostStableBanker = runnerStats[0];
  for (let i = 1; i < runnerStats.length; i++) {
    const cur = runnerStats[i];
    if (
      cur.minRegimeTop3Pct > mostStableBanker.minRegimeTop3Pct ||
      (cur.minRegimeTop3Pct === mostStableBanker.minRegimeTop3Pct &&
        cur.top3Pct > mostStableBanker.top3Pct)
    ) {
      mostStableBanker = cur;
    }
  }

  const t1 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  return {
    runs,
    elapsedMs: Math.max(1, Math.round(t1 - t0)),
    seed,
    historyCoverageCount,
    sectionalCoverageCount,
    paceWeights,
    paceTrials: { slow: slowTrials, normal: normTrials, fast: fastTrials },
    runners: runnerStats,
    mostLikelyWinner,
    mostStableBanker,
    topOutcomes,
  };
}
