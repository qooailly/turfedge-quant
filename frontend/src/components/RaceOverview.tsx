import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowUpDown,
  CheckCircle2,
  Lock,
  TrendingUp,
  Trophy,
  Zap,
} from 'lucide-react';
import {
  FACTOR_LABELS,
  fmtEv,
  fmtHkd,
  fmtOdds,
  fmtPct,
  STRATEGY_LABELS,
  STYLE_LABELS,
  t,
} from '../i18n';
import { EmpiricalBiasSummary, Lang, RaceData, Runner } from '../types';

interface RaceOverviewProps {
  race: RaceData;
  dailyCap: number;
  totalDailyArmed: number;
  empiricalBias?: EmpiricalBiasSummary | null;
  lang: Lang;
  onLockT2m: (raceNo: number) => void;
  locking: boolean;
  onOpenBetBuilder?: () => void;
}

type SortKey = 'horse_no' | 'draw' | 'ih_index_v1' | 'p_model' | 'p_public' | 'p_final' | 'p_place' | 'tote_odds' | 'expected_value';

const OddsChart: React.FC<{ runner: Runner; lang: Lang }> = ({ runner, lang }) => {
  const pts = runner.snapshots || [];
  if (pts.length === 0) {
    return (
      <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
        {t(lang, '暫未有時間序列快照（點擊右上刷新或等待 SSE 輪詢累積）', 'No snapshot history yet — accumulates as live polls run.')}
      </div>
    );
  }
  const hasAus = pts.some((p) => p.aus_odds !== null && p.aus_odds !== undefined);

  if (pts.length === 1) {
    return (
      <div>
        <div style={{ fontSize: 11.5, fontWeight: 700, marginBottom: 6 }}>
          {t(lang, '即時賠率快照（累積中）', 'Live Odds Snapshot (Recording)')}
        </div>
        <div style={{ fontSize: 11.5, color: 'var(--text-secondary)', background: 'var(--bg-elevated)', padding: '8px 10px', borderRadius: 6 }}>
          <span className="mono">{pts[0].time}</span> · HK WIN{' '}
          <strong className="mono text-sky">{fmtOdds(pts[0].hk_odds)}</strong>
          {runner.place_odds ? (
            <>
              {' '}· PLA <strong className="mono">{fmtOdds(runner.place_odds)}</strong>
            </>
          ) : null}
          <div style={{ fontSize: 10.5, color: 'var(--text-muted)', marginTop: 3 }}>
            {t(
              lang,
              '每 30 秒自動記錄一次真實 HKJC 賠率至 SQLite，累積 2 點以上自動繪製走勢線。',
              'Records real HKJC odds to SQLite every 30s; line chart renders once 2+ points exist.',
            )}
          </div>
        </div>
      </div>
    );
  }

  const allVals = pts.flatMap((p) => (p.aus_odds !== null ? [p.hk_odds, p.aus_odds] : [p.hk_odds]));
  const minV = Math.max(1.0, Math.min(...allVals) * 0.9);
  const maxV = Math.max(...allVals) * 1.1;
  const span = Math.max(maxV - minV, 0.5);

  const w = 320;
  const h = 112;
  const padL = 34;
  const padR = 12;
  const padT = 12;
  const padB = 22;

  const xOf = (idx: number) => padL + (idx / (pts.length - 1)) * (w - padL - padR);
  const yOf = (val: number) => padT + ((maxV - val) / span) * (h - padT - padB);

  const hkLine = pts.map((p, i) => `${xOf(i).toFixed(1)},${yOf(p.hk_odds).toFixed(1)}`).join(' ');
  const ausPts = pts.filter((p) => p.aus_odds !== null);
  const ausLine = ausPts
    .map((p) => `${xOf(pts.indexOf(p)).toFixed(1)},${yOf(p.aus_odds as number).toFixed(1)}`)
    .join(' ');

  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
        <span style={{ fontSize: 11.5, fontWeight: 700 }}>
          {t(lang, `賠率走勢 (${pts[0].time} → ${pts[pts.length - 1].time})`, `Odds Trajectory (${pts[0].time} → ${pts[pts.length - 1].time})`)}
        </span>
        <div style={{ display: 'flex', gap: 10, fontSize: 10.5, color: 'var(--text-secondary)' }}>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
            <span style={{ width: 10, height: 2, background: 'var(--accent-sky)' }} />
            HK Tote
          </span>
          {hasAus && (
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              <span style={{ width: 10, height: 2, background: 'var(--accent-amber)' }} />
              Betfair/AU
            </span>
          )}
        </div>
      </div>
      <svg viewBox={`0 0 ${w} ${h}`} className="svg-chart" role="img" aria-label="Odds trajectory chart">
        {[0, 0.5, 1].map((frac) => {
          const y = padT + frac * (h - padT - padB);
          const v = maxV - frac * span;
          return (
            <g key={frac}>
              <line x1={padL} y1={y} x2={w - padR} y2={y} stroke="var(--border-subtle)" strokeWidth="1" />
              <text x={padL - 5} y={y + 3} textAnchor="end" fontSize="9" fill="var(--text-muted)" className="mono">
                {v.toFixed(1)}
              </text>
            </g>
          );
        })}
        <polyline fill="none" stroke="var(--accent-sky)" strokeWidth="2" points={hkLine} />
        {hasAus && (
          <polyline fill="none" stroke="var(--accent-amber)" strokeWidth="2" strokeDasharray="4 2" points={ausLine} />
        )}
        {pts.map((p, i) => (
          <g key={`${p.time}-${i}`}>
            <circle cx={xOf(i)} cy={yOf(p.hk_odds)} r="2.5" fill="var(--accent-sky)" />
            {p.aus_odds !== null && (
              <circle cx={xOf(i)} cy={yOf(p.aus_odds)} r="2.2" fill="var(--accent-amber)" />
            )}
            {(i === 0 || i === pts.length - 1 || i === Math.floor(pts.length / 2)) && (
              <text x={xOf(i)} y={h - 6} textAnchor="middle" fontSize="8.5" fill="var(--text-muted)" className="mono">
                {p.time}
              </text>
            )}
          </g>
        ))}
      </svg>
    </div>
  );
};

