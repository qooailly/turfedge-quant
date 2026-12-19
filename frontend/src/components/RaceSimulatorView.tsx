import React, { useEffect, useMemo, useState } from 'react';
import { Copy, Dice5, Gauge, Info, ShieldCheck, Trophy } from 'lucide-react';
import { fmtEv, fmtOdds, fmtPct, t } from '../i18n';
import { Lang, RaceData } from '../types';
import {
  PaceScenarioMode,
  runRaceSimulation,
  SIM_POOL_META,
  SIM_POOL_ORDER,
  SimOutcomePool,
  SimRuns,
} from '../utils/raceSimulator';

interface RaceSimulatorViewProps {
  race: RaceData;
  lang: Lang;
  onToast?: (msg: string, tone?: 'ok' | 'warn' | 'err') => void;
}

const PACE_MODES: Array<{ id: PaceScenarioMode; zh: string; en: string }> = [
  { id: 'auto', zh: '自動推估', en: 'Auto' },
  { id: 'slow', zh: '偏慢(利前)', en: 'Slow (Lead)' },
  { id: 'normal', zh: '正常步速', en: 'Normal' },
  { id: 'fast', zh: '偏快(利後)', en: 'Fast (Closer)' },
];

const INTENSITIES: Array<{ val: number; zh: string; en: string }> = [
  { val: 0, zh: '靜態基準 0×', en: 'Static 0×' },
  { val: 1.0, zh: '標準情景 1×', en: 'Standard 1×' },
  { val: 1.5, zh: '高波幅 1.5×', en: 'High Vol 1.5×' },
];

function formatStyleBadge(style: string): string {
  return style || '—';
}

