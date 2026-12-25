import React, { useEffect, useState } from 'react';
import { Loader2, Trophy } from 'lucide-react';
import { fetchBacktest, fetchResultsArchive } from '../api';
import { fmtHkd, t } from '../i18n';
import { BacktestResponse, Lang, MeetingResponse, ResultsArchiveResponse } from '../types';

interface BacktestCalibrationProps {
  lang: Lang;
  meeting?: MeetingResponse | null;
  onOpenHistoryRace?: (meetingDate: string, venue: string, raceNo: number) => void;
}

const EquityChart: React.FC<{ data: BacktestResponse['equity_curve']; lang: Lang }> = ({ data, lang }) => {
  if (!data.length) return null;
  const w = 540;
  const h = 230;
  const padL = 54;
  const padR = 16;
  const padT = 18;
  const padB = 30;

  const vals = data.flatMap((d) => [d.turfedge_pnl, d.trad_pnl, 0]);
  const minV = Math.min(...vals);
  const maxV = Math.max(...vals);
  const span = Math.max(maxV - minV, 100);

  const xOf = (i: number) => padL + (i / Math.max(data.length - 1, 1)) * (w - padL - padR);
  const yOf = (v: number) => padT + ((maxV - v) / span) * (h - padT - padB);

  const tePts = data.map((d, i) => `${xOf(i).toFixed(1)},${yOf(d.turfedge_pnl).toFixed(1)}`).join(' ');
  const trPts = data.map((d, i) => `${xOf(i).toFixed(1)},${yOf(d.trad_pnl).toFixed(1)}`).join(' ');
  const zeroY = yOf(0);

  return (
    <svg viewBox={`0 0 ${w} ${h}`} className="svg-chart" role="img" aria-label="Cumulative PnL Curve">
      {[0, 0.25, 0.5, 0.75, 1].map((f) => {
        const y = padT + f * (h - padT - padB);
        const v = maxV - f * span;
        return (
          <g key={f}>
            <line x1={padL} y1={y} x2={w - padR} y2={y} stroke="var(--border-subtle)" strokeWidth="1" />
            <text x={padL - 6} y={y + 3} textAnchor="end" fontSize="9.5" fill="var(--text-muted)" className="mono">
              {fmtHkd(v)}
            </text>
          </g>
        );
      })}
      <line x1={padL} y1={zeroY} x2={w - padR} y2={zeroY} stroke="var(--border-strong)" strokeWidth="1" strokeDasharray="3 3" />
      <polyline fill="none" stroke="var(--accent-emerald)" strokeWidth="2.4" points={tePts} />
      <polyline fill="none" stroke="var(--accent-coral)" strokeWidth="2" strokeDasharray="5 3" points={trPts} />
      {[0, Math.floor(data.length / 2), data.length - 1].map((idx) => (
        <text
          key={idx}
          x={xOf(idx)}
          y={h - 8}
          textAnchor={idx === 0 ? 'start' : idx === data.length - 1 ? 'end' : 'middle'}
          fontSize="9.5"
          fill="var(--text-muted)"
          className="mono"
        >
          #{data[idx].race_idx} ({data[idx].race_date.slice(0, 7)})
        </text>
      ))}
    </svg>
  );
};