export const RaceOverview: React.FC<RaceOverviewProps> = ({
  race,
  dailyCap,
  totalDailyArmed,
  empiricalBias,
  lang,
  onLockT2m,
  locking,
  onOpenBetBuilder,
}) => {
  const [sortKey, setSortKey] = useState<SortKey>('p_final');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');
  const [showAllFinishers, setShowAllFinishers] = useState<boolean>(false);
  const [selectedHorseNo, setSelectedHorseNo] = useState<number>(() => {
    return race.strategy.value_anchor?.horse_no ?? race.runners[0]?.horse_no ?? 1;
  });

  const sortedRunners = useMemo(() => {
    const arr = [...race.runners];
    arr.sort((a, b) => {
      const av = a[sortKey] ?? 0;
      const bv = b[sortKey] ?? 0;
      return sortDir === 'desc' ? Number(bv) - Number(av) : Number(av) - Number(bv);
    });
    return arr;
  }, [race.runners, sortKey, sortDir]);

  const activeRunner = useMemo(() => {
    return race.runners.find((r) => r.horse_no === selectedHorseNo) ?? sortedRunners[0];
  }, [race.runners, selectedHorseNo, sortedRunners]);

  const handleSort = (key: SortKey) => {
    if (sortKey === key) {
      setSortDir((d) => (d === 'desc' ? 'asc' : 'desc'));
    } else {
      setSortKey(key);
      setSortDir(key === 'horse_no' || key === 'draw' ? 'asc' : 'desc');
    }
  };

  const st = race.strategy;
  const w = race.weights;
  const stratLabel = STRATEGY_LABELS[st.strategy_type] ?? { zh: st.strategy_type, en: st.strategy_type };
  const capPct = Math.min(100, (totalDailyArmed / Math.max(dailyCap, 1)) * 100);
  const empSurf = empiricalBias?.[race.surface];
  const lock = race.pre_race_lock;
  const offRes = race.official_result;
  const resEv = race.result_evaluation;
  const lockedBankerNo = lock?.banker_no ?? resEv?.banker_no ?? null;
  const lockedLegSet = new Set(lock ? lock.legs.map((l) => l.horse_no) : resEv?.legs ?? []);
  const DIVIDEND_ORDER: Array<[string, string]> = [
    ['WIN', t(lang, '獨贏', 'WIN')],
    ['PLA', t(lang, '位置', 'PLA')],
    ['QIN', t(lang, '連贏', 'QIN')],
    ['QPL', t(lang, '位置Q', 'QPL')],
    ['FCT', t(lang, '二重彩', 'FCT')],
    ['TRI', t(lang, '單T', 'TRI')],
    ['TCE', t(lang, '三重彩', 'TCE')],
    ['FF', t(lang, '四連環', 'FF')],
    ['QTT', t(lang, '四重彩', 'QTT')],
  ];
  const fmtLockedTime = (iso: string) => {
    const dt = new Date(iso);
    if (!Number.isFinite(dt.getTime())) return iso;
    const hkt = new Date(dt.getTime() + 8 * 3600 * 1000);
    return `${String(hkt.getUTCHours()).padStart(2, '0')}:${String(hkt.getUTCMinutes()).padStart(2, '0')} HKT`;
  };

  return (
    <div>
      {/* Empirical Track Bias Feedback Strip */}
      {empSurf && (empSurf.today_n > 0 || empSurf.hist_n > 0) && (
        <div className="emp-bias-strip">
          <CheckCircle2 size={13} className="text-emerald" />
          <span>{t(lang, empSurf.note_zh, empSurf.note_en)}</span>
          <span className="tag tag-emerald" style={{ marginLeft: 'auto' }}>
            {t(lang, '已自動回饋至未跑場次', 'Auto-applied to upcoming races')}
          </span>
        </div>
      )}

      {/* Pre-Race T-5m~T-3m Immutable Lock Banner */}
      {lock && (
        <section className="lock-banner">
          <div className="lock-banner-head">
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
              <Lock size={14} className="text-amber" />
              <strong>
                {t(
                  lang,
                  `臨場作實膽腳（開跑前 ${lock.minutes_before_post !== null ? lock.minutes_before_post.toFixed(1) : '3–5'} 分鐘鎖定 · ${fmtLockedTime(lock.locked_at)}）`,
                  `Locked Pre-Race Picks (T-${lock.minutes_before_post !== null ? lock.minutes_before_post.toFixed(1) : '3-5'}m · ${fmtLockedTime(lock.locked_at)})`,
                )}
              </strong>
              <span className="tag tag-amber">{t(lang, '賠率與膽腳已永久凍結', 'Frozen Snapshot')}</span>
            </div>
          </div>
          <div className="lock-banner-body">
            <div className="lock-pick-chip banker">
              <span className="tag tag-amber">{t(lang, '作實膽', 'Banker')}</span>
              <strong>#{lock.banker_no} {lock.banker_name_zh}</strong>
              <span className="mono">{fmtOdds(lock.banker_odds)}</span>
              {lock.banker_p_final !== null && (
                <span className="mono text-sky">{fmtPct(lock.banker_p_final, 1)}</span>
              )}
            </div>
            <div className="lock-legs-wrap">
              <span style={{ fontSize: 11, color: 'var(--text-secondary)', fontWeight: 700 }}>
                {t(lang, '4 隻作實配腳：', '4 Locked Legs:')}
              </span>
              {lock.legs.map((lg) => (
                <span key={lg.horse_no} className="lock-pick-chip">
                  <span className="mono" style={{ fontWeight: 700 }}>#{lg.horse_no}</span>
                  <span>{t(lang, lg.horse_name_zh, lg.horse_name)}</span>
                  <span className="mono text-muted">{fmtOdds(lg.odds)}</span>
                </span>
              ))}
            </div>
          </div>
        </section>
      )}

      {/* Complete Official HKJC Result & 9-Pool Dividends Panel */}
      {offRes && (
        <section className="panel result-panel">
          <div className="panel-header" style={{ flexWrap: 'wrap', gap: 8 }}>
            <h2 className="panel-title">
              <Trophy size={15} className="text-emerald" />
              <span>
                {t(
                  lang,
                  `官方完場完整賽果與派彩 · 前四名 ${offRes.top4.join(' - ')}`,
                  `Official Result & Dividends · Top 4: ${offRes.top4.join(' - ')}`,
                )}
              </span>
              <span className="tag tag-emerald">{t(lang, '已永久歸檔', 'Archived')}</span>
              {offRes.sectional_synced ? (
                <span className="tag tag-sky">{t(lang, '400m分段已回饋', 'Sectionals Synced')}</span>
              ) : (
                <span className="tag tag-muted">{t(lang, '待官方發布分段', 'Pending Sectionals')}</span>
              )}
            </h2>

            {resEv && (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
                {resEv.banker_won && <span className="tag tag-amber">{t(lang, `中獨贏 $${resEv.winner_win_div ?? '—'}`, `Banker WIN $${resEv.winner_win_div ?? '—'}`)}</span>}
                {!resEv.banker_won && resEv.banker_placed && <span className="tag tag-sky">{t(lang, '膽馬入三甲', 'Banker Placed')}</span>}
                {resEv.qin_1b4l_hit && <span className="tag tag-emerald">{t(lang, `中連贏 $${resEv.qin_1b4l_return}`, `QIN Hit $${resEv.qin_1b4l_return}`)}</span>}
                {resEv.qpl_1b4l_hits > 0 && <span className="tag tag-emerald">{t(lang, `中位置Q ×${resEv.qpl_1b4l_hits} ($${resEv.qpl_1b4l_return})`, `QPL ×${resEv.qpl_1b4l_hits} ($${resEv.qpl_1b4l_return})`)}</span>}
                {resEv.tri_1b4l_hit && <span className="tag tag-amber">{t(lang, `中單T $${resEv.tri_1b4l_return}`, `TRI Hit $${resEv.tri_1b4l_return}`)}</span>}
                {!resEv.has_pre_race_lock && <span className="tag tag-muted">{t(lang, '完場補算檢核', 'Post-race Est Check')}</span>}
              </div>
            )}
          </div>

          <div className="panel-body" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            {/* Top-4 Podium */}
            <div className="podium-grid">
              {offRes.finishers
                .filter((f) => f.pos !== null && f.pos >= 1 && f.pos <= 4)
                .slice(0, 4)
                .map((f) => {
                  const isB = lockedBankerNo === f.horse_no;
                  const isL = lockedLegSet.has(f.horse_no);
                  return (
                    <div key={`${f.pos}-${f.horse_no}`} className={`podium-card rank-${f.pos}`}>
                      <div className="podium-rank">
                        {t(lang, `第 ${f.pos} 名`, `#${f.pos}`)}
                        {isB && <span className="tag tag-amber" style={{ marginLeft: 6 }}>{t(lang, '膽', 'B')}</span>}
                        {!isB && isL && <span className="tag tag-sky" style={{ marginLeft: 6 }}>{t(lang, '腳', 'L')}</span>}
                      </div>
                      <div className="podium-horse">
                        <span className="mono">#{f.horse_no}</span> {f.horse_name_zh}
                      </div>
                      <div className="podium-meta mono">
                        {f.jockey_zh} · {t(lang, `${f.draw ?? '—'}檔`, `D${f.draw ?? '—'}`)} · {f.finish_time} · {f.win_odds ?? '—'}倍
                      </div>
                      {f.running_pos && (
                        <div className="podium-meta mono text-muted">
                          {t(lang, '走位', 'Pos')}: {f.running_pos}
                        </div>
                      )}
                    </div>
                  );
                })}
            </div>

            {/* Official 9-Pool Dividends Grid */}
            <div>
              <div style={{ fontSize: 11.5, fontWeight: 700, marginBottom: 6, color: 'var(--text-secondary)' }}>
                {t(lang, '官方派彩表（每注 HK$10）', 'Official HKJC Dividends (per HK$10 unit)')}
              </div>
              <div className="dividend-grid">
                {DIVIDEND_ORDER.map(([code, label]) => {
                  const list = offRes.dividends[code] || [];
                  if (!list.length) return null;
                  return (
                    <div key={code} className="dividend-card">
                      <div className="dividend-pool">{label}</div>
                      {list.map((d, idx) => (
                        <div key={`${code}-${idx}`} className="dividend-row mono">
                          <span className="text-secondary">{d.comb}</span>
                          <strong className="text-emerald">${d.dividend.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</strong>
                        </div>
                      ))}
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Full Finishing Order Table */}
            <div>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                <span style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--text-secondary)' }}>
                  {t(lang, `全場完整名次（共 ${offRes.finishers.length} 匹）`, `Full Finishing Order (${offRes.finishers.length} runners)`)}
                </span>
                {offRes.finishers.length > 6 && (
                  <button
                    type="button"
                    className="btn"
                    style={{ padding: '3px 9px', fontSize: 11 }}
                    onClick={() => setShowAllFinishers((v) => !v)}
                  >
                    {showAllFinishers
                      ? t(lang, '收起名次', 'Collapse')
                      : t(lang, `展開全部 ${offRes.finishers.length} 匹`, `Show All ${offRes.finishers.length}`)}
                  </button>
                )}
              </div>
              <div className="table-scroll">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>{t(lang, '名次', 'Pos')}</th>
                      <th>{t(lang, '馬號 / 馬名', 'Horse')}</th>
                      <th>{t(lang, '騎師 / 練馬師', 'J / T')}</th>
                      <th className="num-col">{t(lang, '檔位', 'Draw')}</th>
                      <th>{t(lang, '頭馬距離', 'Margin')}</th>
                      <th>{t(lang, '沿途走位', 'Run Pos')}</th>
                      <th className="num-col">{t(lang, '完成時間', 'Time')}</th>
                      <th className="num-col">{t(lang, '獨贏賠率', 'Win Odds')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(showAllFinishers ? offRes.finishers : offRes.finishers.slice(0, 6)).map((f) => {
                      const isB = lockedBankerNo === f.horse_no;
                      const isL = lockedLegSet.has(f.horse_no);
                      return (
                        <tr
                          key={`fin-${f.horse_no}-${f.pos_label}`}
                          className={isB ? 'res-row-banker' : isL ? 'res-row-leg' : ''}
                        >
                          <td className="mono" style={{ fontWeight: 700 }}>{f.pos_label}</td>
                          <td>
                            <span className="mono" style={{ fontWeight: 700, marginRight: 5 }}>#{f.horse_no}</span>
                            <strong>{f.horse_name_zh}</strong>
                            {isB && <span className="tag tag-amber" style={{ marginLeft: 5 }}>{t(lang, '膽', 'B')}</span>}
                            {!isB && isL && <span className="tag tag-sky" style={{ marginLeft: 5 }}>{t(lang, '腳', 'L')}</span>}
                          </td>
                          <td style={{ fontSize: 11.5 }}>{f.jockey_zh} / {f.trainer_zh}</td>
                          <td className="num-col mono">{f.draw ?? '—'}</td>
                          <td className="mono" style={{ fontSize: 11.5 }}>{f.margin || '—'}</td>
                          <td className="mono" style={{ fontSize: 11.5 }}>{f.running_pos || '—'}</td>
                          <td className="num-col mono">{f.finish_time || '—'}</td>
                          <td className="num-col mono">{f.win_odds !== null ? f.win_odds.toFixed(1) : '—'}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </section>
      )}

      {/* Dynamic alpha/gamma strip */}
      <div className="alpha-strip">
        <div className="alpha-bar-wrap">
          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, fontWeight: 700 }}>
            <span>
              {t(lang, '動態兩階段權重', 'Dynamic Stage-2 Fusion')}:{' '}
              <span className="mono text-sky">α {(w.alpha * 100).toFixed(1)}%</span>{' '}
              <span className="text-muted">{t(lang, '模型', 'Model')}</span> ·{' '}
              <span className="mono">γ {(w.gamma * 100).toFixed(1)}%</span>{' '}
              <span className="text-muted">{t(lang, '彩池', 'Pool')}</span> ·{' '}
              <span className="mono text-amber">δ {(w.delta_weight * 100).toFixed(0)}%</span>{' '}
              <span className="text-muted">{t(lang, '落飛', 'Steam')}</span>
            </span>
            <span className="mono text-secondary" style={{ fontSize: 11.5 }}>
              {t(lang, '往績覆蓋', 'Speed Cov')} {(w.prior_speed_coverage * 100).toFixed(0)}%
            </span>
          </div>
          <div className="alpha-track">
            <div className="alpha-seg-model" style={{ width: `${w.alpha * 100}%` }} />
            <div className="alpha-seg-market" style={{ width: `${w.gamma * 100}%` }} />
          </div>
          <div className="alpha-reason">{t(lang, w.rationale_zh, w.rationale_en)}</div>
        </div>

        <div style={{ minWidth: 190 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, color: 'var(--text-secondary)' }}>
            <span>{t(lang, '全日注碼上限', 'Daily Cap Usage')}</span>
            <span className="mono">
              {fmtHkd(totalDailyArmed)} / {fmtHkd(dailyCap)}
            </span>
          </div>
          <div className="cap-meter">
            <div
              className={`cap-meter-fill ${capPct >= 95 ? 'full' : capPct >= 75 ? 'warn' : ''}`}
              style={{ width: `${capPct}%` }}
            />
          </div>
        </div>
      </div>

      {/* Strategy Decision + Comparison Grid */}
      <div className="strategy-grid">
        <section className="panel">
          <div className="panel-header">
            <h2 className="panel-title">
              <TrendingUp size={14} className={st.decision_status === 'PASS' ? 'text-muted' : 'text-emerald'} />
              <span>{t(lang, '正 EV 凱利組合建議', 'Positive-EV Kelly Portfolio')}</span>
              <span
                className={`tag ${
                  st.decision_status === 'GO'
                    ? 'tag-emerald'
                    : st.decision_status === 'WATCHLIST'
                    ? 'tag-amber'
                    : 'tag-muted'
                }`}
              >
                {st.decision_status}
              </span>
              <span className={`tag ${st.fade_favorite ? 'tag-coral' : 'tag-sky'}`}>
                {t(lang, stratLabel.zh, stratLabel.en)}
              </span>
            </h2>

            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
              {onOpenBetBuilder && (
                <button
                  type="button"
                  className="btn no-print"
                  onClick={onOpenBetBuilder}
                >
                  <span>{t(lang, '全彩池投注部署 →', 'Bet Builder →')}</span>
                </button>
              )}
              <button
                id="lock-t2m-btn"
                type="button"
                className="btn btn-primary no-print"
                onClick={() => onLockT2m(race.race_no)}
                disabled={locking}
              >
                <Lock size={12} />
                <span>{locking ? t(lang, '寫入中…', 'Locking…') : t(lang, '鎖定 T-2m 寫入帳本', 'Lock T-2m to Ledger')}</span>
              </button>
            </div>
          </div>

          <div className="panel-body">
            {st.portfolio_tickets.length === 0 ? (
              <div style={{ padding: '14px 4px', color: 'var(--text-secondary)', fontSize: 12.5 }}>
                {t(
                  lang,
                  `本場目前無組合高於最小 EV 門檻 (${st.effective_min_ev.toFixed(2)})。嚴格執行紀律：0 注觀望（PASS），絕不強行湊單。`,
                  `No tickets clear the minimum EV gate (${st.effective_min_ev.toFixed(2)}). Strict discipline: PASS with $0 stake.`,
                )}
              </div>
            ) : (
              <div className="ticket-list">
                {st.portfolio_tickets.map((tk) => (
                  <div key={`${tk.pool}-${tk.selection}`} className="ticket-row">
                    <span className={`tag ${tk.pool === 'WIN' ? 'tag-sky' : tk.pool === 'QIN' ? 'tag-emerald' : 'tag-amber'}`}>
                      {tk.pool}
                    </span>
                    <div className="ticket-label">
                      {t(lang, tk.label, tk.label_en)}
                      {tk.uses_faded_fav && (
                        <span className="tag tag-coral" style={{ marginLeft: 6 }}>
                          {t(lang, '含大熱但高EV', 'Fav Overlay')}
                        </span>
                      )}
                    </div>
                    <span className="mono text-secondary hide-sm" title="Prob">
                      {fmtPct(tk.prob, 1)}
                    </span>
                    <span className="mono" title="Odds">
                      {fmtOdds(tk.odds)}x
                    </span>
                    <span className="mono text-emerald hide-sm" title="Expected Value">
                      EV {fmtEv(tk.ev)}
                    </span>
                    <span className="mono" style={{ textAlign: 'right', fontWeight: 700 }}>
                      {tk.stake_hkd > 0 ? fmtHkd(tk.stake_hkd) : `${fmtHkd(tk.preview_stake_hkd)}*`}
                    </span>
                  </div>
                ))}
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11.5, color: 'var(--text-secondary)', marginTop: 4 }}>
                  <span>
                    {st.portfolio_tickets.some((t) => t.stake_hkd === 0)
                      ? t(lang, '* 早盤 Mode A 僅顯示預覽注碼，切至 Mode B / T-2m 才會武裝落注', '* Mode A shows preview stakes only; switch to Mode B / T-2m to arm')
                      : t(lang, `已按分數凱利武裝 ${st.portfolio_tickets.length} 注`, `${st.portfolio_tickets.length} tickets armed via fractional Kelly`)}
                  </span>
                  <span className="mono" style={{ fontWeight: 700, color: 'var(--text-primary)' }}>
                    {t(lang, '合計', 'Total')}: {fmtHkd(st.total_armed_stake_hkd > 0 ? st.total_armed_stake_hkd : st.total_preview_stake_hkd)}
                  </span>
                </div>
              </div>
            )}
          </div>
        </section>

        {/* Fade-Favorite vs Traditional Comparison */}
        <section className="panel">
          <div className="panel-header">
            <h2 className="panel-title">
              <AlertTriangle size={14} className={st.fade_favorite ? 'text-coral' : 'text-sky'} />
              <span>{t(lang, '傳統大熱膽 vs TurfEdge 組合', 'Traditional Fav Banker vs TurfEdge')}</span>
            </h2>
          </div>
          <div className="panel-body">
            <div className="comparison-metrics">
              <div className="metric-box">
                <div className="metric-label">{t(lang, '傳統大熱連贏平均 EV', 'Trad. Fav QIN Avg EV')}</div>
                <div className={`metric-value ${st.comparison.traditional_banker_avg_qin_ev >= 1 ? 'text-emerald' : 'text-coral'}`}>
                  {fmtEv(st.comparison.traditional_banker_avg_qin_ev)}
                </div>
                <div className="metric-sub">
                  #{st.public_favorite.horse_no} {t(lang, st.public_favorite.horse_name_zh, st.public_favorite.horse_name)}
                </div>
              </div>

              <div className="metric-box">
                <div className="metric-label">{t(lang, 'TurfEdge 組合平均 EV', 'TurfEdge Avg EV')}</div>
                <div className={`metric-value ${st.comparison.turfedge_portfolio_avg_ev >= 1 ? 'text-emerald' : 'text-muted'}`}>
                  {st.comparison.turfedge_portfolio_avg_ev > 0 ? fmtEv(st.comparison.turfedge_portfolio_avg_ev) : 'PASS'}
                </div>
                <div className="metric-sub">
                  {st.value_anchor
                    ? `${t(lang, '值博膽', 'Anchor')} #${st.value_anchor.horse_no}`
                    : t(lang, '無單膽 / 觀望', 'No single anchor')}
                </div>
              </div>

              <div className="metric-box">
                <div className="metric-label">{t(lang, 'EV 提升幅度', 'EV Uplift')}</div>
                <div className={`metric-value ${st.comparison.ev_uplift > 0 ? 'text-emerald' : 'text-muted'}`}>
                  {st.comparison.ev_uplift > 0 ? `+${(st.comparison.ev_uplift * 100).toFixed(0)}%` : '—'}
                </div>
                <div className="metric-sub">{t(lang, '相對大熱 1B+4L', 'vs Fav 1B+4L')}</div>
              </div>
            </div>

            {st.fade_favorite ? (
              <div style={{ fontSize: 12, padding: '8px 10px', borderRadius: 6, background: 'var(--accent-coral-bg)', color: 'var(--text-primary)' }}>
                <strong className="text-coral">{t(lang, '自動觸發飛大熱：', 'Auto Fade-Favorite Active: ')}</strong>
                {t(lang, st.fade_reasons_zh.join(' · '), st.fade_reasons_en.join(' · '))}
                <div style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 3 }}>
                  {t(
                    lang,
                    `公眾大熱 #${st.public_favorite.horse_no} 獨贏 ${fmtOdds(st.public_favorite.tote_odds)}（彩池 ${fmtPct(st.public_favorite.p_public)} vs 模型 ${fmtPct(st.public_favorite.p_model)}）`,
                    `Public fav #${st.public_favorite.horse_no} @ ${fmtOdds(st.public_favorite.tote_odds)} (Market ${fmtPct(st.public_favorite.p_public)} vs Model ${fmtPct(st.public_favorite.p_model)})`,
                  )}
                </div>
              </div>
            ) : (
              <div style={{ fontSize: 12, padding: '8px 10px', borderRadius: 6, background: 'var(--bg-elevated)', color: 'var(--text-secondary)' }}>
                {t(
                  lang,
                  `大熱 #${st.public_favorite.horse_no} 定價未明顯過熱（EV ${fmtEv(st.public_favorite.expected_value)} · 模型/彩池比 ${st.public_favorite.model_vs_market_ratio.toFixed(2)}），仍只以正 EV 門檻決定是否落注。`,
                  `Public fav #${st.public_favorite.horse_no} is reasonably priced (EV ${fmtEv(st.public_favorite.expected_value)}), still strictly filtered by EV gate.`,
                )}
              </div>
            )}
          </div>
        </section>
      </div>

      {/* Main Table + Inspector */}
      <div className="overview-grid">
        <section className="panel">
          <div className="panel-header">
            <h2 className="panel-title">
              <span>{t(lang, '全場馬匹量化評分與 EV 表', 'Full-Field Ratings & EV Table')}</span>
              <span className="tag tag-muted">{race.runners.length} {t(lang, '匹', 'runners')}</span>
              {race.pool_investments && (race.pool_investments.WIN || race.pool_investments.QIN) ? (
                <span className="tag tag-emerald">
                  {t(lang, '彩池', 'Pool')} {fmtHkd((race.pool_investments.WIN || 0) + (race.pool_investments.PLA || 0) + (race.pool_investments.QIN || 0) + (race.pool_investments.FCT || 0))}
                </span>
              ) : null}
            </h2>
            <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>
              {t(lang, '點擊馬匹查看 7 因子拆解與賠率曲線', 'Click a runner for 7-factor breakdown & odds chart')}
            </span>
          </div>

          <div className="table-scroll">
            <table className="data-table">
              <thead>
                <tr>
                  <th className="sticky-col sortable" onClick={() => handleSort('horse_no')}>
                    {t(lang, '馬號 / 馬名 / 騎練', 'Horse / Connections')} <ArrowUpDown size={10} />
                  </th>
                  <th className="num-col sortable" onClick={() => handleSort('draw')}>
                    {t(lang, '檔', 'Dr')}
                  </th>
                  <th>{t(lang, '跑法', 'Style')}</th>
                  <th className="num-col sortable" onClick={() => handleSort('ih_index_v1')}>
                    {t(lang, '評分', 'Idx')}
                  </th>
                  <th className="num-col sortable" onClick={() => handleSort('p_model')}>
                    {t(lang, '模型%', 'Mod%')}
                  </th>
                  <th className="num-col sortable" onClick={() => handleSort('p_public')}>
                    {t(lang, '彩池%', 'Mkt%')}
                  </th>
                  <th className="num-col sortable" onClick={() => handleSort('p_final')}>
                    {t(lang, '融合%', 'Final%')}
                  </th>
                  <th className="num-col sortable" onClick={() => handleSort('p_place')}>
                    {t(lang, '位置%', 'PLC%')}
                  </th>
                  <th className="num-col sortable" onClick={() => handleSort('tote_odds')}>
                    WIN
                  </th>
                  <th className="num-col">
                    {race.runners.some((x) => x.aus_odds !== null) ? 'BF/AU' : 'PLA'}
                  </th>
                  <th className="num-col sortable" onClick={() => handleSort('expected_value')}>
                    EV
                  </th>
                </tr>
              </thead>
              <tbody>
                {sortedRunners.map((r) => {
                  const isSel = activeRunner?.horse_no === r.horse_no;
                  const evColor =
                    r.expected_value >= race.strategy.effective_min_ev
                      ? 'text-emerald'
                      : r.expected_value < 0.85
                      ? 'text-coral'
                      : 'text-secondary';
                  return (
                    <tr
                      key={r.horse_no}
                      className={isSel ? 'selected' : ''}
                      onClick={() => setSelectedHorseNo(r.horse_no)}
                    >
                      <td className="sticky-col">
                        <div className="horse-cell">
                          <span className="horse-num">{r.horse_no}</span>
                          <div className="horse-name-block">
                            <span className="horse-name-primary">
                              {t(lang, r.horse_name_zh, r.horse_name)}
                            </span>
                            <span className="horse-name-sub">
                              {t(lang, `${r.jockey_zh} · ${r.trainer_zh} (${r.wt}磅)`, `${r.jockey} · ${r.trainer} (${r.wt}lb)`)}
                            </span>
                            <div className="horse-tags">
                              {r.role === 'VALUE_ANCHOR' && (
                                <span className="tag tag-emerald">{t(lang, '值博膽', 'ANCHOR')}</span>
                              )}
                              {r.role?.startsWith('EV_LEG') && (
                                <span className="tag tag-sky">{t(lang, '值博腳', 'LEG')}</span>
                              )}
                              {r.role === 'FADED_FAV' && (
                                <span className="tag tag-coral">{t(lang, '飛大熱', 'FADED')}</span>
                              )}
                              {r.steam_tag === 'STEAM' && (
                                <span className="tag tag-amber">
                                  <Zap size={9} /> STEAM
                                </span>
                              )}
                              {r.late_drifter_haircut && (
                                <span className="tag tag-muted">{t(lang, '回飛', 'DRIFT')}</span>
                              )}
                              {r.custom_override && (
                                <span className="tag tag-sky">CSV</span>
                              )}
                            </div>
                          </div>
                        </div>
                      </td>
                      <td className="num-col">{r.draw}</td>
                      <td>
                        <span className="tag tag-muted">
                          {STYLE_LABELS[r.running_style]?.[lang] ?? r.running_style}
                        </span>
                      </td>
                      <td className="num-col">{r.ih_index_v1.toFixed(1)}</td>
                      <td className="num-col text-sky">{fmtPct(r.p_model)}</td>
                      <td className="num-col text-secondary">{fmtPct(r.p_public)}</td>
                      <td className="num-col" style={{ fontWeight: 700 }}>{fmtPct(r.p_final)}</td>
                      <td className="num-col text-secondary">{fmtPct(r.p_place)}</td>
                      <td className="num-col" style={{ fontWeight: 700 }}>{fmtOdds(r.tote_odds)}</td>
                      <td className="num-col text-amber">
                        {race.runners.some((x) => x.aus_odds !== null) ? fmtOdds(r.aus_odds) : fmtOdds(r.place_odds)}
                      </td>
                      <td className={`num-col ${evColor}`} style={{ fontWeight: 700 }}>
                        {fmtEv(r.expected_value)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>

        {/* Right-hand Runner Inspector */}
        {activeRunner && (
          <aside className="panel">
            <div className="panel-header">
              <div>
                <h2 className="panel-title">
                  <span className="horse-num" style={{ width: 22, height: 22 }}>{activeRunner.horse_no}</span>
                  <span>{t(lang, activeRunner.horse_name_zh, activeRunner.horse_name)}</span>
                </h2>
                <div style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 2 }}>
                  {t(
                    lang,
                    `${activeRunner.jockey_zh} · ${activeRunner.trainer_zh} · 檔 ${activeRunner.draw} · 評分 ${activeRunner.official_rating}`,
                    `${activeRunner.jockey} · ${activeRunner.trainer} · Draw ${activeRunner.draw} · Rtg ${activeRunner.official_rating}`,
                  )}
                </div>
              </div>
              <div style={{ textAlign: 'right' }}>
                <div className="mono" style={{ fontSize: 20, fontWeight: 700, color: 'var(--accent-sky)' }}>
                  {activeRunner.ih_index_v1.toFixed(2)}
                </div>
                <div style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>
                  {t(lang, '基準 = 100.0', 'Par = 100.0')}
                </div>
              </div>
            </div>

            <div className="panel-body" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
              {/* 7-Factor Breakdown */}
              <div>
                <div style={{ fontSize: 11.5, fontWeight: 700, marginBottom: 8 }}>
                  {t(lang, 'Stage 1 七因子加減分明細（絕對相加）', 'Stage 1 Additive 7-Factor Breakdown')}
                </div>
                <div className="factor-list">
                  {Object.entries(activeRunner.stage1_components).map(([key, val]) => {
                    const widthPct = Math.min(48, (Math.abs(val) / 8.0) * 48);
                    return (
                      <div key={key} className="factor-row">
                        <div className="factor-head">
                          <span className="text-secondary">
                            {FACTOR_LABELS[key]?.[lang] ?? key}
                          </span>
                          <span className={`mono ${val > 0 ? 'text-emerald' : val < 0 ? 'text-coral' : 'text-muted'}`}>
                            {val >= 0 ? `+${val.toFixed(2)}` : val.toFixed(2)}
                          </span>
                        </div>
                        <div className="factor-track">
                          <div className="factor-center" />
                          {val >= 0 ? (
                            <div className="factor-fill-pos" style={{ width: `${widthPct}%` }} />
                          ) : (
                            <div className="factor-fill-neg" style={{ width: `${widthPct}%` }} />
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
                <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 8 }}>
                  {t(lang, '殘差細項', 'Residuals')}:{' '}
                  <span className="mono">
                    Dist {activeRunner.orthogonal_residuals.resid_dist >= 0 ? '+' : ''}
                    {activeRunner.orthogonal_residuals.resid_dist.toFixed(2)} · Surf{' '}
                    {activeRunner.orthogonal_residuals.resid_surface >= 0 ? '+' : ''}
                    {activeRunner.orthogonal_residuals.resid_surface.toFixed(2)} · Going{' '}
                    {activeRunner.orthogonal_residuals.resid_going >= 0 ? '+' : ''}
                    {activeRunner.orthogonal_residuals.resid_going.toFixed(2)}
                  </span>
                </div>
                {activeRunner.v1_trigger_flags.length > 0 && (
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 6 }}>
                    {activeRunner.v1_trigger_flags.map((fl) => (
                      <span key={fl} className={`tag ${fl.includes('-') ? 'tag-coral' : 'tag-emerald'}`}>
                        {fl}
                      </span>
                    ))}
                  </div>
                )}
              </div>

              {/* Odds Trajectory SVG */}
              <div style={{ borderTop: '1px solid var(--border-subtle)', paddingTop: 12 }}>
                <OddsChart runner={activeRunner} lang={lang} />
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 8, marginTop: 8 }}>
                  <div className="metric-box" style={{ padding: 7 }}>
                    <div className="metric-label">{t(lang, '公平賠率', 'Fair Odds')}</div>
                    <div className="mono" style={{ fontWeight: 700 }}>{fmtOdds(activeRunner.fair_win_odds)}</div>
                  </div>
                  <div className="metric-box" style={{ padding: 7 }}>
                    <div className="metric-label">{t(lang, '值博觸發', 'Trigger')}</div>
                    <div className="mono text-emerald" style={{ fontWeight: 700 }}>{fmtOdds(activeRunner.win_trigger_odds)}</div>
                  </div>
                  <div className="metric-box" style={{ padding: 7 }}>
                    <div className="metric-label">{t(lang, '海外比', 'Overlay')}</div>
                    <div className="mono text-amber" style={{ fontWeight: 700 }}>
                      {activeRunner.hkausdiff_signal ? activeRunner.hkausdiff_signal.overlay_ratio.toFixed(2) : '—'}
                    </div>
                  </div>
                </div>
              </div>

              {/* Official HKJC / Trackwork / Form */}
              <div style={{ borderTop: '1px solid var(--border-subtle)', paddingTop: 12, fontSize: 12 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 6 }}>
                  <span style={{ fontWeight: 700 }}>{t(lang, '官方排位與馬報資訊', 'Official HKJC Card & Notes')}</span>
                  <span className="mono text-sky">
                    {activeRunner.brand_code} · {t(lang, '近績', 'Form')} {activeRunner.last_6_runs}
                  </span>
                </div>
                <p style={{ margin: '0 0 8px', color: 'var(--text-secondary)', fontSize: 11.5 }}>
                  {t(lang, activeRunner.hkdn_notes_zh, activeRunner.hkdn_notes_en)}
                </p>
                <div style={{ fontWeight: 700, marginBottom: 3 }}>{t(lang, '走位與備註', 'Projection & Status')}</div>
                <p style={{ margin: '0 0 6px', color: 'var(--text-secondary)', fontSize: 11.5 }}>
                  {t(lang, activeRunner.spatial_incident_note_zh, activeRunner.spatial_incident_note)}
                  {' — '}
                  {t(lang, activeRunner.stewards_extract_zh, activeRunner.stewards_extract_en)}
                </p>
                {activeRunner.advanced_profile && activeRunner.advanced_profile.runs_parsed > 0 && (
                  <div className="bt-box">
                    <div className="bt-box-row">
                      <span className="sim-src-pill">{t(lang, 'HKJC 實測', 'HKJC Live')}</span>
                      <span className="mono" style={{ fontSize: 11 }}>
                        {t(lang, '沿途走位', 'Run Pos')}: <strong>{activeRunner.advanced_profile.recent_running_positions || '—'}</strong>
                      </span>
                    </div>
                    {activeRunner.advanced_profile.avg_final_400m_s != null && (
                      <div className="mono" style={{ fontSize: 11, marginTop: 4 }}>
                        {t(lang, '均末段 400m', 'Avg F400m')}:{' '}
                        <strong>{activeRunner.advanced_profile.avg_final_400m_s.toFixed(2)}s</strong>
                        {activeRunner.advanced_profile.avg_final_400m_vs_field != null && (
                          <span
                            className={activeRunner.advanced_profile.avg_final_400m_vs_field >= 0 ? 'text-emerald' : 'text-coral'}
                            style={{ marginLeft: 6 }}
                          >
                            ({t(lang, 'vs同場', 'vs field')}{' '}
                            {activeRunner.advanced_profile.avg_final_400m_vs_field >= 0 ? '+' : ''}
                            {activeRunner.advanced_profile.avg_final_400m_vs_field.toFixed(2)}s)
                          </span>
                        )}
                      </div>
                    )}
                    {activeRunner.advanced_profile.bt_comment_zh && (
                      <div style={{ fontSize: 11, marginTop: 4, color: 'var(--text-primary)' }}>
                        <span className="tag tag-amber" style={{ marginRight: 5 }}>
                          {t(lang, '試閘評述', 'Trial')}
                        </span>
                        {activeRunner.advanced_profile.bt_date ? `[${activeRunner.advanced_profile.bt_date}] ` : ''}
                        {activeRunner.advanced_profile.bt_pos ? `${activeRunner.advanced_profile.bt_pos} · ` : ''}
                        {activeRunner.advanced_profile.bt_comment_zh}
                      </div>
                    )}
                  </div>
                )}
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 6 }}>
                  {activeRunner.gear && activeRunner.gear !== '—' && (
                    <span className="tag tag-sky">
                      {t(lang, `配備 ${activeRunner.gear}`, `Gear ${activeRunner.gear}`)}
                    </span>
                  )}
                  {activeRunner.horse_weight ? (
                    <span className="tag tag-muted">
                      {t(lang, `排位重 ${activeRunner.horse_weight}磅`, `Wt ${activeRunner.horse_weight}lb`)}
                    </span>
                  ) : null}
                  {activeRunner.last_200m_split > 0 && (
                    <span className="tag tag-muted">
                      {t(lang, `末段 200m: ${activeRunner.last_200m_split.toFixed(2)}s`, `L200m: ${activeRunner.last_200m_split.toFixed(2)}s`)}
                    </span>
                  )}
                  <span className="tag tag-muted">
                    {t(lang, `體重增減 ${activeRunner.body_weight_delta >= 0 ? '+' : ''}${activeRunner.body_weight_delta}`, `Wt Δ ${activeRunner.body_weight_delta >= 0 ? '+' : ''}${activeRunner.body_weight_delta}`)}
                  </span>
                  {typeof activeRunner.rating_delta === 'number' && activeRunner.rating_delta !== 0 && (
                    <span className={`tag ${activeRunner.rating_delta > 0 ? 'tag-amber' : 'tag-emerald'}`}>
                      {t(lang, `評分 ${activeRunner.rating_delta > 0 ? '+' : ''}${activeRunner.rating_delta}`, `Rtg ${activeRunner.rating_delta > 0 ? '+' : ''}${activeRunner.rating_delta}`)}
                    </span>
                  )}
                  {activeRunner.vet_summary.epistaxis_prior && (
                    <span className="tag tag-coral">{t(lang, '流鼻血紀錄', 'Epistaxis')}</span>
                  )}
                  {activeRunner.vet_summary.ihr_within_180d && (
                    <span className="tag tag-amber">{t(lang, '180日心律不齊', 'IHR 180d')}</span>
                  )}
                </div>
              </div>
            </div>
          </aside>
        )}
      </div>
    </div>
  );
};
