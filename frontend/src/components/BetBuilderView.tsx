import React, { useEffect, useMemo, useState } from 'react';
import { CheckCircle2, Copy, RotateCcw, ShieldAlert, Sparkles } from 'lucide-react';
import { fmtEv, fmtHkd, fmtOdds, fmtPct, t } from '../i18n';
import { ExoticPoolCode, Lang, MeetingQueryParams, RaceData } from '../types';
import { calculatePoolTicket, POOL_META, TceMode } from '../utils/sternPools';

interface BetBuilderViewProps {
  race: RaceData;
  params: MeetingQueryParams;
  onParamsChange: (patch: Partial<MeetingQueryParams>) => void;
  totalDailyArmed: number;
  lang: Lang;
  onToast?: (msg: string, tone?: 'ok' | 'warn' | 'err') => void;
}

const POOL_ORDER: ExoticPoolCode[] = ['QIN', 'QPL', 'FCT', 'TRI', 'TCE', 'FF', 'QTT'];

export const BetBuilderView: React.FC<BetBuilderViewProps> = ({
  race,
  params,
  onParamsChange,
  totalDailyArmed,
  lang,
  onToast,
}) => {
  const defaultBanker = race.deployment?.banker_no ?? race.runners[0]?.horse_no ?? 1;
  const defaultLegs = useMemo(
    () =>
      race.deployment?.leg_nos?.length
        ? race.deployment.leg_nos
        : race.runners
            .filter((r) => r.horse_no !== defaultBanker)
            .sort((a, b) => b.p_final - a.p_final)
            .slice(0, 4)
            .map((r) => r.horse_no),
    [race, defaultBanker],
  );

  const [bankerNo, setBankerNo] = useState<number>(defaultBanker);
  const [legNos, setLegNos] = useState<number[]>(defaultLegs);
  const [pool, setPool] = useState<ExoticPoolCode>('QIN');
  const [tceMode, setTceMode] = useState<TceMode>('banker_first');
  const [matrixPool, setMatrixPool] = useState<'QIN' | 'QPL' | 'FCT'>('QIN');
  const [matrixMetric, setMatrixMetric] = useState<'EV' | 'ODDS' | 'PROB'>('EV');
  const [showAllStrip, setShowAllStrip] = useState(false);
  const [showAllMatrix, setShowAllMatrix] = useState(false);
  const [minHitFilter, setMinHitFilter] = useState(true);
  const [selectedPair, setSelectedPair] = useState<{ rowNo: number; colNo: number } | null>(null);
  const [totalStake, setTotalStake] = useState<number>(40);

  // Reset picks when switching races
  useEffect(() => {
    setBankerNo(defaultBanker);
    setLegNos(defaultLegs);
    setSelectedPair(
      defaultLegs[0] ? { rowNo: defaultBanker, colNo: defaultLegs[0] } : null,
    );
  }, [race.race_no, defaultBanker, defaultLegs]);

  // Adjust default valid HKJC stake whenever pool or leg count changes
  const legCount = legNos.filter((n) => n !== bankerNo).length;
  useEffect(() => {
    if (pool === 'QIN' || pool === 'QPL' || pool === 'FCT') {
      setTotalStake(Math.max(10, legCount * 10));
    } else if (pool === 'TRI') {
      const c = legCount >= 2 ? (legCount * (legCount - 1)) / 2 : 0;
      setTotalStake(c > 0 && c * 10 >= 100 ? c * 10 : Math.max(100, c * 10));
    } else if (pool === 'TCE') {
      const c = legCount >= 2 ? (tceMode === 'banker_first' ? legCount * (legCount - 1) : 3 * legCount * (legCount - 1)) : 0;
      setTotalStake(c * 10 >= 100 ? Math.min(c * 10, 120) : Math.max(100, c * 10));
    } else if (pool === 'FF') {
      const c = legCount >= 3 ? (legCount * (legCount - 1) * (legCount - 2)) / 6 : 0;
      setTotalStake(Math.max(100, c * 10));
    } else if (pool === 'QTT') {
      const c = legCount >= 3 ? legCount * (legCount - 1) * (legCount - 2) : 0;
      setTotalStake(Math.max(24, c));
    }
  }, [pool, legCount, tceMode]);

  const calc = useMemo(
    () => calculatePoolTicket(race, bankerNo, legNos, pool, tceMode, totalStake, lang),
    [race, bankerNo, legNos, pool, tceMode, totalStake, lang],
  );

  const effMinEv = race.strategy.effective_min_ev;
  const capPct = Math.min(100, (totalDailyArmed / Math.max(params.daily_cap, 1)) * 100);

  const runnersByProb = useMemo(
    () => [...race.runners].sort((a, b) => b.p_final - a.p_final),
    [race.runners],
  );
  const stripRunners = showAllStrip ? runnersByProb : runnersByProb.slice(0, 6);

  const mx = race.exotic_matrix;
  const visibleMatrixNos = useMemo(() => {
    if (showAllMatrix) return mx.horse_nos;
    return runnersByProb.slice(0, 6).map((r) => r.horse_no);
  }, [showAllMatrix, mx.horse_nos, runnersByProb]);

  const matrixIndices = visibleMatrixNos
    .map((no) => mx.horse_nos.indexOf(no))
    .filter((i) => i >= 0);

  const activeEvM =
    matrixPool === 'QIN'
      ? mx.live_qin_ev
      : matrixPool === 'QPL'
      ? mx.live_qpl_ev ?? mx.live_qin_ev
      : mx.live_fct_ev;
  const activeOddsM =
    matrixPool === 'QIN'
      ? mx.live_qin_odds
      : matrixPool === 'QPL'
      ? mx.live_qpl_odds ?? mx.live_qin_odds
      : mx.live_fct_odds;
  const activeProbM =
    matrixPool === 'QIN'
      ? mx.qin_prob
      : matrixPool === 'QPL'
      ? mx.qpl_prob ?? mx.qin_prob
      : mx.fct_prob;

  const minHitThreshold = matrixPool === 'QIN' ? 0.02 : matrixPool === 'QPL' ? 0.05 : 0.01;

  const { topMatrixPairs, filteredNoiseCount } = useMemo(() => {
    const candidates: Array<{ rowNo: number; colNo: number; prob: number; odds: number; ev: number }> = [];
    let noiseCount = 0;
    const isSymmetric = matrixPool !== 'FCT';
    for (const i of matrixIndices) {
      for (const j of matrixIndices) {
        if (i === j) continue;
        if (isSymmetric && j < i) continue;
        const pr = activeProbM[i]?.[j] ?? 0;
        const ev = activeEvM[i]?.[j] ?? null;
        const od = activeOddsM[i]?.[j] ?? null;
        if (pr < minHitThreshold) {
          noiseCount++;
          if (minHitFilter) continue;
        }
        if (ev !== null && od !== null && od > 0) {
          candidates.push({ rowNo: mx.horse_nos[i], colNo: mx.horse_nos[j], prob: pr, odds: od, ev });
        }
      }
    }
    candidates.sort((a, b) => b.ev - a.ev);
    return { topMatrixPairs: candidates.slice(0, 4), filteredNoiseCount: noiseCount };
  }, [matrixIndices, matrixPool, activeProbM, activeEvM, activeOddsM, minHitThreshold, minHitFilter, mx.horse_nos]);

  const runnerByNo = (no: number) => race.runners.find((r) => r.horse_no === no);

  const selectedDetail = useMemo(() => {
    if (!selectedPair) return null;
    const i = mx.horse_nos.indexOf(selectedPair.rowNo);
    const j = mx.horse_nos.indexOf(selectedPair.colNo);
    if (i < 0 || j < 0 || i === j) return null;
    const pr = activeProbM[i]?.[j] ?? 0;
    return {
      rowNo: selectedPair.rowNo,
      colNo: selectedPair.colNo,
      rowName: runnerByNo(selectedPair.rowNo),
      colName: runnerByNo(selectedPair.colNo),
      prob: pr,
      meetsMinHit: pr >= minHitThreshold,
      fairOdds: pr > 1e-6 ? 1 / pr : null,
      minPlus5: pr > 1e-6 ? 1.05 / pr : null,
      liveOdds: activeOddsM[i]?.[j] ?? null,
      ev: activeEvM[i]?.[j] ?? null,
    };
  }, [selectedPair, mx, activeProbM, activeOddsM, activeEvM, race.runners, minHitThreshold]);

  const assignBanker = (no: number) => {
    setBankerNo(no);
    setLegNos((prev) => prev.filter((x) => x !== no));
  };

  const toggleLeg = (no: number) => {
    if (no === bankerNo) return;
    setLegNos((prev) => {
      if (prev.includes(no)) return prev.filter((x) => x !== no);
      if (prev.length >= 6) {
        onToast?.(t(lang, '配腳最多可選 6 匹', 'Maximum 6 legs allowed'), 'warn');
        return prev;
      }
      return [...prev, no];
    });
  };

  const applyPairToSlip = (a: number, b: number) => {
    setBankerNo(a);
    setLegNos((prev) => {
      const cleaned = prev.filter((x) => x !== a);
      if (!cleaned.includes(b)) {
        if (cleaned.length >= 6) return [b, ...cleaned.slice(0, 5)];
        return [b, ...cleaned];
      }
      return cleaned;
    });
    if (pool !== matrixPool) setPool(matrixPool);
    onToast?.(
      t(lang, `已將 #${a} 膽 ＋ #${b} 腳加入注單構建器`, `Added #${a} Banker + #${b} Leg to Bet-Slip`),
      'ok',
    );
  };

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(calc.copyText);
      onToast?.(t(lang, '已複製格式化馬會注單摘要！', 'Copied formatted HKJC bet-slip!'), 'ok');
    } catch {
      onToast?.(t(lang, '瀏覽器無法存取剪貼簿', 'Clipboard unavailable'), 'warn');
    }
  };

  return (
    <div>
      {/* Top Gate & Daily Cap Bar */}
      <div className="bias-controls">
        <div className="slider-box">
          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, fontWeight: 700 }}>
            <span>{t(lang, '最小 EV 門檻 (min_ev)', 'Minimum EV Gate')}</span>
            <span className="mono text-sky">{params.min_ev.toFixed(2)}</span>
          </div>
          <input
            type="range"
            min={1.0}
            max={1.2}
            step={0.01}
            value={params.min_ev}
            onChange={(e) => onParamsChange({ min_ev: Number(e.target.value) })}
          />
          <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
            {t(
              lang,
              `生效門檻：${effMinEv.toFixed(2)} · 遞減 Stern l2=${mx.stern_params.l2}, l3=${mx.stern_params.l3}, l4=${mx.stern_params.l4}`,
              `Effective gate: ${effMinEv.toFixed(2)} · Stern l2=${mx.stern_params.l2}, l3=${mx.stern_params.l3}, l4=${mx.stern_params.l4}`,
            )}
          </div>
        </div>

        <div className="slider-box">
          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, fontWeight: 700 }}>
            <span>{t(lang, '本場彩池賠率來源', 'Exotic Odds Source')}</span>
            <span className={`tag ${mx.odds_source === 'HKJC_LIVE' ? 'tag-emerald' : 'tag-amber'}`}>
              {mx.odds_source === 'HKJC_LIVE' ? 'HKJC LIVE' : 'SYNTHETIC'}
            </span>
          </div>
          <div style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 8 }}>
            {t(
              lang,
              '實盤提供：WIN / PLA / QIN / QPL / FCT · 單T/三重彩/四連環/四重彩採遞減 Stern 模型與保本派彩試算',
              'Live pools: WIN/PLA/QIN/QPL/FCT · TRI/TCE/FF/QTT use Decaying Stern hit % & $10 break-even',
            )}
          </div>
        </div>

        <div className="slider-box">
          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, fontWeight: 700 }}>
            <span>{t(lang, '本金與全日上限', 'Bankroll & Daily Cap')}</span>
            <span className="mono">
              {fmtHkd(totalDailyArmed)} / {fmtHkd(params.daily_cap)}
            </span>
          </div>
          <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
            <label className="param-pill" style={{ flex: 1 }}>
              <span>Bank</span>
              <input
                type="number"
                step={1000}
                min={1000}
                value={params.bankroll}
                onChange={(e) => onParamsChange({ bankroll: Number(e.target.value) || 10000 })}
                style={{ width: '100%' }}
              />
            </label>
            <label className="param-pill" style={{ flex: 1 }}>
              <span>Cap</span>
              <input
                type="number"
                step={250}
                min={250}
                value={params.daily_cap}
                onChange={(e) => onParamsChange({ daily_cap: Number(e.target.value) || 2500 })}
                style={{ width: '100%' }}
              />
            </label>
          </div>
          <div className="cap-meter">
            <div
              className={`cap-meter-fill ${capPct >= 95 ? 'full' : capPct >= 75 ? 'warn' : ''}`}
              style={{ width: `${capPct}%` }}
            />
          </div>
        </div>
      </div>

      {/* Main 2-Column Bet Builder Workspace */}
      <div className="bb-grid">
        {/* LEFT COLUMN */}
        <div className="bb-left">
          {/* 1. Win & Place Fair-Odds Strip */}
          <section className="panel">
            <div className="panel-header">
              <h2 className="panel-title">
                {t(
                  lang,
                  `R${race.race_no} 獨贏・位置合理賠率與值博率`,
                  `R${race.race_no} Win & Place Fair-Odds Strip`,
                )}
                <span className="tag tag-muted">
                  {t(lang, `前3名 · ${race.runners.length} 匹`, `Top 3 · ${race.runners.length} runners`)}
                </span>
              </h2>
              <button
                type="button"
                className="btn"
                style={{ padding: '3px 8px', fontSize: 11 }}
                onClick={() => setShowAllStrip((v) => !v)}
              >
                {showAllStrip
                  ? t(lang, '收合至前 6 匹', 'Collapse Top 6')
                  : t(lang, `顯示全部 ${race.runners.length} 匹`, `Show all ${race.runners.length}`)}
              </button>
            </div>
            <div className="table-scroll">
              <table className="data-table bb-strip-table">
                <thead>
                  <tr>
                    <th className="sticky-col">{t(lang, '馬匹', 'Runner')}</th>
                    <th className="num-col">{t(lang, '勝率', 'Win%')}</th>
                    <th className="num-col">{t(lang, '獨贏合理', 'Fair W')}</th>
                    <th className="num-col">{t(lang, '底線(+8.5%)', 'Floor')}</th>
                    <th className="num-col">{t(lang, '即場 W / EV', 'Live W / EV')}</th>
                    <th className="num-col">{t(lang, '位置率', 'Pla%')}</th>
                    <th className="num-col">{t(lang, '位置合理', 'Fair P')}</th>
                    <th className="num-col">{t(lang, '即場 P / EV', 'Live P / EV')}</th>
                  </tr>
                </thead>
                <tbody>
                  {stripRunners.map((r) => {
                    const fairP = r.p_place > 1e-4 ? 1 / r.p_place : null;
                    const pEv = r.place_ev ?? (r.place_odds ? r.p_place * r.place_odds : null);
                    const isBanker = r.horse_no === bankerNo;
                    const isLeg = legNos.includes(r.horse_no);
                    return (
                      <tr key={r.horse_no} onClick={() => (isBanker ? null : assignBanker(r.horse_no))}>
                        <td className="sticky-col">
                          <span className="mono" style={{ fontWeight: 700, marginRight: 5 }}>
                            #{r.horse_no}
                          </span>
                          <strong>{t(lang, r.horse_name_zh, r.horse_name)}</strong>{' '}
                          {isBanker && <span className="tag tag-amber">{t(lang, '膽', 'B')}</span>}
                          {isLeg && <span className="tag tag-sky">{t(lang, '腳', 'L')}</span>}
                          {r.tags.includes('FADED_FAV') && (
                            <span className="tag tag-coral" style={{ marginLeft: 3 }}>
                              {t(lang, '飛', 'F')}
                            </span>
                          )}
                        </td>
                        <td className="num-col text-sky">{fmtPct(r.p_final)}</td>
                        <td className="num-col">{r.fair_win_odds.toFixed(1)}</td>
                        <td className="num-col text-muted">{(r.fair_win_odds * 1.085).toFixed(1)}</td>
                        <td className="num-col">
                          <span style={{ fontWeight: 700 }}>{fmtOdds(r.tote_odds)}</span>{' '}
                          <span className={r.expected_value >= effMinEv ? 'text-emerald' : r.expected_value < 0.92 ? 'text-coral' : 'text-secondary'}>
                            ({fmtEv(r.expected_value)})
                          </span>
                        </td>
                        <td className="num-col text-emerald">{fmtPct(r.p_place)}</td>
                        <td className="num-col">{fairP ? fairP.toFixed(1) : '—'}</td>
                        <td className="num-col">
                          <span style={{ fontWeight: 700 }}>{fmtOdds(r.place_odds)}</span>{' '}
                          <span className={pEv && pEv >= 1.05 ? 'text-emerald' : pEv && pEv < 0.9 ? 'text-coral' : 'text-secondary'}>
                            ({fmtEv(pEv)})
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>

          {/* 2. Pairwise QIN / QPL / FCT Matrix */}
          <section className="panel">
            <div className="panel-header" style={{ flexWrap: 'wrap', gap: 8 }}>
              <h2 className="panel-title">
                {t(lang, '連贏 / 位置Q / 二重彩配對矩陣', 'Pairwise QIN / QPL / FCT Matrix')}
              </h2>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                <div className="seg-group">
                  {(['QIN', 'QPL', 'FCT'] as const).map((pCode) => (
                    <button
                      key={pCode}
                      type="button"
                      className={`seg-btn ${matrixPool === pCode ? 'active' : ''}`}
                      onClick={() => setMatrixPool(pCode)}
                    >
                      {pCode === 'QIN'
                        ? t(lang, '連贏 QIN', 'QIN')
                        : pCode === 'QPL'
                        ? t(lang, '位置Q QPL', 'QPL')
                        : t(lang, '二重彩 FCT', 'FCT')}
                    </button>
                  ))}
                </div>
                <div className="seg-group">
                  <button
                    type="button"
                    className={`seg-btn ${matrixMetric === 'EV' ? 'active' : ''}`}
                    onClick={() => setMatrixMetric('EV')}
                  >
                    EV
                  </button>
                  <button
                    type="button"
                    className={`seg-btn ${matrixMetric === 'ODDS' ? 'active' : ''}`}
                    onClick={() => setMatrixMetric('ODDS')}
                  >
                    {t(lang, '賠率', 'Odds')}
                  </button>
                  <button
                    type="button"
                    className={`seg-btn ${matrixMetric === 'PROB' ? 'active' : ''}`}
                    onClick={() => setMatrixMetric('PROB')}
                  >
                    {t(lang, '命中%', 'Hit%')}
                  </button>
                </div>
                <button
                  type="button"
                  className="btn"
                  style={{ padding: '3px 8px', fontSize: 11 }}
                  onClick={() => setShowAllMatrix((v) => !v)}
                >
                  {showAllMatrix ? t(lang, '前 6 匹', 'Top 6') : t(lang, `全部 ${mx.horse_nos.length} 匹`, `All ${mx.horse_nos.length}`)}
                </button>
              </div>
            </div>

            <div className="matrix-filter-bar">
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <button
                  id="matrix-min-hit-toggle"
                  type="button"
                  className={`matrix-filter-toggle ${minHitFilter ? 'active' : ''}`}
                  aria-pressed={minHitFilter}
                  onClick={() => setMinHitFilter((v) => !v)}
                >
                  <span>
                    {t(
                      lang,
                      `最低命中率過濾（${matrixPool === 'QPL' ? 'QPL ≥ 5.0%' : matrixPool === 'QIN' ? 'QIN ≥ 2.0%' : 'FCT ≥ 1.0%'}）`,
                      `Min Hit Filter (${matrixPool === 'QPL' ? 'QPL ≥ 5.0%' : matrixPool === 'QIN' ? 'QIN ≥ 2.0%' : 'FCT ≥ 1.0%'})`,
                    )}
                  </span>
                  <span className="mono" style={{ fontWeight: 700 }}>
                    {minHitFilter ? t(lang, '開啟', 'ON') : t(lang, '關閉', 'OFF')}
                  </span>
                </button>
                <span className="text-muted">
                  {minHitFilter
                    ? t(
                        lang,
                        `已隱藏 ${filteredNoiseCount} 個低命中長尾噪音高亮`,
                        `Suppressing ${filteredNoiseCount} low-hit longshot noise cells`,
                      )
                    : t(lang, '顯示全部冷配（含 <1% 低命中組合）', 'Showing all combos incl. <1% longshots')}
                </span>
              </div>

              {topMatrixPairs.length > 0 && (
                <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
                  <span className="text-muted">{t(lang, '最高 EV：', 'Top EV:')}</span>
                  {topMatrixPairs.map((p) => (
                    <button
                      key={`top-${p.rowNo}-${p.colNo}`}
                      type="button"
                      className="btn mono"
                      style={{ padding: '2px 6px', fontSize: 10.5 }}
                      onClick={() => setSelectedPair({ rowNo: p.rowNo, colNo: p.colNo })}
                    >
                      #{p.rowNo}{matrixPool === 'FCT' ? '→' : '+'}#{p.colNo}{' '}
                      <span className={p.ev >= effMinEv ? 'text-emerald' : 'text-secondary'}>
                        {p.ev.toFixed(2)}
                      </span>{' '}
                      <span className="text-muted">({(p.prob * 100).toFixed(1)}%)</span>
                    </button>
                  ))}
                </div>
              )}
            </div>

            {selectedDetail && (
              <div className="bb-pair-strip">
                <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '4px 12px', fontSize: 12 }}>
                  <strong className="mono text-sky">
                    #{selectedDetail.rowNo} {matrixPool === 'FCT' ? '→' : '+'} #{selectedDetail.colNo}
                  </strong>
                  <span>
                    {selectedDetail.rowName ? t(lang, selectedDetail.rowName.horse_name_zh, selectedDetail.rowName.horse_name) : ''}{' '}
                    {matrixPool === 'FCT' ? '→' : '+'}{' '}
                    {selectedDetail.colName ? t(lang, selectedDetail.colName.horse_name_zh, selectedDetail.colName.horse_name) : ''}
                  </span>
                  <span className="text-secondary">
                    {t(lang, '命中', 'Hit')}: <strong className="mono">{(selectedDetail.prob * 100).toFixed(2)}%</strong>
                  </span>
                  <span className="text-secondary">
                    {t(lang, '合理', 'Fair')}: <strong className="mono">{fmtOdds(selectedDetail.fairOdds)}</strong>
                  </span>
                  <span className="text-secondary">
                    {t(lang, '最低(+5%)', 'Min+5%')}: <strong className="mono">{fmtOdds(selectedDetail.minPlus5)}</strong>
                  </span>
                  <span className="text-secondary">
                    {t(lang, '即場', 'Live')}: <strong className="mono">{fmtOdds(selectedDetail.liveOdds)}</strong>
                  </span>
                  <span>
                    EV:{' '}
                    <strong className={`mono ${(selectedDetail.ev ?? 0) >= effMinEv ? 'text-emerald' : (selectedDetail.ev ?? 0) >= 1.0 ? 'text-sky' : 'text-coral'}`}>
                      {fmtEv(selectedDetail.ev)}
                    </strong>
                  </span>
                  {minHitFilter && !selectedDetail.meetsMinHit && (
                    <span className="tag tag-amber">
                      {t(
                        lang,
                        `低於命中率門檻 (${(minHitThreshold * 100).toFixed(1)}%)，預設不高亮`,
                        `Below ${(minHitThreshold * 100).toFixed(1)}% min hit gate`,
                      )}
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  className="btn btn-primary"
                  style={{ padding: '4px 10px', fontSize: 11 }}
                  onClick={() => applyPairToSlip(selectedDetail.rowNo, selectedDetail.colNo)}
                >
                  {t(lang, '加入注單', 'Add to Slip')}
                </button>
              </div>
            )}

            <div className="panel-body table-scroll">
              <table className="matrix-table">
                <thead>
                  <tr>
                    <th>#</th>
                    {visibleMatrixNos.map((no) => (
                      <th key={no}>#{no}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {matrixIndices.map((i) => {
                    const rowNo = mx.horse_nos[i];
                    return (
                      <tr key={rowNo}>
                        <th>#{rowNo}</th>
                        {matrixIndices.map((j) => {
                          const colNo = mx.horse_nos[j];
                          if (i === j) {
                            return (
                              <td key={colNo} className="matrix-cell matrix-diag">
                                —
                              </td>
                            );
                          }
                          const ev = activeEvM[i]?.[j] ?? null;
                          const od = activeOddsM[i]?.[j] ?? null;
                          const pr = activeProbM[i]?.[j] ?? 0;
                          const isSelected = selectedPair?.rowNo === rowNo && selectedPair?.colNo === colNo;
                          const failsMinHit = minHitFilter && pr < minHitThreshold;
                          let cls = 'matrix-ev-neutral';
                          if (failsMinHit) {
                            cls = 'matrix-ev-filtered';
                          } else if (ev !== null) {
                            if (ev >= 1.2) cls = 'matrix-ev-high';
                            else if (ev >= effMinEv) cls = 'matrix-ev-mid';
                            else if (ev < 0.95) cls = 'matrix-ev-low';
                          }
                          return (
                            <td
                              key={colNo}
                              className={`matrix-cell ${cls} ${isSelected ? 'bb-cell-selected' : ''}`}
                              style={{ cursor: 'pointer' }}
                              onClick={() => setSelectedPair({ rowNo, colNo })}
                              title={`#${rowNo}-${colNo} | Hit ${(pr * 100).toFixed(2)}% | Odds ${fmtOdds(od)} | EV ${fmtEv(ev)}${failsMinHit ? ' (Filtered < min hit)' : ''}`}
                            >
                              {matrixMetric === 'EV'
                                ? fmtEv(ev)
                                : matrixMetric === 'ODDS'
                                ? fmtOdds(od)
                                : `${(pr * 100).toFixed(1)}%`}
                            </td>
                          );
                        })}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>
        </div>

        {/* RIGHT COLUMN — Interactive 7-Pool Trackside Bet-Slip */}
        <aside className="panel bb-slip">
          <div className="panel-header" style={{ flexWrap: 'wrap', gap: 6 }}>
            <h2 className="panel-title">
              <Sparkles size={14} className="text-amber" />
              <span>{t(lang, '互動注單構建器', 'Trackside Bet-Slip')}</span>
              <span className="tag tag-sky">{t(lang, `配腳 ${legCount}/6`, `Legs ${legCount}/6`)}</span>
            </h2>
            <div style={{ display: 'flex', gap: 5 }}>
              {race.strategy.fade_favorite && race.deployment?.value_banker_no && bankerNo !== race.deployment.value_banker_no && (
                <button
                  type="button"
                  className="btn"
                  style={{ padding: '3px 7px', fontSize: 10.5 }}
                  onClick={() => {
                    const vb = race.deployment!.value_banker_no!;
                    setBankerNo(vb);
                    setLegNos((prev) => prev.filter((x) => x !== vb));
                  }}
                >
                  {t(lang, `轉值博膽 #${race.deployment.value_banker_no}`, `Value B #${race.deployment.value_banker_no}`)}
                </button>
              )}
              <button
                type="button"
                className="btn"
                style={{ padding: '3px 7px', fontSize: 10.5 }}
                onClick={() => {
                  setBankerNo(defaultBanker);
                  setLegNos(defaultLegs);
                }}
              >
                <RotateCcw size={11} />
                <span>{t(lang, '還原推薦', 'Reset')}</span>
              </button>
            </div>
          </div>

          <div className="panel-body" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            {/* 7-Pool Selector */}
            <div className="bb-pool-tabs" role="tablist" aria-label="Exotic pool selector">
              {POOL_ORDER.map((pc) => (
                <button
                  key={pc}
                  id={`pool-tab-${pc}`}
                  type="button"
                  role="tab"
                  aria-selected={pool === pc}
                  className={`bb-pool-btn ${pool === pc ? 'active' : ''}`}
                  onClick={() => setPool(pc)}
                >
                  {t(lang, POOL_META[pc].shortZh, pc)}
                </button>
              ))}
            </div>

            {pool === 'TCE' && (
              <div className="seg-group" style={{ width: '100%' }}>
                <button
                  type="button"
                  style={{ flex: 1 }}
                  className={`seg-btn ${tceMode === 'banker_first' ? 'active' : ''}`}
                  onClick={() => setTceMode('banker_first')}
                >
                  {t(lang, '膽拖第一名', 'Banker 1st')}
                </button>
                <button
                  type="button"
                  style={{ flex: 1 }}
                  className={`seg-btn ${tceMode === 'any_order' ? 'active' : ''}`}
                  onClick={() => setTceMode('any_order')}
                >
                  {t(lang, '膽拖任意名次', 'Banker Any Place')}
                </button>
              </div>
            )}

            {/* Live Stats Card */}
            <div className="bb-stats-box">
              <div className="bb-stat">
                <div className="bb-stat-label">{t(lang, '結構 / 注數', 'Structure')}</div>
                <div className="bb-stat-val mono">
                  1B + {legCount}L ({calc.combos})
                </div>
              </div>
              <div className="bb-stat">
                <div className="bb-stat-label">
                  {pool === 'QPL' ? t(lang, '至少中1對', 'Any-Hit%') : t(lang, '模型命中率', 'Hit Prob')}
                </div>
                <div className="bb-stat-val mono text-sky">{(calc.hitProb * 100).toFixed(2)}%</div>
              </div>
              {calc.hasLivePool ? (
                <div className="bb-stat">
                  <div className="bb-stat-label">{t(lang, '+5% 最低均賠', 'Min Avg (+5%)')}</div>
                  <div className="bb-stat-val mono text-emerald">
                    {calc.minAvgOddsPlus5 ? `${calc.minAvgOddsPlus5.toFixed(1)}x` : '—'}
                  </div>
                </div>
              ) : (
                <div className="bb-stat">
                  <div className="bb-stat-label">{t(lang, '$10 保本派彩', '$10 Break-Even')}</div>
                  <div className="bb-stat-val mono text-amber">
                    {calc.breakeven10 ? `HK$${calc.breakeven10.toLocaleString()}` : '—'}
                  </div>
                </div>
              )}
              {calc.hasLivePool ? (
                <div className="bb-stat">
                  <div className="bb-stat-label">{t(lang, '即場均賠', 'Live Avg')}</div>
                  <div className="bb-stat-val mono">
                    {calc.liveAvgOdds ? `${calc.liveAvgOdds.toFixed(1)}x` : '—'}
                  </div>
                </div>
              ) : (
                <div className="bb-stat">
                  <div className="bb-stat-label">{t(lang, '+5% 目標派彩', '+5% Target')}</div>
                  <div className="bb-stat-val mono text-emerald">
                    {calc.targetPlus5_10 ? `HK$${calc.targetPlus5_10.toLocaleString()}` : '—'}
                  </div>
                </div>
              )}
            </div>

            {!calc.hasLivePool && (
              <div className="bb-note">
                {t(
                  lang,
                  `淨派彩率 ${calc.netPayoutPct}%（馬會抽水 ${calc.takeoutPct}%）· ${pool} 不設即時組合賠率 API，以遞減 Stern 模型提供命中率與保本目標參考。`,
                  `Net payout ${calc.netPayoutPct}% (takeout ${calc.takeoutPct}%) · No live ${pool} dividend API; reference target only.`,
                )}
              </div>
            )}

            {/* Live Combo Table for QIN / QPL / FCT */}
            {calc.comboRows.length > 0 && (
              <div className="table-scroll">
                <table className="data-table bb-combo-table">
                  <thead>
                    <tr>
                      <th>{t(lang, '組合', 'Combo')}</th>
                      <th className="num-col">{t(lang, '命中', 'Hit')}</th>
                      <th className="num-col">{t(lang, '最低(+5%)', 'Min+5%')}</th>
                      <th className="num-col">{t(lang, '即場', 'Live')}</th>
                      <th className="num-col">EV</th>
                    </tr>
                  </thead>
                  <tbody>
                    {calc.comboRows.map((row) => (
                      <tr key={row.label}>
                        <td className="mono" style={{ fontWeight: 700 }}>{row.label}</td>
                        <td className="num-col">{(row.prob * 100).toFixed(1)}%</td>
                        <td className="num-col text-muted">{fmtOdds(row.minPlus5)}</td>
                        <td className="num-col" style={{ fontWeight: 700 }}>{fmtOdds(row.liveOdds)}</td>
                        <td className={`num-col ${(row.ev ?? 0) >= effMinEv ? 'text-emerald' : (row.ev ?? 0) >= 1 ? 'text-sky' : 'text-coral'}`} style={{ fontWeight: 700 }}>
                          {fmtEv(row.ev)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {/* Stake Input & HKJC Validation */}
            <div className="bb-stake-box">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                <label htmlFor="bb-total-stake" style={{ fontSize: 12, fontWeight: 700 }}>
                  {t(lang, '擬投注總額 (HK$)', 'Total Stake (HK$)')}
                </label>
                <span className="mono text-secondary" style={{ fontSize: 11 }}>
                  {calc.combos} {t(lang, '注', 'combos')} · HK${calc.unitStake.toFixed(2)}/{t(lang, '注', 'ea')}
                </span>
              </div>
              <input
                id="bb-total-stake"
                type="number"
                min={0}
                step={pool === 'QTT' ? 24 : 10}
                value={totalStake}
                onChange={(e) => setTotalStake(Number(e.target.value) || 0)}
                className="bb-stake-input mono"
              />
              <div className={`bb-valid-row ${calc.hkjcValid ? 'valid' : 'invalid'}`}>
                {calc.hkjcValid ? <CheckCircle2 size={13} /> : <ShieldAlert size={13} />}
                <span>{t(lang, calc.validationZh, calc.validationEn)}</span>
              </div>
              <button
                type="button"
                id="copy-ticket-btn"
                className="btn btn-primary"
                style={{ width: '100%', justifyContent: 'center', marginTop: 8 }}
                onClick={handleCopy}
                disabled={calc.combos === 0}
              >
                <Copy size={13} />
                <span>{t(lang, '複製注單摘要', 'Copy Ticket Summary')}</span>
              </button>
            </div>

            {/* Interactive Runner Picker */}
            <div>
              <div style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--text-secondary)', marginBottom: 6 }}>
                {t(lang, '點擊馬名設為「膽」· 按右側「+ 腳」加入/取消配腳', 'Click runner name for Banker · toggle Leg on right')}
              </div>
              <div className="bb-picker-list">
                {runnersByProb.map((r) => {
                  const isB = r.horse_no === bankerNo;
                  const isL = legNos.includes(r.horse_no);
                  return (
                    <div
                      key={r.horse_no}
                      className={`bb-picker-row ${isB ? 'is-banker' : isL ? 'is-leg' : ''}`}
                    >
                      <button
                        type="button"
                        className="bb-picker-name"
                        onClick={() => assignBanker(r.horse_no)}
                        title={t(lang, '設為主膽', 'Set as Banker')}
                      >
                        <span className={`bb-no-badge ${isB ? 'banker' : isL ? 'leg' : ''}`}>
                          {r.horse_no}
                        </span>
                        <span className="bb-name-text">{t(lang, r.horse_name_zh, r.horse_name)}</span>
                        {r.tags.includes('FADED_FAV') && (
                          <span className="tag tag-coral">{t(lang, '飛', 'F')}</span>
                        )}
                        <span className="mono text-muted" style={{ fontSize: 10.5, marginLeft: 'auto' }}>
                          {fmtOdds(r.tote_odds)} · {fmtPct(r.p_final)}
                        </span>
                      </button>
                      <button
                        type="button"
                        className={`bb-leg-toggle ${isB ? 'disabled' : isL ? 'active' : ''}`}
                        onClick={() => toggleLeg(r.horse_no)}
                        disabled={isB}
                      >
                        {isB ? t(lang, '膽', 'B') : isL ? t(lang, '配腳', 'LEG') : '+'}
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        </aside>
      </div>
    </div>
  );
};

export default BetBuilderView;