export const RaceSimulatorView: React.FC<RaceSimulatorViewProps> = ({
  race,
  lang,
  onToast,
}) => {
  const defaultSeed = useMemo(
    () => (race.race_no * 2654435761) >>> 0,
    [race.race_no],
  );
  const [runs, setRuns] = useState<SimRuns>(10000);
  const [paceMode, setPaceMode] = useState<PaceScenarioMode>('auto');
  const [intensity, setIntensity] = useState<number>(1.0);
  const [seed, setSeed] = useState<number>(defaultSeed);
  const [outcomePool, setOutcomePool] = useState<SimOutcomePool>('TCE');

  useEffect(() => {
    setSeed((race.race_no * 2654435761) >>> 0);
  }, [race.race_no]);

  const sim = useMemo(
    () => runRaceSimulation(race, { runs, paceMode, intensity, seed }),
    [race, runs, paceMode, intensity, seed],
  );

  const runnerByNo = useMemo(() => {
    const map = new Map<number, RaceData['runners'][number]>();
    for (const r of race.runners) map.set(r.horse_no, r);
    return map;
  }, [race.runners]);

  const activeOutcomes = sim.topOutcomes[outcomePool];
  const topProbMax = activeOutcomes[0]?.prob ?? 0.01;
  const topFct = sim.topOutcomes.FCT[0];
  const topQin = sim.topOutcomes.QIN[0];
  const topQtt = sim.topOutcomes.QTT[0];
  const topFf = sim.topOutcomes.FF[0];

  const handleReroll = () => {
    setSeed((s) => ((s + 1013904223) >>> 0) || Math.floor(Math.random() * 1e9));
  };

  const handleCopySummary = () => {
    const lines = [
      `TurfEdge Quant R${race.race_no} ${t(lang, race.race_name_zh, race.race_name)} · 情景蒙地卡羅模擬`,
      `次數: ${sim.runs.toLocaleString()} | 步速模式: ${paceMode} | 波幅: ${intensity}× | 耗時: ${sim.elapsedMs}ms`,
      `步速分佈: 慢 ${Math.round(sim.paceWeights.slow * 100)}% / 正常 ${Math.round(sim.paceWeights.normal * 100)}% / 快 ${Math.round(sim.paceWeights.fast * 100)}%`,
      `最常見頭馬: #${sim.mostLikelyWinner.horse_no} ${t(lang, sim.mostLikelyWinner.horse_name_zh, sim.mostLikelyWinner.horse_name)} (${fmtPct(sim.mostLikelyWinner.winPct, 2)})`,
      `抗劇本最穩膽馬: #${sim.mostStableBanker.horse_no} ${t(lang, sim.mostStableBanker.horse_name_zh, sim.mostStableBanker.horse_name)} (最差步速前三 ${fmtPct(sim.mostStableBanker.minRegimeTop3Pct, 1)})`,
      `--- ${t(lang, SIM_POOL_META[outcomePool].zh, SIM_POOL_META[outcomePool].en)} Top 5 ---`,
      ...activeOutcomes.slice(0, 5).map(
        (row, idx) =>
          `${idx + 1}. ${row.horseNos.join(SIM_POOL_META[outcomePool].ordered ? '→' : '+')} · ${row.count.toLocaleString()}/${sim.runs.toLocaleString()} (${fmtPct(row.prob, 2)})`,
      ),
    ];
    navigator.clipboard?.writeText(lines.join('\n')).then(
      () => onToast?.(t(lang, '已複製模擬摘要', 'Simulation summary copied'), 'ok'),
      () => onToast?.(t(lang, '複製失敗，請手動選取', 'Clipboard copy failed'), 'warn'),
    );
  };

  const sep = SIM_POOL_META[outcomePool].ordered ? '→' : '+';
  const hasLiveOdds = SIM_POOL_META[outcomePool].hasLiveApi;

  return (
    <div className="sim-stack">
      {/* Control Panel */}
      <div className="panel">
        <div className="panel-body sim-controls">
          <div className="sim-ctrl-group">
            <span className="sim-ctrl-label">{t(lang, '模擬次數', 'Simulations')}</span>
            <div className="seg-group">
              <button
                id="sim-runs-10k"
                type="button"
                className={`seg-btn ${runs === 10000 ? 'active' : ''}`}
                onClick={() => setRuns(10000)}
              >
                10,000 {t(lang, '次', 'runs')}
              </button>
              <button
                id="sim-runs-100k"
                type="button"
                className={`seg-btn ${runs === 100000 ? 'active' : ''}`}
                onClick={() => setRuns(100000)}
              >
                100,000 {t(lang, '次', 'runs')}
              </button>
            </div>
          </div>

          <div className="sim-ctrl-group">
            <span className="sim-ctrl-label">{t(lang, '步速劇本', 'Pace Scenario')}</span>
            <div className="seg-group">
              {PACE_MODES.map((m) => (
                <button
                  key={m.id}
                  id={`sim-pace-${m.id}`}
                  type="button"
                  className={`seg-btn ${paceMode === m.id ? 'active' : ''}`}
                  onClick={() => setPaceMode(m.id)}
                >
                  {t(lang, m.zh, m.en)}
                </button>
              ))}
            </div>
          </div>

          <div className="sim-ctrl-group">
            <span className="sim-ctrl-label">{t(lang, '情境波幅', 'Volatility')}</span>
            <div className="seg-group">
              {INTENSITIES.map((it) => (
                <button
                  key={it.val}
                  id={`sim-vol-${String(it.val).replace('.', '_')}`}
                  type="button"
                  className={`seg-btn ${intensity === it.val ? 'active' : ''}`}
                  onClick={() => setIntensity(it.val)}
                >
                  {t(lang, it.zh, it.en)}
                </button>
              ))}
            </div>
          </div>

          <div className="sim-ctrl-actions">
            <button
              id="sim-reroll-btn"
              type="button"
              className="btn"
              onClick={handleReroll}
            >
              <Dice5 size={13} />
              <span>{t(lang, '重新抽樣', 'Reroll')}</span>
            </button>
            <button
              id="sim-copy-btn"
              type="button"
              className="btn"
              onClick={handleCopySummary}
            >
              <Copy size={13} />
              <span>{t(lang, '複製摘要', 'Copy')}</span>
            </button>
          </div>
        </div>

        <div className="sim-meta-bar">
          <span className="mono sim-meta-chip">
            <Gauge size={12} />
            {sim.runs.toLocaleString()} {t(lang, '次', 'runs')} · {sim.elapsedMs}ms
          </span>
          {sim.sectionalCoverageCount > 0 ? (
            <span className="sim-sec-badge mono">
              {t(
                lang,
                `實測分段引擎: ${sim.sectionalCoverageCount}/${sim.runners.length} 匹 (400m/200m)`,
                `Sectional Engine: ${sim.sectionalCoverageCount}/${sim.runners.length} (400m/200m)`,
              )}
            </span>
          ) : sim.historyCoverageCount > 0 ? (
            <span className="sim-hist-badge mono">
              {t(
                lang,
                `實測走位: ${sim.historyCoverageCount}/${sim.runners.length} 匹`,
                `Running Pos: ${sim.historyCoverageCount}/${sim.runners.length}`,
              )}
            </span>
          ) : null}
          <span className="sim-meta-chip">
            {t(lang, '實際步速抽樣', 'Sampled Pace')}:{' '}
            <strong className="mono">
              {t(lang, '慢', 'S')} {sim.paceTrials.slow.toLocaleString()} ({Math.round((sim.paceTrials.slow / sim.runs) * 100)}%)
              {' · '}
              {t(lang, '正', 'N')} {sim.paceTrials.normal.toLocaleString()} ({Math.round((sim.paceTrials.normal / sim.runs) * 100)}%)
              {' · '}
              {t(lang, '快', 'F')} {sim.paceTrials.fast.toLocaleString()} ({Math.round((sim.paceTrials.fast / sim.runs) * 100)}%)
            </strong>
          </span>
          <span className="sim-meta-chip muted mono">
            {t(lang, '場地移欄', 'Rail')}: {race.rail_config} · seed #{(sim.seed % 100000).toString().padStart(5, '0')}
          </span>
        </div>
      </div>

      {/* 4-Card KPI Summary */}
      <div className="sim-kpi-grid">
        <div className="panel panel-body sim-kpi-card">
          <div className="sim-kpi-head">
            <Trophy size={14} className="text-amber" />
            <span>{t(lang, '最常見頭馬', 'Most Likely Winner')}</span>
          </div>
          <div className="sim-kpi-main">
            <span className="bb-no-badge banker">{sim.mostLikelyWinner.horse_no}</span>
            <span className="sim-kpi-name">
              {t(lang, sim.mostLikelyWinner.horse_name_zh, sim.mostLikelyWinner.horse_name)}
            </span>
          </div>
          <div className="sim-kpi-sub mono">
            {t(lang, '模擬勝率', 'Sim Win')}{' '}
            <strong className="text-sky">{fmtPct(sim.mostLikelyWinner.winPct, 2)}</strong>
            {' · '}
            {t(lang, '模型', 'Model')} {fmtPct(sim.mostLikelyWinner.p_final, 2)}
          </div>
        </div>

        <div className="panel panel-body sim-kpi-card">
          <div className="sim-kpi-head">
            <ShieldCheck size={14} className="text-emerald" />
            <span>{t(lang, '抗劇本最穩膽馬', 'Most Stable Banker')}</span>
          </div>
          <div className="sim-kpi-main">
            <span className="bb-no-badge leg">{sim.mostStableBanker.horse_no}</span>
            <span className="sim-kpi-name">
              {t(lang, sim.mostStableBanker.horse_name_zh, sim.mostStableBanker.horse_name)}
            </span>
          </div>
          <div className="sim-kpi-sub mono">
            {t(lang, '最差步速前三', 'Worst-Pace T3')}{' '}
            <strong className="text-emerald">{fmtPct(sim.mostStableBanker.minRegimeTop3Pct, 1)}</strong>
            {' · '}
            {t(lang, '整體', 'All')} {fmtPct(sim.mostStableBanker.top3Pct, 1)}
          </div>
        </div>

        <div className="panel panel-body sim-kpi-card">
          <div className="sim-kpi-head">
            <span>{t(lang, '最高頻前二（二重彩 / 連贏）', 'Top Exacta / Quinella')}</span>
          </div>
          <div className="sim-kpi-main mono">
            <strong>{topFct ? topFct.horseNos.join('→') : '—'}</strong>
            <span className="text-sky sim-kpi-pct">{topFct ? fmtPct(topFct.prob, 2) : '—'}</span>
          </div>
          <div className="sim-kpi-sub mono">
            {t(lang, '連贏', 'QIN')} {topQin ? `{${topQin.horseNos.join(',')}} ${fmtPct(topQin.prob, 2)}` : '—'}
            {topQin?.liveEv != null && (
              <>
                {' · EV '}
                <strong className={topQin.liveEv >= 1 ? 'text-emerald' : 'text-coral'}>
                  {fmtEv(topQin.liveEv)}
                </strong>
              </>
            )}
          </div>
        </div>

        <div className="panel panel-body sim-kpi-card">
          <div className="sim-kpi-head">
            <span>{t(lang, '最高頻前四（四重彩 / 四連環）', 'Top Quartet / First 4')}</span>
          </div>
          <div className="sim-kpi-main mono">
            <strong>{topQtt ? topQtt.horseNos.join('→') : '—'}</strong>
            <span className="text-amber sim-kpi-pct">{topQtt ? fmtPct(topQtt.prob, 2) : '—'}</span>
          </div>
          <div className="sim-kpi-sub mono">
            {topQtt ? `${topQtt.count.toLocaleString()} / ${sim.runs.toLocaleString()}` : '—'}
            {topFf ? ` · ${t(lang, '四連環', 'FF')} {${topFf.horseNos.join(',')}} ${fmtPct(topFf.prob, 2)}` : ''}
          </div>
        </div>
      </div>

      {/* Top 10 Simulated Outcomes */}
      <div className="panel">
        <div className="panel-header sim-table-head">
          <div>
            <h3 className="panel-title">
              {t(lang, '最常出現賽果排行 Top 10', 'Top 10 Most Frequent Simulated Outcomes')}
            </h3>
            <span className="panel-subtitle">
              {t(
                lang,
                `${sim.runs.toLocaleString()} 次模擬中出現次數最高組合`,
                `Most frequent combinations across ${sim.runs.toLocaleString()} Monte Carlo trials`,
              )}
            </span>
          </div>

          <div className="sim-pool-tabs">
            {SIM_POOL_ORDER.map((pk) => (
              <button
                key={pk}
                id={`sim-pool-${pk}`}
                type="button"
                className={`sim-pool-btn ${outcomePool === pk ? 'active' : ''}`}
                onClick={() => setOutcomePool(pk)}
              >
                {t(lang, SIM_POOL_META[pk].zh, SIM_POOL_META[pk].en)}
              </button>
            ))}
          </div>
        </div>

        <div className="table-wrap">
          <table className="data-table sim-table">
            <thead>
              <tr>
                <th style={{ width: 52 }}>#</th>
                <th>{t(lang, '組合（馬號＋馬名）', 'Combination')}</th>
                <th className="num">{t(lang, '命中次數', 'Hits')}</th>
                <th style={{ minWidth: 180 }}>{t(lang, '出現率', 'Probability')}</th>
                <th className="num">{t(lang, '模擬合理賠率', 'Sim Fair Odds')}</th>
                <th className="num">{t(lang, '即場賠率 / EV', 'Live Odds / EV')}</th>
              </tr>
            </thead>
            <tbody>
              {activeOutcomes.map((row, idx) => {
                const widthPct = Math.max(2, (row.prob / Math.max(topProbMax, 1e-6)) * 100);
                return (
                  <tr key={row.horseNos.join('-')}>
                    <td className="mono muted">{idx + 1}</td>
                    <td>
                      <div className="sim-combo-wrap">
                        {row.horseNos.map((hno, pos) => {
                          const rn = runnerByNo.get(hno);
                          return (
                            <React.Fragment key={`${hno}-${pos}`}>
                              {pos > 0 && <span className="sim-combo-sep">{sep}</span>}
                              <span className="horse-pill">
                                <strong className="mono">{hno}</strong>
                                <span>{rn ? t(lang, rn.horse_name_zh, rn.horse_name) : ''}</span>
                              </span>
                            </React.Fragment>
                          );
                        })}
                      </div>
                    </td>
                    <td className="num mono">
                      {row.count.toLocaleString()}
                      <span className="muted"> / {sim.runs.toLocaleString()}</span>
                    </td>
                    <td>
                      <div className="sim-prob-cell">
                        <div className="sim-bar-track">
                          <div className="sim-bar-fill" style={{ width: `${widthPct}%` }} />
                        </div>
                        <span className="mono sim-prob-val">{fmtPct(row.prob, 2)}</span>
                      </div>
                    </td>
                    <td className="num mono">{fmtOdds(row.fairOdds)}</td>
                    <td className="num mono">
                      {hasLiveOdds ? (
                        row.liveOdds != null ? (
                          <>
                            <span>{fmtOdds(row.liveOdds)}</span>{' '}
                            {row.liveEv != null && (
                              <span className={row.liveEv >= 1 ? 'text-emerald' : 'text-coral'}>
                                ({fmtEv(row.liveEv)})
                              </span>
                            )}
                          </>
                        ) : (
                          <span className="muted">—</span>
                        )
                      ) : (
                        <span className="muted sim-no-api">
                          {t(lang, '無逐組實盤 API', 'No live combo API')}
                        </span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        <div className="sim-callout">
          <Info size={14} className="text-sky" />
          <span>
            {t(
              lang,
              '提示：一場 14 匹馬有 2,184 種三重彩排列同 24,024 種四重彩排列，單一最常見順序通常只佔 0.3%–2%。只行 100 次會被隨機噪音主導；改行 10,000 至 100,000 次先能穩定比較邊個組合出現率最高。',
              'Note: A 14-runner race has 2,184 Tierce and 24,024 Quartet permutations, so even the single most likely order occurs ~0.3%–2% of the time. 100 runs are dominated by noise; 10,000–100,000 runs stabilize the ranking.',
            )}
          </span>
        </div>
      </div>

      {/* Finishing Position & Pace Sensitivity Table */}
      <div className="panel">
        <div className="panel-header">
          <div>
            <h3 className="panel-title">
              {t(lang, '各馬名次分佈與快慢步速敏感度', 'Finishing Distribution & Pace Sensitivity')}
            </h3>
            <span className="panel-subtitle">
              {t(
                lang,
                '按模擬勝率排序；橫條由左至右為 第1名（藍）/ 第2名（綠）/ 第3名（琥珀）/ 第4名（灰）',
                'Sorted by simulated win %; stacked bar shows 1st (sky) / 2nd (emerald) / 3rd (amber) / 4th (slate)',
              )}
            </span>
          </div>
        </div>

        <div className="table-wrap">
          <table className="data-table sim-table">
            <thead>
              <tr>
                <th>{t(lang, '馬匹（檔位 / 跑法 / 實測走位）', 'Runner (Draw / Style / Run Pos)')}</th>
                <th className="num">{t(lang, '末段 400m', 'Final 400m')}</th>
                <th className="num">{t(lang, '1st 勝率', '1st')}</th>
                <th className="num">2nd</th>
                <th className="num">3rd</th>
                <th className="num">4th</th>
                <th style={{ minWidth: 160 }}>{t(lang, '前 3 率 & 分佈條', 'Top 3 & Distribution')}</th>
                <th className="num">{t(lang, '慢步速', 'Slow')}</th>
                <th className="num">{t(lang, '正常', 'Normal')}</th>
                <th className="num">{t(lang, '快步速', 'Fast')}</th>
                <th className="num">{t(lang, '波幅 σ', 'Vol σ')}</th>
              </tr>
            </thead>
            <tbody>
              {sim.runners.map((rn) => {
                const volClass =
                  rn.sigma >= 0.30 ? 'high' : rn.sigma >= 0.18 ? 'med' : 'low';
                return (
                  <tr key={rn.horse_no}>
                    <td>
                      <div className="sim-runner-cell">
                        <span className="bb-no-badge">{rn.horse_no}</span>
                        <div className="sim-runner-info">
                          <span className="sim-runner-name">
                            {t(lang, rn.horse_name_zh, rn.horse_name)}
                          </span>
                          <span className="sim-runner-meta mono">
                            D{rn.draw} · {formatStyleBadge(rn.running_style)}{' '}
                            {rn.styleSource === 'HKJC_HISTORY' && (
                              <span className="sim-src-pill">{t(lang, '實測', 'Real')}</span>
                            )}{' '}
                            · {fmtOdds(rn.tote_odds)}
                          </span>
                          {rn.recentPositions && (
                            <span className="sim-runner-meta mono muted">
                              {rn.recentPositions}
                            </span>
                          )}
                        </div>
                      </div>
                    </td>
                    <td className="num mono" style={{ whiteSpace: 'nowrap' }}>
                      {rn.avgFinal400m != null ? (
                        <>
                          <div>{rn.avgFinal400m.toFixed(2)}s</div>
                          {rn.avgFinal400mVsField != null && (
                            <div
                              className={rn.avgFinal400mVsField >= 0 ? 'text-emerald' : 'text-coral'}
                              style={{ fontSize: 10 }}
                            >
                              {rn.avgFinal400mVsField >= 0 ? `+${rn.avgFinal400mVsField.toFixed(2)}` : rn.avgFinal400mVsField.toFixed(2)}s
                            </div>
                          )}
                        </>
                      ) : (
                        <span className="muted">—</span>
                      )}
                    </td>
                    <td className="num mono text-sky"><strong>{fmtPct(rn.winPct, 1)}</strong></td>
                    <td className="num mono">{fmtPct(rn.secondPct, 1)}</td>
                    <td className="num mono">{fmtPct(rn.thirdPct, 1)}</td>
                    <td className="num mono muted">{fmtPct(rn.fourthPct, 1)}</td>
                    <td>
                      <div className="sim-pos-cell">
                        <div className="sim-pos-bar">
                          <div
                            className="sim-seg-1"
                            style={{ width: `${Math.min(100, rn.winPct * 100)}%` }}
                            title={`1st ${fmtPct(rn.winPct, 1)}`}
                          />
                          <div
                            className="sim-seg-2"
                            style={{ width: `${Math.min(100, rn.secondPct * 100)}%` }}
                            title={`2nd ${fmtPct(rn.secondPct, 1)}`}
                          />
                          <div
                            className="sim-seg-3"
                            style={{ width: `${Math.min(100, rn.thirdPct * 100)}%` }}
                            title={`3rd ${fmtPct(rn.thirdPct, 1)}`}
                          />
                          <div
                            className="sim-seg-4"
                            style={{ width: `${Math.min(100, rn.fourthPct * 100)}%` }}
                            title={`4th ${fmtPct(rn.fourthPct, 1)}`}
                          />
                        </div>
                        <span className="mono sim-top3-val">{fmtPct(rn.top3Pct, 1)}</span>
                      </div>
                    </td>
                    <td className="num mono">
                      {sim.paceTrials.slow > 0 ? fmtPct(rn.slowWinPct, 1) : '—'}
                    </td>
                    <td className="num mono">
                      {sim.paceTrials.normal > 0 ? fmtPct(rn.normalWinPct, 1) : '—'}
                    </td>
                    <td className="num mono">
                      {sim.paceTrials.fast > 0 ? fmtPct(rn.fastWinPct, 1) : '—'}
                    </td>
                    <td className="num">
                      <span className={`sim-vol-badge ${volClass}`}>
                        {t(lang, rn.volLabelZh, rn.volLabelEn)}
                        <span className="mono"> {rn.sigma.toFixed(2)}</span>
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* Honest Methodology Footer */}
      <div className="panel panel-body sim-footer">
        <strong>{t(lang, '方法與數據誠實說明', 'Methodology & Data Disclosure')}：</strong>
        {sim.sectionalCoverageCount > 0
          ? t(
              lang,
              `已接入本場 ${sim.historyCoverageCount}/${sim.runners.length} 匹 HKJC 實測沿途走位及 ${sim.sectionalCoverageCount}/${sim.runners.length} 匹 400m/200m 官方分段時間（由背景 Cron 預先抓入 D1）。模擬器以早段實測位置係數與末段 400m/200m 衝刺／衰減速度驅動快慢步速物理權重；新馬或未有往績馬匹會保留較高波幅 σ 並以排位表推估跑法。`,
              `Active sectional physics: ${sim.historyCoverageCount}/${sim.runners.length} runners have real HKJC running positions and ${sim.sectionalCoverageCount}/${sim.runners.length} have official 400m/200m sectionals synced into D1. Pace regime sensitivity is driven by measured early position and closing/fatigue splits; debutants without history retain higher σ and RaceCard-estimated style.`,
            )
          : t(
              lang,
              '本模擬器於瀏覽器本地以 Gumbel-Max 情景蒙地卡羅運算（零後端延遲），底層基礎實力來自現行 HKJC 官方排位表與即時賠率之兩階段融合機率（p_final），再疊加隨機步速劇本、移欄偏差擺動與馬匹不確定度方差 σ（新馬、久休、體重劇變方差較高）。注意：本場進階分段數據正等待背景 Cron 同步至 D1，暫以排位欄位推估跑法。',
              'Runs client-side via Scenario Monte Carlo (Gumbel-Max) over fused two-stage p_final with stochastic pace regimes, rail bias swings, and runner variance σ. Advanced HKJC sectional data for this race is pending background Cron sync into D1; running style currently falls back to RaceCard estimates.',
            )}
      </div>
    </div>
  );
};
