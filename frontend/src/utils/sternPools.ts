import { ExoticPoolCode, Lang, RaceData } from '../types';

export type TceMode = 'banker_first' | 'any_order';

export interface ComboRow {
  label: string;
  horseNos: number[];
  prob: number;
  fairOdds: number | null;
  minPlus5: number | null;
  liveOdds: number | null;
  ev: number | null;
}

export interface PoolTicketCalc {
  pool: ExoticPoolCode;
  combos: number;
  hitProb: number;
  minAvgOddsPlus5: number | null;
  liveAvgOdds: number | null;
  breakeven10: number | null;
  targetPlus5_10: number | null;
  takeoutPct: number;
  netPayoutPct: number;
  unitStake: number;
  totalStake: number;
  hkjcValid: boolean;
  flexiActive: boolean;
  validationZh: string;
  validationEn: string;
  comboRows: ComboRow[];
  hasLivePool: boolean;
  copyText: string;
}

export const POOL_META: Record<
  ExoticPoolCode,
  { zh: string; en: string; shortZh: string; takeoutPct: number; hasLivePool: boolean; minLegs: number }
> = {
  QIN: { zh: '連贏', en: 'Quinella', shortZh: '連贏', takeoutPct: 17.5, hasLivePool: true, minLegs: 1 },
  QPL: { zh: '位置Q', en: 'Quinella Place', shortZh: '位置Q', takeoutPct: 17.5, hasLivePool: true, minLegs: 1 },
  FCT: { zh: '二重彩', en: 'Forecast', shortZh: '二重彩', takeoutPct: 19.5, hasLivePool: true, minLegs: 1 },
  TRI: { zh: '單T', en: 'Trio', shortZh: '單T', takeoutPct: 23.0, hasLivePool: false, minLegs: 2 },
  TCE: { zh: '三重彩', en: 'Tierce', shortZh: '三重彩', takeoutPct: 25.0, hasLivePool: false, minLegs: 2 },
  FF: { zh: '四連環', en: 'First 4', shortZh: '四連環', takeoutPct: 25.0, hasLivePool: false, minLegs: 3 },
  QTT: { zh: '四重彩', en: 'Quartet', shortZh: '四重彩', takeoutPct: 25.5, hasLivePool: false, minLegs: 3 },
};

function order4Prob(
  p: number[],
  pL2: number[],
  sL2: number,
  pL3: number[],
  sL3: number,
  pL4: number[],
  sL4: number,
  a: number,
  b: number,
  c: number,
  d: number,
): number {
  const d2 = Math.max(sL2 - pL2[a], 1e-12);
  const d3 = Math.max(sL3 - pL3[a] - pL3[b], 1e-12);
  const d4 = Math.max(sL4 - pL4[a] - pL4[b] - pL4[c], 1e-12);
  return p[a] * (pL2[b] / d2) * (pL3[c] / d3) * (pL4[d] / d4);
}