const CalibrationChart: React.FC<{ data: BacktestResponse['calibration_curve']; lang: Lang }> = ({ data, lang }) => {
  if (!data.length) return null;
  const w = 540;
  const h = 230;
  const padL = 44;
  const padR = 16;
  const padT = 18;
  const padB = 30;
  const maxP = 0.52;

  const xOf = (v: number) => padL + (v / maxP) * (w - padL - padR);
  const yOf = (v: number) => padT + ((maxP - v) / maxP) * (h - padT - padB);

  const pubPts = data.map((d) => `${xOf(d.pred).toFixed(1)},${yOf(d.pub_actual).toFixed(1)}`).join(' ');
  const finPts = data.map((d) => `${xOf(d.pred).toFixed(1)},${yOf(d.final_actual).toFixed(1)}`).join(' ');

  return (
    <svg viewBox={`0 0 ${w} ${h}`} className="svg-chart" role="img" aria-label="Calibration Reliability Curve">
      {[0, 0.1, 0.2, 0.3, 0.4, 0.5].map((p) => (
        <g key={p}>
          <line x1={padL} y1={yOf(p)} x2={w - padR} y2={yOf(p)} stroke="var(--border-subtle)" strokeWidth="1" />
          <text x={padL - 6} y={yOf(p) + 3} textAnchor="end" fontSize="9.5" fill="var(--text-muted)" className="mono">
            {(p * 100).toFixed(0)}%
          </text>
          <text x={xOf(p)} y={h - 8} textAnchor="middle" fontSize="9.5" fill="var(--text-muted)" className="mono">
            {(p * 100).toFixed(0)}%
          </text>
        </g>
      ))}
      <line x1={xOf(0)} y1={yOf(0)} x2={xOf(maxP)} y2={yOf(maxP)} stroke="var(--border-strong)" strokeWidth="1.2" strokeDasharray="4 4" />
      <polyline fill="none" stroke="var(--accent-amber)" strokeWidth="2" strokeDasharray="4 2" points={pubPts} />
      <polyline fill="none" stroke="var(--accent-sky)" strokeWidth="2.4" points={finPts} />
      {data.map((d) => (
        <g key={d.pred}>
          <circle cx={xOf(d.pred)} cy={yOf(d.pub_actual)} r="2.8" fill="var(--accent-amber)" />
          <circle cx={xOf(d.pred)} cy={yOf(d.final_actual)} r="3" fill="var(--accent-sky)" />
        </g>
      ))}
    </svg>
  );
};