export function calculatePoolTicket(
  race: RaceData,
  bankerNo: number,
  rawLegNos: number[],
  pool: ExoticPoolCode,
  tceMode: TceMode,
  totalStake: number,
  lang: Lang,
): PoolTicketCalc {
  const mx = race.exotic_matrix;
  const meta = POOL_META[pool];
  const horseNos = mx.horse_nos;
  const legNos = rawLegNos.filter((no) => no !== bankerNo && horseNos.includes(no));
  const bIdx = horseNos.indexOf(bankerNo);
  const legIdxs = legNos.map((no) => horseNos.indexOf(no)).filter((i) => i >= 0);

  // Normalized win probability vector matching matrix order
  const rawP = horseNos.map((no) => {
    const r = race.runners.find((u) => u.horse_no === no);
    return Math.max(r?.p_final ?? 1e-6, 1e-6);
  });
  const sumP = rawP.reduce((a, b) => a + b, 0);
  const p = rawP.map((x) => x / sumP);

  const l2 = mx.stern_params?.l2 ?? 0.81;
  const l3 = mx.stern_params?.l3 ?? 0.68;
  const l4 = mx.stern_params?.l4 ?? 0.58;
  const pL2 = p.map((x) => Math.pow(x, l2));
  const sL2 = pL2.reduce((a, b) => a + b, 0);
  const pL3 = p.map((x) => Math.pow(x, l3));
  const sL3 = pL3.reduce((a, b) => a + b, 0);
  const pL4 = p.map((x) => Math.pow(x, l4));
  const sL4 = pL4.reduce((a, b) => a + b, 0);

  const n = p.length;
  const k = legIdxs.length;
  const legSet = new Set(legIdxs);

  let combos = 0;
  let hitProb = 0;
  let minAvgOddsPlus5: number | null = null;
  let liveAvgOdds: number | null = null;
  let breakeven10: number | null = null;
  let targetPlus5_10: number | null = null;
  const comboRows: ComboRow[] = [];

  if (bIdx >= 0 && k >= meta.minLegs) {
    if (pool === 'QIN' || pool === 'QPL' || pool === 'FCT') {
      combos = k;
      const probM = pool === 'QIN' ? mx.qin_prob : pool === 'QPL' ? mx.qpl_prob ?? mx.qin_prob : mx.fct_prob;
      const oddsM =
        pool === 'QIN'
          ? mx.live_qin_odds
          : pool === 'QPL'
          ? mx.live_qpl_odds ?? mx.live_qin_odds
          : mx.live_fct_odds;
      const evM =
        pool === 'QIN'
          ? mx.live_qin_ev
          : pool === 'QPL'
          ? mx.live_qpl_ev ?? mx.live_qin_ev
          : mx.live_fct_ev;

      let expTickets = 0;
      const oddsVals: number[] = [];
      for (const li of legIdxs) {
        const lNo = horseNos[li];
        const pr = probM[bIdx]?.[li] ?? 0;
        const od = oddsM[bIdx]?.[li] ?? null;
        const ev = evM[bIdx]?.[li] ?? null;
        expTickets += pr;
        if (od !== null) oddsVals.push(od);
        const sep = pool === 'FCT' ? '→' : '+';
        comboRows.push({
          label: `#${bankerNo}${sep}#${lNo}`,
          horseNos: [bankerNo, lNo],
          prob: pr,
          fairOdds: pr > 1e-6 ? Number((1 / pr).toFixed(1)) : null,
          minPlus5: pr > 1e-6 ? Number((1.05 / pr).toFixed(1)) : null,
          liveOdds: od,
          ev,
        });
      }
      if (pool === 'QPL') {
        // Exact any-hit probability (at least 1 QPL pair hits top-3)
        let anyHit = 0;
        for (let i = 0; i < n; i++) {
          const d2 = Math.max(sL2 - pL2[i], 1e-12);
          for (let j = 0; j < n; j++) {
            if (j === i) continue;
            const pIj = p[i] * (pL2[j] / d2);
            const d3 = Math.max(sL3 - pL3[i] - pL3[j], 1e-12);
            for (let m = 0; m < n; m++) {
              if (m === i || m === j) continue;
              if (i !== bIdx && j !== bIdx && m !== bIdx) continue;
              if (legSet.has(i) || legSet.has(j) || legSet.has(m)) {
                anyHit += pIj * (pL3[m] / d3);
              }
            }
          }
        }
        hitProb = Math.min(1, anyHit);
      } else {
        hitProb = Math.min(1, expTickets);
      }
      minAvgOddsPlus5 = expTickets > 1e-6 ? Number(((1.05 * combos) / expTickets).toFixed(1)) : null;
      liveAvgOdds = oddsVals.length > 0 ? Number((oddsVals.reduce((a, b) => a + b, 0) / oddsVals.length).toFixed(1)) : null;
    } else if (pool === 'TRI' || pool === 'TCE') {
      combos = pool === 'TRI' ? (k * (k - 1)) / 2 : tceMode === 'banker_first' ? k * (k - 1) : 3 * k * (k - 1);
      let h = 0;
      for (let i = 0; i < n; i++) {
        const d2 = Math.max(sL2 - pL2[i], 1e-12);
        for (let j = 0; j < n; j++) {
          if (j === i) continue;
          const pIj = p[i] * (pL2[j] / d2);
          const d3 = Math.max(sL3 - pL3[i] - pL3[j], 1e-12);
          for (let m = 0; m < n; m++) {
            if (m === i || m === j) continue;
            const hasB = i === bIdx || j === bIdx || m === bIdx;
            if (!hasB) continue;
            const legHits = (legSet.has(i) ? 1 : 0) + (legSet.has(j) ? 1 : 0) + (legSet.has(m) ? 1 : 0);
            if (legHits < 2) continue;
            if (pool === 'TCE' && tceMode === 'banker_first' && i !== bIdx) continue;
            h += pIj * (pL3[m] / d3);
          }
        }
      }
      hitProb = Math.min(1, h);
      breakeven10 = hitProb > 1e-6 ? Math.round((10 * combos) / hitProb) : null;
      targetPlus5_10 = hitProb > 1e-6 ? Math.round((10.5 * combos) / hitProb) : null;
    } else if (pool === 'FF' || pool === 'QTT') {
      combos = pool === 'FF' ? (k * (k - 1) * (k - 2)) / 6 : k * (k - 1) * (k - 2);
      let h = 0;
      for (let a = 0; a < k; a++) {
        const la = legIdxs[a];
        for (let b = 0; b < k; b++) {
          if (b === a) continue;
          const lb = legIdxs[b];
          for (let c = 0; c < k; c++) {
            if (c === a || c === b) continue;
            const lc = legIdxs[c];
            if (pool === 'QTT') {
              h += order4Prob(p, pL2, sL2, pL3, sL3, pL4, sL4, bIdx, la, lb, lc);
            } else if (a < b && b < c) {
              const s4 = [bIdx, la, lb, lc];
              for (let p0 = 0; p0 < 4; p0++) {
                for (let p1 = 0; p1 < 4; p1++) {
                  if (p1 === p0) continue;
                  for (let p2 = 0; p2 < 4; p2++) {
                    if (p2 === p0 || p2 === p1) continue;
                    const p3 = 6 - p0 - p1 - p2;
                    h += order4Prob(p, pL2, sL2, pL3, sL3, pL4, sL4, s4[p0], s4[p1], s4[p2], s4[p3]);
                  }
                }
              }
            }
          }
        }
      }
      hitProb = Math.min(1, h);
      breakeven10 = hitProb > 1e-6 ? Math.round((10 * combos) / hitProb) : null;
      targetPlus5_10 = hitProb > 1e-6 ? Math.round((10.5 * combos) / hitProb) : null;
    }
  }

  const stake = Math.max(0, Number.isFinite(totalStake) ? totalStake : 0);
  const unitStake = combos > 0 ? stake / combos : 0;

  // Official HKJC ticket rules validation
  let hkjcValid = false;
  let flexiActive = false;
  let validationZh = '';
  let validationEn = '';

  if (combos === 0) {
    validationZh = `最少需選 1 膽 ＋ ${meta.minLegs} 腳`;
    validationEn = `Select 1 Banker + at least ${meta.minLegs} legs`;
  } else if (pool === 'QIN' || pool === 'QPL' || pool === 'FCT') {
    hkjcValid = unitStake >= 10 && Math.abs(unitStake - Math.round(unitStake)) < 1e-6;
    const minReq = combos * 10;
    if (unitStake >= 10) {
      if (hkjcValid) {
        validationZh = `符合馬會規例：${combos} 注 × HK$${unitStake.toFixed(0)}`;
        validationEn = `Valid HKJC Ticket: ${combos} combos × HK$${unitStake.toFixed(0)}`;
      } else {
        validationZh = `提醒：${pool} 標準單位需為整數倍數（建議 HK$${Math.round(unitStake) * combos}）`;
        validationEn = `Note: ${pool} uses integer unit stakes (suggest HK$${Math.round(unitStake) * combos})`;
      }
    } else {
      validationZh = `未達最低投注：${pool} 至少 HK$${minReq}（每注 $10）`;
      validationEn = `Below min stake: ${pool} requires ≥ HK$${minReq} ($10/combo)`;
    }
  } else if (pool === 'TRI' || pool === 'TCE' || pool === 'FF') {
    if (unitStake >= 10) {
      hkjcValid = true;
      validationZh = `符合馬會規例：${combos} 注 × HK$${unitStake.toFixed(2)}`;
      validationEn = `Valid HKJC Ticket: ${combos} combos × HK$${unitStake.toFixed(2)}`;
    } else if (stake >= 100 && unitStake >= 1) {
      hkjcValid = true;
      flexiActive = true;
      validationZh = `符合馬會規例：靈活玩已啟用（滿 $100，每注 HK$${unitStake.toFixed(2)} ≥ $1）`;
      validationEn = `Valid HKJC Ticket: Flexi active (≥ $100, HK$${unitStake.toFixed(2)}/combo ≥ $1)`;
    } else {
      validationZh = `未達門檻：需每注 ≥ $10（HK$${combos * 10}）或靈活玩滿 HK$100（且每注 ≥ $1）`;
      validationEn = `Below min: need $10/combo (HK$${combos * 10}) or Flexi ≥ HK$100 (≥ $1/combo)`;
    }
  } else if (pool === 'QTT') {
    if (unitStake >= 10) {
      hkjcValid = true;
      validationZh = `符合馬會規例：${combos} 注 × HK$${unitStake.toFixed(2)}`;
      validationEn = `Valid HKJC Ticket: ${combos} combos × HK$${unitStake.toFixed(2)}`;
    } else if (stake >= 24 && unitStake >= 1) {
      hkjcValid = true;
      flexiActive = true;
      validationZh = `符合馬會規例：靈活玩已啟用（滿 $24，每注 HK$${unitStake.toFixed(2)} ≥ $1）`;
      validationEn = `Valid HKJC Ticket: Flexi active (≥ $24, HK$${unitStake.toFixed(2)}/combo ≥ $1)`;
    } else {
      validationZh = `未達門檻：四重彩靈活玩至少 HK$24 且每注 ≥ HK$1`;
      validationEn = `Below min: Quartet Flexi requires ≥ HK$24 & ≥ $1/combo`;
    }
  }

  const horseLabel = (no: number) => {
    const r = race.runners.find((u) => u.horse_no === no);
    if (!r) return `#${no}`;
    return `#${no} ${lang === 'zh' ? r.horse_name_zh : r.horse_name}`;
  };

  const tceSuffix =
    pool === 'TCE'
      ? tceMode === 'banker_first'
        ? lang === 'zh'
          ? '（膽拖第一名）'
          : ' (Banker 1st)'
        : lang === 'zh'
        ? '（膽拖任意名次）'
        : ' (Banker Any)'
      : '';

  const copyLines = [
    `【TurfEdge Quant】R${race.race_no} ${lang === 'zh' ? race.race_name_zh : race.race_name} · ${lang === 'zh' ? meta.zh : meta.en}${tceSuffix}`,
    `${lang === 'zh' ? '膽' : 'Banker'}: ${horseLabel(bankerNo)}`,
    `${lang === 'zh' ? '配腳' : 'Legs'}: ${legNos.map(horseLabel).join(' / ')}`,
    `${lang === 'zh' ? '注數 / 總額' : 'Combos / Stake'}: ${combos} ${lang === 'zh' ? '注' : 'combos'} · HK$${stake.toFixed(0)} (HK$${unitStake.toFixed(2)}/${lang === 'zh' ? '注' : 'combo'})${flexiActive ? (lang === 'zh' ? ' [靈活玩]' : ' [Flexi]') : ''}`,
    `${lang === 'zh' ? '模型命中率' : 'Hit Prob'}: ${(hitProb * 100).toFixed(2)}%`,
  ];
  if (minAvgOddsPlus5 !== null) {
    copyLines.push(`${lang === 'zh' ? '+5% 最低可博均賠' : 'Min Avg (+5%)'}: ${minAvgOddsPlus5.toFixed(1)}x`);
  }
  if (breakeven10 !== null && targetPlus5_10 !== null) {
    copyLines.push(`${lang === 'zh' ? '$10 保本 / +5% 目標' : '$10 B/E / +5%'}: HK$${breakeven10.toLocaleString()} / HK$${targetPlus5_10.toLocaleString()}`);
  }

  return {
    pool,
    combos,
    hitProb,
    minAvgOddsPlus5,
    liveAvgOdds,
    breakeven10,
    targetPlus5_10,
    takeoutPct: meta.takeoutPct,
    netPayoutPct: Number((100 - meta.takeoutPct).toFixed(1)),
    unitStake,
    totalStake: stake,
    hkjcValid,
    flexiActive,
    validationZh,
    validationEn,
    comboRows,
    hasLivePool: meta.hasLivePool,
    copyText: copyLines.join('\n'),
  };
}