export const BacktestCalibration: React.FC<BacktestCalibrationProps> = ({
  lang,
  meeting,
  onOpenHistoryRace,
}) => {
  const [data, setData] = useState<BacktestResponse | null>(null);
  const [archive, setArchive] = useState<ResultsArchiveResponse | null>(null);
  const [meetingFilter, setMeetingFilter] = useState<string>('ALL');
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    fetchBacktest()
      .then(setData)
      .catch((e) => setErr(String(e)));
    fetchResultsArchive()
      .then(setArchive)
      .catch(() => {});
  }, []);

  if (err) return <div className="panel panel-body text-coral">{err}</div>;
  if (!data) {
    return (
      <div className="panel loading-panel">
        <Loader2 size={20} className="spin" />
        <span>{t(lang, '載入 240 場向前滾動回測數據…', 'Loading 240-race walk-forward audit…')}</span>
      </div>
    );
  }

  const k = data.kpis;
  const ak = archive?.kpis;
  const archiveMeetingOptions = Array.from(
    new Map(
      (archive?.races ?? []).map((r) => [
        `${r.meeting_date}|${r.venue}`,
        { meeting_date: r.meeting_date, venue: r.venue },
      ]),
    ).values(),
  ).sort((a, b) => b.meeting_date.localeCompare(a.meeting_date));
  const visibleArchiveRaces = (archive?.races ?? []).filter((r) =>
    meetingFilter === 'ALL' ? true : `${r.meeting_date}|${r.venue}` === meetingFilter,
  );
  const focus3AuditRaces = (meeting?.races ?? []).filter(
    (r) => r.six_d_summary && r.six_d_summary.focus3_winner_hit !== null,
  );
  const focus3Hits = focus3AuditRaces.filter((r) => r.six_d_summary?.focus3_winner_hit).length;
  const focus3Total = focus3AuditRaces.length;
  const focus3Pct = focus3Total > 0 ? (focus3Hits / focus3Total) * 100 : 0;
  const meetingRaceByNo = new Map((meeting?.races ?? []).map((r) => [r.race_no, r]));
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {/* Real Permanently Archived Official Results & Feedback Calibration */}
      <section className="panel archive-panel">
        <div className="panel-header" style={{ flexWrap: 'wrap', gap: 8 }}>
          <h2 className="panel-title">
            <Trophy size={14} className="text-emerald" />
            <span>
              {t(
                lang,
                '真實實戰歸檔與模型校準（與「帳本」同一數據源）',
                'Permanent Live Results Archive & Feedback Calibration',
              )}
            </span>
            <span className="tag tag-emerald">
              {t(lang, '真實實戰紀錄', 'REAL LIVE DATA')}
            </span>
            <span className="tag tag-sky">
              {archive ? `${archive.total_archived_races} ${t(lang, '場已歸檔', 'archived')}` : '0'}
            </span>
            {archive && archive.total_meetings > 0 && (
              <span className="tag tag-muted">
                {archive.total_meetings} {t(lang, '個賽日', 'meetings')}
              </span>
            )}
          </h2>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            {archiveMeetingOptions.length > 0 && (
              <select
                id="backtest-meeting-filter"
                className="meeting-select mono"
                value={meetingFilter}
                onChange={(e) => setMeetingFilter(e.target.value)}
              >
                <option value="ALL">{t(lang, '全部賽日', 'All Meetings')}</option>
                {archiveMeetingOptions.map((m) => (
                  <option key={`${m.meeting_date}|${m.venue}`} value={`${m.meeting_date}|${m.venue}`}>
                    {m.meeting_date} {m.venue}
                  </option>
                ))}
              </select>
            )}
            <div style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
              {t(
                lang,
                '官方名次／派彩／走位／分段永久保存於 D1，並同步至「帳本」。',
                'Persisted in D1 and synced with the unified Ledger tab.',
              )}
            </div>
          </div>
        </div>
        <div className="panel-body">
          {!archive || archive.total_archived_races === 0 ? (
            <div style={{ fontSize: 12.5, color: 'var(--text-secondary)', padding: '6px 0' }}>
              {t(
                lang,
                '暫未有實戰完場歸檔紀錄；每場開跑前 3–5 分鐘自動鎖定膽腳，完場後約 4 分鐘會自動寫入官方賽果與派彩。',
                'No live archived results yet. Races auto-lock at T-5m~T-3m and archive official results ~4m after post time.',
              )}
            </div>
          ) : (
            <>
              <div className="kpi-grid" style={{ marginBottom: 14 }}>
                <div className="kpi-card">
                  <div className="kpi-label">{t(lang, '實戰膽馬勝率 / 上名率', 'Banker Win / Place %')}</div>
                  <div className="kpi-val text-emerald">
                    {ak?.banker_win_pct.toFixed(1)}%{' '}
                    <span className="text-sky" style={{ fontSize: 15 }}>
                      / {ak?.banker_place_pct.toFixed(1)}%
                    </span>
                  </div>
                  <div className="kpi-sub">
                    {t(lang, `臨場鎖定 ${archive.pre_race_locked_races}/${archive.total_archived_races} 場`, `Locked ${archive.pre_race_locked_races}/${archive.total_archived_races} pre-race`)}
                  </div>
                </div>
                <div className="kpi-card">
                  <div className="kpi-label">{t(lang, '實戰 1膽4腳 連贏 ROI', 'Live 1B+4L QIN ROI')}</div>
                  <div className={`kpi-val ${(ak?.qin_roi_pct ?? 0) >= 0 ? 'text-emerald' : 'text-coral'}`}>
                    {(ak?.qin_roi_pct ?? 0) >= 0 ? '+' : ''}
                    {ak?.qin_roi_pct.toFixed(1)}%
                  </div>
                  <div className="kpi-sub">
                    {t(lang, `中 ${ak?.qin_hits} 次 · 派彩 $${ak?.qin_return_hkd.toFixed(0)} / 本 $${ak?.qin_stake_hkd}`, `Hits ${ak?.qin_hits} · Ret $${ak?.qin_return_hkd.toFixed(0)} / Cost $${ak?.qin_stake_hkd}`)}
                  </div>
                </div>
                <div className="kpi-card">
                  <div className="kpi-label">{t(lang, '實戰 1膽4腳 位置Q ROI', 'Live 1B+4L QPL ROI')}</div>
                  <div className={`kpi-val ${(ak?.qpl_roi_pct ?? 0) >= 0 ? 'text-emerald' : 'text-coral'}`}>
                    {(ak?.qpl_roi_pct ?? 0) >= 0 ? '+' : ''}
                    {ak?.qpl_roi_pct.toFixed(1)}%
                  </div>
                  <div className="kpi-sub">
                    {t(lang, `中 ${ak?.qpl_hits} 對 · 派彩 $${ak?.qpl_return_hkd.toFixed(0)} / 本 $${ak?.qpl_stake_hkd}`, `Hits ${ak?.qpl_hits} · Ret $${ak?.qpl_return_hkd.toFixed(0)} / Cost $${ak?.qpl_stake_hkd}`)}
                  </div>
                </div>
                <div className="kpi-card">
                  <div className="kpi-label">{t(lang, '實戰 1膽4腳 單T ROI', 'Live 1B+4L TRI ROI')}</div>
                  <div className={`kpi-val ${(ak?.tri_roi_pct ?? 0) >= 0 ? 'text-emerald' : 'text-coral'}`}>
                    {(ak?.tri_roi_pct ?? 0) >= 0 ? '+' : ''}
                    {ak?.tri_roi_pct.toFixed(1)}%
                  </div>
                  <div className="kpi-sub">
                    {t(lang, `中 ${ak?.tri_hits} 次 · 派彩 $${ak?.tri_return_hkd.toFixed(0)} / 本 $${ak?.tri_stake_hkd}`, `Hits ${ak?.tri_hits} · Ret $${ak?.tri_return_hkd.toFixed(0)} / Cost $${ak?.tri_stake_hkd}`)}
                  </div>
                </div>
                <div className="kpi-card">
                  <div className="kpi-label">{t(lang, '實戰 Log-Loss (模型 vs 公眾)', 'Live Log-Loss (Final vs Pub)')}</div>
                  <div className="kpi-val text-sky" style={{ fontSize: 18 }}>
                    {ak?.final_logloss !== null && ak?.final_logloss !== undefined ? ak.final_logloss.toFixed(3) : '—'}{' '}
                    <span className="text-muted" style={{ fontSize: 13 }}>
                      vs {ak?.pub_logloss !== null && ak?.pub_logloss !== undefined ? ak.pub_logloss.toFixed(3) : '—'}
                    </span>
                  </div>
                  <div className="kpi-sub">
                    Brier {ak?.final_brier !== null && ak?.final_brier !== undefined ? ak.final_brier.toFixed(3) : '—'}
                  </div>
                </div>
                {focus3Total > 0 && (
                  <div className="kpi-card">
                    <div className="kpi-label">{t(lang, 'Focus3 盲評頭馬覆蓋', 'Focus3 Blind Winner Cover')}</div>
                    <div className="kpi-val text-amber">
                      {focus3Hits}/{focus3Total}{' '}
                      <span className="text-sky" style={{ fontSize: 15 }}>
                        ({focus3Pct.toFixed(0)}%)
                      </span>
                    </div>
                    <div className="kpi-sub">
                      {t(lang, 'Cover ≠ 兌現 · 只供審計', 'Cover ≠ Cash · Audit Only')}
                    </div>
                  </div>
                )}
              </div>

              <div className="table-scroll">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>{t(lang, '賽日 / 場次', 'Date / Race')}</th>
                      <th>{t(lang, '路程 / 跑道', 'Course')}</th>
                      <th>{t(lang, '鎖定膽 / 4腳', 'Locked Banker / Legs')}</th>
                      <th>{t(lang, '官方前四', 'Official Top-4')}</th>
                      <th>{t(lang, '主要派彩 ($10)', 'Dividends ($10)')}</th>
                      <th>{t(lang, '命中檢核', 'Hit Check')}</th>
                      <th>{t(lang, '詳情', 'Open')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visibleArchiveRaces.map((rc) => {
                      const matchedRace =
                        meeting && meeting.meeting_date === rc.meeting_date
                          ? meetingRaceByNo.get(rc.race_no)
                          : undefined;
                      const sdSum = matchedRace?.six_d_summary;
                      return (
                        <tr key={`${rc.meeting_date}-${rc.venue}-${rc.race_no}`}>
                          <td>
                            <div className="mono" style={{ fontWeight: 700 }}>
                              {rc.meeting_date} · {rc.venue} R{rc.race_no}
                            </div>
                            <div style={{ fontSize: 11, color: 'var(--text-secondary)' }}>{rc.race_name_zh}</div>
                          </td>
                          <td className="mono" style={{ fontSize: 11.5 }}>
                            {rc.distance}m {rc.surface === 'AWT' ? 'AWT' : rc.rail_config}
                            <div>
                              {rc.sectional_synced ? (
                                <span className="tag tag-emerald">{t(lang, '分段已入庫', 'Sec OK')}</span>
                              ) : (
                                <span className="tag tag-muted">{t(lang, '待分段', 'Sec Wait')}</span>
                              )}
                            </div>
                          </td>
                          <td>
                            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, alignItems: 'center' }}>
                              <span className="tag tag-amber">
                                {t(lang, '膽', 'B')} #{rc.banker_no ?? '—'} {rc.banker_name_zh}
                                {rc.banker_odds ? ` (${rc.banker_odds.toFixed(1)})` : ''}
                              </span>
                              {rc.has_pre_race_lock ? (
                                <span className="tag tag-sky">{t(lang, '臨場鎖', 'T-3m')}</span>
                              ) : (
                                <span className="tag tag-muted">{t(lang, '完場估', 'Est')}</span>
                              )}
                            </div>
                            <div className="mono text-muted" style={{ fontSize: 10.5, marginTop: 2 }}>
                              {t(lang, '腳', 'Legs')}: {rc.legs.map((n) => `#${n}`).join(' / ')}
                            </div>
                          </td>
                          <td className="mono" style={{ fontWeight: 700, fontSize: 13 }}>
                            {rc.top4.join(' - ')}
                            {rc.winner_draw !== null && (
                              <div className="text-muted" style={{ fontSize: 10.5, fontWeight: 400 }}>
                                {t(lang, `頭馬 ${rc.winner_draw} 檔`, `Draw ${rc.winner_draw}`)}
                              </div>
                            )}
                          </td>
                          <td className="mono" style={{ fontSize: 11 }}>
                            <div>WIN ${rc.win_div ?? '—'} · QIN ${rc.qin_div ?? '—'}</div>
                            <div className="text-muted">TRI ${rc.tri_div ?? '—'} · QTT ${rc.qtt_div ?? '—'}</div>
                          </td>
                          <td>
                            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                              {rc.banker_won && <span className="tag tag-amber">{t(lang, '中獨贏', 'WIN')}</span>}
                              {!rc.banker_won && rc.banker_placed && <span className="tag tag-sky">{t(lang, '入三甲', 'PLA')}</span>}
                              {rc.qin_1b4l_hit && <span className="tag tag-emerald">{t(lang, `中連贏 $${rc.qin_1b4l_return}`, `QIN $${rc.qin_1b4l_return}`)}</span>}
                              {rc.qpl_1b4l_hits > 0 && <span className="tag tag-emerald">{t(lang, `中PQ×${rc.qpl_1b4l_hits} $${rc.qpl_1b4l_return}`, `QPL×${rc.qpl_1b4l_hits}`)}</span>}
                              {rc.tri_1b4l_hit && <span className="tag tag-amber">{t(lang, `中單T $${rc.tri_1b4l_return}`, `TRI $${rc.tri_1b4l_return}`)}</span>}
                              {!rc.banker_placed && !rc.qin_1b4l_hit && rc.qpl_1b4l_hits === 0 && !rc.tri_1b4l_hit && (
                                <span className="tag tag-muted">{t(lang, '未中', 'Miss')}</span>
                              )}
                            </div>
                            {sdSum && (
                              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 4 }}>
                                <span className={`tag ${sdSum.focus3_winner_hit ? 'tag-emerald' : 'tag-muted'}`}>
                                  Focus3 {sdSum.focus3_nos.map((n) => `#${n}`).join('/')}
                                </span>
                                {sdSum.structure_hole_zh && (
                                  <span className="tag tag-coral">{sdSum.structure_hole_zh}</span>
                                )}
                              </div>
                            )}
                          </td>
                          <td>
                            {onOpenHistoryRace && (
                              <button
                                type="button"
                                className="btn"
                                style={{ padding: '2px 7px', fontSize: 10.5 }}
                                onClick={() => onOpenHistoryRace(rc.meeting_date, rc.venue, rc.race_no)}
                              >
                                {t(lang, '查看', 'View')}
                              </button>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>
      </section>

      <div>
        <div style={{ marginBottom: 12, fontSize: 12, color: 'var(--text-secondary)' }}>
          <strong style={{ color: 'var(--text-primary)' }}>
            {t(lang, '模擬歷史示範集（240 場合成樣本外基準 · 非真實派彩）', 'Simulated Historical Demo Set (240-Race Synthetic Baseline)')}
          </strong>{' '}
          · {data.total_races} {t(lang, '場', 'races')} · {data.seasons}
          <span className="tag tag-amber" style={{ marginLeft: 8 }}>
            {t(lang, '模擬歷史示範集', 'Simulated Benchmark Dataset')}
          </span>
        </div>

      <div className="kpi-grid">
        <div className="kpi-card">
          <div className="kpi-label">{t(lang, 'Log-Loss (越低越準)', 'Log-Loss (Lower = Better)')}</div>
          <div className="kpi-val text-sky">{k.final_logloss.toFixed(4)}</div>
          <div className="kpi-sub">
            {t(lang, `純彩池 ${k.pub_logloss.toFixed(4)} (${k.logloss_delta.toFixed(4)})`, `Public ${k.pub_logloss.toFixed(4)} (${k.logloss_delta.toFixed(4)})`)}
          </div>
        </div>

        <div className="kpi-card">
          <div className="kpi-label">Brier Score</div>
          <div className="kpi-val">{k.final_brier.toFixed(4)}</div>
          <div className="kpi-sub">{t(lang, `純彩池 ${k.pub_brier.toFixed(4)}`, `Public ${k.pub_brier.toFixed(4)}`)}</div>
        </div>

        <div className="kpi-card">
          <div className="kpi-label">{t(lang, 'TurfEdge 累計 ROI', 'TurfEdge ROI')}</div>
          <div className={`kpi-val ${k.turfedge_roi_pct >= 0 ? 'text-emerald' : 'text-coral'}`}>
            {k.turfedge_roi_pct >= 0 ? '+' : ''}
            {k.turfedge_roi_pct.toFixed(2)}%
          </div>
          <div className="kpi-sub">
            {t(lang, `淨盈虧 ${fmtHkd(k.turfedge_pnl_hkd)} · 跳過 ${k.passed_pct}% 場次`, `P&L ${fmtHkd(k.turfedge_pnl_hkd)} · Passed ${k.passed_pct}%`)}
          </div>
        </div>

        <div className="kpi-card">
          <div className="kpi-label">{t(lang, '傳統大熱 1B+4L ROI', 'Trad. Fav 1B+4L ROI')}</div>
          <div className="kpi-val text-coral">{k.trad_roi_pct.toFixed(2)}%</div>
          <div className="kpi-sub">{t(lang, `淨盈虧 ${fmtHkd(k.trad_pnl_hkd)}`, `P&L ${fmtHkd(k.trad_pnl_hkd)}`)}</div>
        </div>

        <div className="kpi-card">
          <div className="kpi-label">{t(lang, '最大回撤 (Max DD)', 'Max Drawdown')}</div>
          <div className="kpi-val text-amber">{fmtHkd(k.turfedge_max_drawdown_hkd)}</div>
          <div className="kpi-sub">{t(lang, `傳統大熱 ${fmtHkd(k.trad_max_drawdown_hkd)}`, `Trad. Fav ${fmtHkd(k.trad_max_drawdown_hkd)}`)}</div>
        </div>

        <div className="kpi-card">
          <div className="kpi-label">{t(lang, '飛大熱場次 ROI', 'Fade-Fav ROI')}</div>
          <div className={`kpi-val ${k.fade_fav_roi_pct >= 0 ? 'text-emerald' : 'text-coral'}`}>
            {k.fade_fav_roi_pct >= 0 ? '+' : ''}
            {k.fade_fav_roi_pct.toFixed(2)}%
          </div>
          <div className="kpi-sub">{k.fade_fav_races} {t(lang, '場觸發飛大熱', 'races faded')}</div>
        </div>
      </div>

      <div className="charts-two-col">
        <section className="panel">
          <div className="panel-header">
            <h2 className="panel-title">{t(lang, '累計盈虧曲線對比 (HK$)', 'Cumulative P&L Comparison (HK$)')}</h2>
            <div style={{ display: 'flex', gap: 10, fontSize: 10.5 }}>
              <span className="text-emerald">━ TurfEdge EV Kelly</span>
              <span className="text-coral">╌ Trad. Fav 1B+4L</span>
            </div>
          </div>
          <div className="panel-body">
            <EquityChart data={data.equity_curve} lang={lang} />
          </div>
        </section>

        <section className="panel">
          <div className="panel-header">
            <h2 className="panel-title">{t(lang, '機率校準曲線 (Reliability)', 'Calibration Curve (Predicted vs Actual)')}</h2>
            <div style={{ display: 'flex', gap: 10, fontSize: 10.5 }}>
              <span className="text-sky">━ p_final</span>
              <span className="text-amber">╌ p_public</span>
              <span className="text-muted">╌ Ideal</span>
            </div>
          </div>
          <div className="panel-body">
            <CalibrationChart data={data.calibration_curve} lang={lang} />
            <div style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 6 }}>
              {t(
                lang,
                '留意右上高勝率區：香港彩池（黃線）明顯低於理想線，代表大熱普遍過熱；融合模型（藍線）有效修正偏差。',
                'Note the top-right favorite region: HK public pool (amber) falls below the ideal diagonal (overbet favorites), while blended p_final (sky) tracks closer to true outcomes.',
              )}
            </div>
          </div>
        </section>
      </div>

      <section className="panel">
        <div className="panel-header">
          <h2 className="panel-title">{t(lang, '按跑道分項驗證', 'Surface Breakdown')}</h2>
        </div>
        <div className="table-scroll">
          <table className="data-table">
            <thead>
              <tr>
                <th>{t(lang, '跑道', 'Surface')}</th>
                <th className="num-col">{t(lang, '場次', 'Races')}</th>
                <th className="num-col">{t(lang, '彩池 Log-Loss', 'Public LL')}</th>
                <th className="num-col">{t(lang, '融合 Log-Loss', 'Final LL')}</th>
                <th className="num-col">TurfEdge ROI</th>
                <th className="num-col">{t(lang, '傳統大熱 ROI', 'Trad. Fav ROI')}</th>
              </tr>
            </thead>
            <tbody>
              {data.surface_breakdown.map((row) => (
                <tr key={row.surface}>
                  <td>
                    <span className={`tag ${row.surface === 'AWT' ? 'tag-amber' : 'tag-sky'}`}>
                      {row.surface}
                    </span>
                  </td>
                  <td className="num-col">{row.races}</td>
                  <td className="num-col text-secondary">{row.pub_logloss.toFixed(4)}</td>
                  <td className="num-col text-sky" style={{ fontWeight: 700 }}>{row.final_logloss.toFixed(4)}</td>
                  <td className={`num-col ${row.turfedge_roi_pct >= 0 ? 'text-emerald' : 'text-coral'}`} style={{ fontWeight: 700 }}>
                    {row.turfedge_roi_pct >= 0 ? '+' : ''}
                    {row.turfedge_roi_pct.toFixed(2)}%
                  </td>
                  <td className="num-col text-coral">{row.trad_roi_pct.toFixed(2)}%</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      </div>
    </div>
  );
};
export default BacktestCalibration;
