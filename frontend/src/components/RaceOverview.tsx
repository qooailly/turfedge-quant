import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowUpDown,
  ChevronDown,
  ChevronUp,
  Copy,
  Lock,
  ShieldCheck,
  TrendingUp,
  Trophy,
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
import {
  EmpiricalBiasSummary,
  IntradayFormSummary,
  Lang,
  MeetingResponse,
  RaceData,
  Runner,
} from '../types';

export function isAbnormalPlaceFlow(r: Runner): boolean {
  return (
    r.tote_odds >= 6.0 &&
    r.place_odds !== null &&
    r.place_odds !== undefined &&
    r.place_odds > 0 &&
    r.place_odds <= 2.0
  );
}

interface RaceOverviewProps {
  race: RaceData;
  meetingDate?: string;
  venue?: string;
  venueZh?: string;
  dataMode?: MeetingResponse['data_mode'];
  telemetry?: MeetingResponse['telemetry'];
  dailyCap: number;
  totalDailyArmed: number;
  empiricalBias?: EmpiricalBiasSummary | null;
  intradayForm?: IntradayFormSummary | null;
  lang: Lang;
  onLockT2m: (raceNo: number) => void;
  locking: boolean;
  onOpenBetBuilder?: () => void;
  onToast?: (msg: string, tone?: 'ok' | 'warn' | 'err') => void;
}

type SortKey =
  | 'horse_no'
  | 'draw'
  | 'ih_index_v1'
  | 'p_model'
  | 'p_public'
  | 'p_final'
  | 'p_place'
  | 'tote_odds'
  | 'expected_value';

type TableDensity = 'compact' | 'full';

const OddsChart: React.FC<{ runner: Runner; lang: Lang }> = ({ runner, lang }) => {
  const pts = runner.snapshots || [];
  if (pts.length === 0) {
    return (
      <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
        {t(
          lang,
          '暫未有賠率走勢快照（等待自動輪詢累積）',
          'No snapshot history yet — accumulates as live polls run.',
        )}
      </div>
    );
  }
  const hasAus = pts.some((p) => p.aus_odds !== null && p.aus_odds !== undefined);

  if (pts.length === 1) {
    return (
      <div>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
          <span style={{ fontSize: 11.5, fontWeight: 700 }}>
            {t(lang, '即時賠率快照', 'Live Odds Snapshot')}
          </span>
          <span className="tag tag-muted mono">{pts[0].time}</span>
        </div>
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 12,
            fontSize: 11.5,
            color: 'var(--text-secondary)',
            background: 'var(--bg-canvas)',
            border: '1px solid var(--border-subtle)',
            padding: '8px 10px',
            borderRadius: 4,
          }}
        >
          <span>
            HK WIN <strong className="mono text-sky">{fmtOdds(pts[0].hk_odds)}</strong>
          </span>
          {runner.place_odds ? (
            <span>
              PLA <strong className="mono">{fmtOdds(runner.place_odds)}</strong>
            </span>
          ) : null}
          <span style={{ marginLeft: 'auto', fontSize: 10.5, color: 'var(--text-muted)' }}>
            {t(lang, '累積 2 點後繪製走勢', 'Chart after 2+ polls')}
          </span>
        </div>
      </div>
    );
  }

  const allVals = pts.flatMap((p) => (p.aus_odds !== null ? [p.hk_odds, p.aus_odds] : [p.hk_odds]));
  const minV = Math.max(1.0, Math.min(...allVals) * 0.9);
  const maxV = Math.max(...allVals) * 1.1;
  const span = Math.max(maxV - minV, 0.5);

  const w = 340;
  const h = 108;
  const padL = 32;
  const padR = 10;
  const padT = 10;
  const padB = 20;

  const xOf = (idx: number) => padL + (idx / (pts.length - 1)) * (w - padL - padR);
  const yOf = (val: number) => padT + ((maxV - val) / span) * (h - padT - padB);

  const hkLine = pts.map((p, i) => `${xOf(i).toFixed(1)},${yOf(p.hk_odds).toFixed(1)}`).join(' ');
  const ausPts = pts.filter((p) => p.aus_odds !== null);
  const ausLine = ausPts
    .map((p) => `${xOf(pts.indexOf(p)).toFixed(1)},${yOf(p.aus_odds as number).toFixed(1)}`)
    .join(' ');
  const deltaPct = ((pts[pts.length - 1].hk_odds - pts[0].hk_odds) / Math.max(pts[0].hk_odds, 1.0)) * 100;

  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
        <span style={{ fontSize: 11.5, fontWeight: 700 }}>
          {t(lang, '即時賠率走勢', 'Live Odds Trajectory')}
        </span>
        <span className={`tag mono ${deltaPct <= -5 ? 'tag-emerald' : deltaPct >= 10 ? 'tag-coral' : 'tag-muted'}`}>
          HK {deltaPct >= 0 ? '+' : ''}
          {deltaPct.toFixed(0)}%
        </span>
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
        <polyline fill="none" stroke="var(--accent-sky)" strokeWidth="1.8" points={hkLine} />
        {hasAus && (
          <polyline
            fill="none"
            stroke="var(--accent-amber)"
            strokeWidth="1.8"
            strokeDasharray="3 2"
            points={ausLine}
          />
        )}
        {pts.map((p, i) => (
          <g key={`${p.time}-${i}`}>
            <circle cx={xOf(i)} cy={yOf(p.hk_odds)} r="2.2" fill="var(--accent-sky)" />
            {p.aus_odds !== null && (
              <circle cx={xOf(i)} cy={yOf(p.aus_odds)} r="2" fill="var(--accent-amber)" />
            )}
          </g>
        ))}
      </svg>
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          fontSize: 10,
          color: 'var(--text-muted)',
          marginTop: 2,
        }}
        className="mono"
      >
        <span>
          HK {fmtOdds(pts[0].hk_odds)} → {fmtOdds(pts[pts.length - 1].hk_odds)}
        </span>
        <span>
          {pts[0].time}–{pts[pts.length - 1].time}
        </span>
      </div>
    </div>
  );
};

export const RaceOverview: React.FC<RaceOverviewProps> = ({
  race,
  meetingDate,
  venue,
  venueZh,
  dataMode,
  telemetry,
  dailyCap,
  totalDailyArmed,
  empiricalBias,
  intradayForm,
  lang,
  onLockT2m,
  locking,
  onOpenBetBuilder,
  onToast,
}) => {
  const [sortKey, setSortKey] = useState<SortKey>('p_final');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');
  const [tableDensity, setTableDensity] = useState<TableDensity>('compact');
  const [picksView, setPicksView] = useState<'blend' | 'sixd' | 'value'>('blend');
  const [showQuantDetails, setShowQuantDetails] = useState<boolean>(false);
  const [showFinishersTable, setShowFinishersTable] = useState<boolean>(false);

  const abnormalPlaceNos = useMemo(
    () => race.runners.filter(isAbnormalPlaceFlow).map((r) => r.horse_no),
    [race.runners],
  );

  const getRunnerSignals = (r: Runner): string[] => {
    const sigs: string[] = [];
    if (isAbnormalPlaceFlow(r)) sigs.push('ABNORMAL_PLACE_FLOW');
    if (r.six_d?.dual_resonance) sigs.push('DUAL_RESONANCE');
    if (r.steam_tag === 'STEAM') sigs.push('STEAM');
    if (r.late_drifter_haircut || r.six_d?.late_drift_5pct) sigs.push('DRIFT');
    if (
      r.advanced_profile?.avg_final_400m_vs_field !== null &&
      r.advanced_profile?.avg_final_400m_vs_field !== undefined &&
      r.advanced_profile.avg_final_400m_vs_field >= 0.15
    ) {
      sigs.push('FAST_FINISH_SECTIONAL');
    }
    if (r.rating_delta !== undefined && r.rating_delta <= -2) {
      sigs.push(`RATING_DROP_${Math.abs(r.rating_delta)}`);
    }
    if (r.role === 'FADED_FAV') sigs.push('FADED_FAV');
    return sigs;
  };

  const handleCopyRaceJson = async () => {
    const payload = {
      meeting_date: meetingDate ?? '',
      venue: venue ?? race.venue,
      venue_zh: venueZh ?? (race.venue === 'HV' ? '跑馬地' : '沙田'),
      data_mode: dataMode ?? 'HKJC_LIVE',
      race_no: race.race_no,
      race_name: race.race_name,
      race_name_zh: race.race_name_zh,
      post_time_hkt: race.post_time_hkt,
      class_zh: race.class_zh,
      rating_band: race.rating_band,
      distance: race.distance,
      surface: race.surface,
      rail_config: race.rail_config,
      going_zh: race.going_zh,
      pace_regime_zh: race.pace_regime_zh,
      race_status: race.race_status,
      weights: race.weights,
      telemetry: telemetry ?? null,
      official_result: race.official_result ?? null,
      runners: race.runners.map((r) => ({
        horse_no: r.horse_no,
        horse_name_zh: r.horse_name_zh,
        horse_name: r.horse_name,
        brand_code: r.brand_code,
        draw: r.draw,
        jockey_zh: r.jockey_zh,
        trainer_zh: r.trainer_zh,
        wt: r.wt,
        official_rating: r.official_rating,
        running_style: r.running_style,
        ih_index_v1: r.ih_index_v1,
        p_model: r.p_model,
        p_public: r.p_public,
        p_final: r.p_final,
        p_place: r.p_place,
        tote_odds: r.tote_odds,
        place_odds: r.place_odds ?? null,
        expected_value: r.expected_value,
        place_ev: r.place_ev ?? null,
        abnormal_place_flow: isAbnormalPlaceFlow(r),
        signals: getRunnerSignals(r),
        six_d_total_12: r.six_d?.total_12 ?? null,
        six_d_role: r.six_d?.six_d_role ?? null,
        last_6_runs: r.last_6_runs,
      })),
    };
    const text = JSON.stringify(payload, null, 2);
    try {
      await navigator.clipboard.writeText(text);
      onToast?.(
        t(lang, `已複製 R${race.race_no} 完整 JSON（${race.runners.length} 匹馬）`, `Copied R${race.race_no} full JSON (${race.runners.length} runners)`),
        'ok',
      );
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
      onToast?.(
        t(lang, `已複製 R${race.race_no} 完整 JSON（${race.runners.length} 匹馬）`, `Copied R${race.race_no} full JSON (${race.runners.length} runners)`),
        'ok',
      );
    }
  };

  const lock = race.pre_race_lock;
  const offRes = race.official_result;
  const resEv = race.result_evaluation;

  // Derive the calm 1 Banker + 4 Legs strip (immutable lock takes strict priority;
  // never force a faded favorite into the Banker slot when no value_anchor exists)
  const heroPicks = useMemo(() => {
    const byNo = new Map(race.runners.map((r) => [r.horse_no, r]));
    if (lock && lock.banker_no !== null) {
      const b = byNo.get(lock.banker_no);
      const ls = lock.legs.map((l) => byNo.get(l.horse_no)).filter((x): x is Runner => Boolean(x));
      if (b) return { isLocked: true, noSteadyBanker: false, banker: b, legs: ls.slice(0, 4) };
    }
    const sorted = [...race.runners].sort((a, b) => b.p_final - a.p_final);
    if (race.strategy.value_anchor) {
      const banker = byNo.get(race.strategy.value_anchor.horse_no) ?? sorted[0];
      if (!banker) return { isLocked: false, noSteadyBanker: false, banker: null, legs: [] as Runner[] };
      const legs = sorted.filter((r) => r.horse_no !== banker.horse_no).slice(0, 4);
      return { isLocked: false, noSteadyBanker: false, banker, legs };
    }
    if (race.strategy.fade_favorite) {
      return { isLocked: false, noSteadyBanker: true, banker: null, legs: sorted.slice(0, 5) };
    }
    const banker = sorted[0];
    if (!banker) return { isLocked: false, noSteadyBanker: false, banker: null, legs: [] as Runner[] };
    const legs = sorted.filter((r) => r.horse_no !== banker.horse_no).slice(0, 4);
    return { isLocked: false, noSteadyBanker: false, banker, legs };
  }, [race.runners, race.strategy.value_anchor, race.strategy.fade_favorite, lock]);

  // Strictly blind 6D 12-point Top 5 picks
  const sixDPicks = useMemo(() => {
    return [...race.runners]
      .sort((a, b) => {
        const diff = (b.six_d?.total_12 ?? 0) - (a.six_d?.total_12 ?? 0);
        if (Math.abs(diff) > 1e-4) return diff;
        return (a.six_d?.blind_rank ?? 99) - (b.six_d?.blind_rank ?? 99);
      })
      .slice(0, 5);
  }, [race.runners]);

  // Pure Model Value / Dark-Horse picks: rank viable runners by Model-Only EV (p_model * tote_odds)
  const darkHorsePicks = useMemo(() => {
    const modelEv = (r: Runner) => r.p_model * Math.max(r.tote_odds || 0, 1);
    const viable = race.runners.filter((r) => r.p_model >= 0.055 && r.tote_odds > 0 && r.tote_odds <= 45);
    const pool = viable.length >= 5 ? viable : race.runners;
    return [...pool]
      .sort((a, b) => {
        const diff = modelEv(b) - modelEv(a);
        if (Math.abs(diff) > 1e-4) return diff;
        return b.p_model - a.p_model;
      })
      .slice(0, 5);
  }, [race.runners]);

  const darkHorseNoSet = useMemo(() => new Set(darkHorsePicks.map((r) => r.horse_no)), [darkHorsePicks]);

  const [selectedHorseNo, setSelectedHorseNo] = useState<number>(() => {
    return heroPicks.banker?.horse_no ?? heroPicks.legs[0]?.horse_no ?? race.runners[0]?.horse_no ?? 1;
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
  const lockedBankerNo = lock?.banker_no ?? resEv?.banker_no ?? heroPicks.banker?.horse_no ?? null;
  const lockedLegList = lock
    ? lock.legs.map((l) => l.horse_no)
    : resEv?.legs ?? heroPicks.legs.map((l) => l.horse_no);
  const lockedLegSet = new Set(lockedLegList);
  const finishPosByNo = useMemo(() => {
    const m = new Map<number, number>();
    if (offRes) {
      for (const f of offRes.finishers) {
        if (f.pos !== null) m.set(f.horse_no, f.pos);
      }
    }
    return m;
  }, [offRes]);
  const hasAus = useMemo(() => race.runners.some((x) => x.aus_odds !== null), [race.runners]);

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

  const rankBadgeZh = (pos: number | undefined) => {
    if (pos === 1) return t(lang, '冠', '1st');
    if (pos === 2) return t(lang, '亞', '2nd');
    if (pos === 3) return t(lang, '季', '3rd');
    if (pos === 4) return t(lang, '殿', '4th');
    return null;
  };

  const materialFactors = activeRunner
    ? Object.entries(activeRunner.stage1_components).filter(([, val]) => Math.abs(val) >= 0.05)
    : [];
  const negligibleFactors = activeRunner
    ? Object.entries(activeRunner.stage1_components).filter(([, val]) => Math.abs(val) < 0.05)
    : [];

  return (
    <div>
      {/* 1. Compact Serene Official Result Panel (only for FINISHED races) */}
      {offRes && (
        <section className="panel result-panel">
          <div className="panel-header" style={{ flexWrap: 'wrap', gap: 8 }}>
            <h2 className="panel-title">
              <Trophy size={14} className="text-emerald" />
              <span>
                {t(
                  lang,
                  `官方完場賽果 · 前四名 ${offRes.top4.join(' - ')}`,
                  `Official Result · Top 4: ${offRes.top4.join(' - ')}`,
                )}
              </span>
              <span className="tag tag-emerald">{t(lang, '已永久歸檔', 'Archived')}</span>
              {offRes.sectional_synced ? (
                <span className="tag tag-sky">{t(lang, '分段已回饋', 'Sectionals Synced')}</span>
              ) : null}
            </h2>

            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 5 }}>
              {resEv?.banker_won && (
                <span className="tag tag-amber">
                  {t(lang, `中獨贏 $${resEv.winner_win_div ?? '—'}`, `WIN $${resEv.winner_win_div ?? '—'}`)}
                </span>
              )}
              {resEv && !resEv.banker_won && resEv.banker_placed && (
                <span className="tag tag-sky">{t(lang, '膽馬入三甲', 'Banker Placed')}</span>
              )}
              {resEv?.qin_1b4l_hit && (
                <span className="tag tag-emerald">{t(lang, `中連贏 $${resEv.qin_1b4l_return}`, `QIN $${resEv.qin_1b4l_return}`)}</span>
              )}
              {resEv && resEv.qpl_1b4l_hits > 0 && (
                <span className="tag tag-emerald">
                  {t(lang, `位置Q ×${resEv.qpl_1b4l_hits} $${resEv.qpl_1b4l_return}`, `QPL ×${resEv.qpl_1b4l_hits} $${resEv.qpl_1b4l_return}`)}
                </span>
              )}
              {resEv?.tri_1b4l_hit && (
                <span className="tag tag-amber">{t(lang, `中單T $${resEv.tri_1b4l_return}`, `TRI $${resEv.tri_1b4l_return}`)}</span>
              )}
              {resEv && !resEv.has_pre_race_lock && (
                <span className="tag tag-muted">{t(lang, '完場補算檢核', 'Post-race Est')}</span>
              )}
              <button
                type="button"
                className="btn"
                style={{ padding: '2px 8px', fontSize: 10.5 }}
                onClick={() => setShowFinishersTable((v) => !v)}
              >
                {showFinishersTable
                  ? t(lang, '收起名次', 'Hide Order')
                  : t(lang, `展開全部 ${offRes.finishers.length} 匹完整名次`, `All ${offRes.finishers.length} Finishers`)}
                {showFinishersTable ? <ChevronUp size={11} /> : <ChevronDown size={11} />}
              </button>
            </div>
          </div>

          <div className="panel-body" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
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
                        {isB && (
                          <span className="tag tag-amber" style={{ marginLeft: 5 }}>
                            {t(lang, '膽', 'B')}
                          </span>
                        )}
                        {!isB && isL && (
                          <span className="tag tag-sky" style={{ marginLeft: 5 }}>
                            {t(lang, '腳', 'L')}
                          </span>
                        )}
                        <span className="mono text-muted" style={{ marginLeft: 'auto', fontSize: 10.5 }}>
                          {f.win_odds ?? '—'}x
                        </span>
                      </div>
                      <div className="podium-horse">
                        <span className="mono">#{f.horse_no}</span> {f.horse_name_zh}
                      </div>
                      <div className="podium-meta mono">
                        {f.jockey_zh} · {f.draw ?? '—'}{t(lang, '檔', 'D')} · {f.finish_time}
                        {f.running_pos ? ` · ${f.running_pos}` : ''}
                      </div>
                    </div>
                  );
                })}
            </div>

            {/* Single-row 9-pool dividends strip on desktop */}
            <div className="dividend-grid">
              {DIVIDEND_ORDER.map(([code, label]) => {
                const list = offRes.dividends[code] || [];
                if (!list.length) return null;
                return (
                  <div key={code} className="dividend-card">
                    <div className="dividend-pool">{label}</div>
                    {list.map((d, idx) => (
                      <div key={`${code}-${idx}`} className="dividend-row mono">
                        <span className="text-muted">{d.comb}</span>
                        <strong className="text-emerald">
                          ${d.dividend.toLocaleString('en-US', { minimumFractionDigits: d.dividend % 1 === 0 ? 0 : 1, maximumFractionDigits: 1 })}
                        </strong>
                      </div>
                    ))}
                  </div>
                );
              })}
            </div>

            {/* Full 14-horse Finishing Order (collapsed by default for calm overview) */}
            {showFinishersTable && (
              <div className="table-scroll" style={{ borderTop: '1px solid var(--border-subtle)', paddingTop: 8 }}>
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>{t(lang, '名次', 'Pos')}</th>
                      <th>{t(lang, '馬號 / 馬名', 'Horse')}</th>
                      <th>{t(lang, '騎師 / 練馬師', 'J / T')}</th>
                      <th className="num-col">{t(lang, '檔', 'Dr')}</th>
                      <th>{t(lang, '距離', 'Margin')}</th>
                      <th>{t(lang, '沿途走位', 'Run Pos')}</th>
                      <th className="num-col">{t(lang, '時間', 'Time')}</th>
                      <th className="num-col">{t(lang, '賠率', 'Odds')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {offRes.finishers.map((f) => {
                      const isB = lockedBankerNo === f.horse_no;
                      const isL = lockedLegSet.has(f.horse_no);
                      return (
                        <tr
                          key={`fin-${f.horse_no}-${f.pos_label}`}
                          className={isB ? 'res-row-banker' : isL ? 'res-row-leg' : ''}
                          onClick={() => setSelectedHorseNo(f.horse_no)}
                        >
                          <td className="mono" style={{ fontWeight: 700 }}>{f.pos_label}</td>
                          <td>
                            <span className="mono" style={{ fontWeight: 700, marginRight: 5 }}>#{f.horse_no}</span>
                            <strong>{f.horse_name_zh}</strong>
                            {isB && <span className="tag tag-amber" style={{ marginLeft: 5 }}>{t(lang, '膽', 'B')}</span>}
                            {!isB && isL && <span className="tag tag-sky" style={{ marginLeft: 5 }}>{t(lang, '腳', 'L')}</span>}
                          </td>
                          <td style={{ fontSize: 11, color: 'var(--text-secondary)' }}>{f.jockey_zh} / {f.trainer_zh}</td>
                          <td className="num-col">{f.draw ?? '—'}</td>
                          <td className="mono" style={{ fontSize: 11 }}>{f.margin || '—'}</td>
                          <td className="mono" style={{ fontSize: 11 }}>{f.running_pos || '—'}</td>
                          <td className="num-col">{f.finish_time || '—'}</td>
                          <td className="num-col">{f.win_odds !== null ? f.win_odds.toFixed(1) : '—'}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </section>
      )}

      {/* 1b. Compact Intraday Track Bias & Jockey/Trainer Form Strip */}
      {(() => {
        const isStraightRace =
          race.venue === 'ST' && race.surface === 'Turf' && Number(race.distance) === 1000;
        const empSurf = isStraightRace
          ? empiricalBias?.Turf_Straight ?? empiricalBias?.Turf
          : empiricalBias?.[race.surface];
        const bucketLabel = isStraightRace
          ? t(lang, '草地直路1000m', 'Turf 1000m Str')
          : race.surface === 'AWT'
          ? t(lang, '泥地AWT', 'AWT')
          : t(lang, '草地轉彎', 'Turf Bend');
        const hotJ = (intradayForm?.top_jockeys ?? []).slice(0, 3);
        const hotT = (intradayForm?.top_trainers ?? []).slice(0, 2);
        const hasTrack = Boolean(empSurf && empSurf.today_n > 0);
        const hasForm = Boolean(intradayForm && intradayForm.finished_races > 0);
        if (!hasTrack && !hasForm) return null;

        const railVal = empSurf?.theta_rail ?? 0;
        const paceVal = empSurf?.theta_pace ?? 0;
        const railDesc =
          railVal >= 0.08
            ? t(lang, '偏利內檔', 'Inner rail')
            : railVal <= -0.08
            ? t(lang, '偏利外檔', 'Outer rail')
            : t(lang, '檔位中性', 'Neutral draw');
        const paceDesc =
          paceVal >= 0.08
            ? t(lang, '利前領/放頭', 'Leader/on-pace')
            : paceVal <= -0.08
            ? t(lang, '利後上追趕', 'Closers favored')
            : t(lang, '步速中性', 'Neutral pace');

        return (
          <div className="intraday-form-strip" aria-label="Intraday Track and Form">
            <div className="intraday-form-group">
              <span style={{ fontWeight: 700, color: 'var(--text-primary)' }}>
                {t(lang, `當日形勢 · ${bucketLabel}`, `Today's Bias · ${bucketLabel}`)}
              </span>
              {hasTrack && empSurf ? (
                <>
                  <span className="intraday-chip mono">
                    {t(lang, `n=${empSurf.today_n}場`, `n=${empSurf.today_n}`)}
                  </span>
                  <span className={`intraday-chip ${Math.abs(railVal) >= 0.08 ? 'text-sky' : 'text-secondary'}`}>
                    {railDesc} ({railVal >= 0 ? '+' : ''}
                    {railVal.toFixed(2)})
                  </span>
                  <span className={`intraday-chip ${Math.abs(paceVal) >= 0.08 ? 'text-amber' : 'text-secondary'}`}>
                    {paceDesc} ({paceVal >= 0 ? '+' : ''}
                    {paceVal.toFixed(2)})
                  </span>
                </>
              ) : (
                <span className="text-muted">
                  {t(lang, '本跑道組別未有完場樣本', 'No finished races on this bucket yet')}
                </span>
              )}
            </div>
            {hasForm && (hotJ.length > 0 || hotT.length > 0) && (
              <div className="intraday-form-group">
                {hotJ.length > 0 && (
                  <>
                    <span className="text-muted">{t(lang, '騎師手風', 'Hot J')}</span>
                    {hotJ.map((j) => (
                      <span key={`hj-${j.name}`} className="intraday-chip mono">
                        <span>{j.name}</span>
                        <span className="text-muted">
                          {j.wins}-{j.seconds}-{j.thirds}
                        </span>
                        <span className={j.form_pts >= 0 ? 'text-emerald' : 'text-coral'}>
                          {j.form_pts >= 0 ? '+' : ''}
                          {j.form_pts.toFixed(2)}
                        </span>
                      </span>
                    ))}
                  </>
                )}
                {hotT.length > 0 && (
                  <>
                    <span className="text-muted" style={{ marginLeft: 4 }}>
                      {t(lang, '練馬師', 'Hot T')}
                    </span>
                    {hotT.map((tr) => (
                      <span key={`ht-${tr.name}`} className="intraday-chip mono">
                        <span>{tr.name}</span>
                        <span className="text-muted">
                          {tr.wins}-{tr.seconds}-{tr.thirds}
                        </span>
                        <span className={tr.form_pts >= 0 ? 'text-emerald' : 'text-coral'}>
                          {tr.form_pts >= 0 ? '+' : ''}
                          {tr.form_pts.toFixed(2)}
                        </span>
                      </span>
                    ))}
                  </>
                )}
              </div>
            )}
          </div>
        );
      })()}

      {/* 2. Hero 5-Card Strip: Tri View (融合版 vs 六維盲評 12分 vs 值博黑馬) */}
      {(heroPicks.banker || heroPicks.legs.length > 0 || darkHorsePicks.length > 0 || sixDPicks.length > 0) && (() => {
        const sdSum = race.six_d_summary;
        const marginLabelZh =
          sdSum?.margin_tier === 'ADVANTAGE'
            ? '優勢場'
            : sdSum?.margin_tier === 'TIGHT'
            ? '膠著混戰'
            : '均衡場';
        const overlayLabelZh =
          sdSum?.overlay_tier === 'HIGH'
            ? '高 Overlay'
            : sdSum?.overlay_tier === 'LOW'
            ? '低 Overlay'
            : '中 Overlay';
        const structLabelZh =
          sdSum?.structure === 'knife+banker'
            ? '雙開'
            : sdSum?.structure === 'banker'
            ? '單膽'
            : sdSum?.structure === 'knife'
            ? '單刀'
            : '空場避戰';
        return (
        <section className="picks-section" aria-label="Banker and 4 Legs">
          <div className="picks-section-head" style={{ flexWrap: 'wrap', gap: 8 }}>
            <span className="picks-section-title" style={{ flexWrap: 'wrap', gap: 6 }}>
              {picksView === 'value' ? (
                <TrendingUp size={12} className="text-emerald" />
              ) : picksView === 'sixd' ? (
                <ShieldCheck size={12} className="text-sky" />
              ) : heroPicks.isLocked ? (
                <Lock size={12} className="text-amber" />
              ) : heroPicks.noSteadyBanker ? (
                <AlertTriangle size={12} className="text-coral" />
              ) : (
                <ShieldCheck size={12} className="text-sky" />
              )}
              <span>
                {picksView === 'sixd'
                  ? t(
                      lang,
                      `R${race.race_no} 六維盲評 12 分（${structLabelZh} $${sdSum?.suggested_stake_hkd ?? 0} · ${marginLabelZh} · ${overlayLabelZh}）`,
                      `R${race.race_no} 6D Blind 12pt (${sdSum?.structure ?? 'PASS'} $${sdSum?.suggested_stake_hkd ?? 0})`,
                    )
                  : picksView === 'value'
                  ? t(
                      lang,
                      `R${race.race_no} 值博黑馬版（按純模型 EV 排序 · 未經多季迴歸校準）`,
                      `R${race.race_no} Value / Dark-Horse (Model-Only EV · Uncalibrated Reference)`,
                    )
                  : heroPicks.isLocked && lock
                  ? t(
                      lang,
                      `R${race.race_no} 臨場作實膽腳（T-${lock.minutes_before_post?.toFixed(1) ?? '3-5'}m · ${fmtLockedTime(lock.locked_at)}）`,
                      `R${race.race_no} Locked Picks (T-${lock.minutes_before_post?.toFixed(1) ?? '3-5'}m · ${fmtLockedTime(lock.locked_at)})`,
                    )
                  : heroPicks.noSteadyBanker
                  ? t(
                      lang,
                      `R${race.race_no} 無穩膽（建議飛大熱 · 以下為融合前 5 候選）`,
                      `R${race.race_no} No Steady Banker (Fade Fav · Top 5 Blended Candidates)`,
                    )
                  : t(lang, `R${race.race_no} 膽馬 ＋ 4 隻配腳（連贏 / 二重彩 / 單T / 四重彩）`, `R${race.race_no} Banker + 4 Legs`)}
              </span>
              {picksView === 'sixd' && sdSum && sdSum.draw_cliff.status !== 'NONE' && (
                <span className="tag tag-coral" title={sdSum.draw_cliff.note_zh}>
                  {sdSum.draw_cliff.status === 'INNER_DEAD'
                    ? t(lang, `內檔斷層 -1.75`, `Inner Cliff -1.75`)
                    : t(lang, `外檔斷層 -1.75`, `Outer Cliff -1.75`)}
                </span>
              )}
            </span>

            <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
              <div className="density-toggle" role="group" aria-label="Picks View">
                <button
                  id="picks-view-blend-btn"
                  type="button"
                  className={`seg-btn ${picksView === 'blend' ? 'active' : ''}`}
                  onClick={() => setPicksView('blend')}
                >
                  {t(lang, `融合版 α${(w.alpha * 100).toFixed(0)}%`, `Blend α${(w.alpha * 100).toFixed(0)}%`)}
                </button>
                <button
                  id="picks-view-sixd-btn"
                  type="button"
                  className={`seg-btn ${picksView === 'sixd' ? 'active' : ''}`}
                  onClick={() => setPicksView('sixd')}
                >
                  {t(lang, '六維盲評 12分', '6D Blind 12pt')}
                </button>
                <button
                  id="picks-view-value-btn"
                  type="button"
                  className={`seg-btn ${picksView === 'value' ? 'active' : ''}`}
                  onClick={() => setPicksView('value')}
                >
                  {t(lang, '值博黑馬', 'Value / Dark Horse')}
                </button>
              </div>
              <span className="mono" style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                {picksView === 'sixd'
                  ? t(
                      lang,
                      `分差 Top1-3: ${sdSum?.margin_gap_1_3.toFixed(2) ?? '—'} · 先盲評後揭賠率`,
                      `Gap 1-3: ${sdSum?.margin_gap_1_3.toFixed(2) ?? '—'} · Blind 12pt`,
                    )
                  : picksView === 'value'
                  ? t(lang, '篩選：模型≥5.5% · 賠率≤45x', 'Filter: Mod≥5.5% · Odds≤45x')
                  : `${t(lang, '模型 α', 'Model α')} ${(w.alpha * 100).toFixed(0)}% · ${t(lang, '彩池 γ', 'Pool γ')} ${(w.gamma * 100).toFixed(0)}%`}
                {race.pool_investments && (race.pool_investments.WIN || race.pool_investments.QIN)
                  ? ` · ${t(lang, '彩池', 'Pool')} ${fmtHkd((race.pool_investments.WIN || 0) + (race.pool_investments.PLA || 0) + (race.pool_investments.QIN || 0) + (race.pool_investments.FCT || 0))}`
                  : ''}
              </span>
            </div>
          </div>

          <div className="picks-strip">
            {(picksView === 'sixd'
              ? sixDPicks
              : picksView === 'value'
              ? darkHorsePicks
              : heroPicks.banker
              ? [heroPicks.banker, ...heroPicks.legs]
              : heroPicks.legs
            ).map((r, idx) => {
              const isSixDMode = picksView === 'sixd';
              const isValueMode = picksView === 'value';
              const sd = r.six_d;
              const isBanker = !isValueMode && !isSixDMode && !heroPicks.noSteadyBanker && idx === 0;
              const isSixDBanker = isSixDMode && sd?.six_d_role === 'OFFICIAL_BANKER';
              const isDarkHorseTop = isValueMode && idx === 0;
              const isFadedCard =
                !isValueMode &&
                !isSixDMode &&
                heroPicks.noSteadyBanker &&
                r.horse_no === race.strategy.public_favorite?.horse_no;
              const isSel = activeRunner?.horse_no === r.horse_no;
              const finPos = finishPosByNo.get(r.horse_no);
              const finLabel = rankBadgeZh(finPos);
              const modelEv = r.p_model * Math.max(r.tote_odds || 0, 0);
              const modelMarketRatio = r.p_model / Math.max(r.p_public, 1e-4);
              const sdRoleZh =
                sd?.six_d_role === 'OFFICIAL_BANKER'
                  ? t(lang, '正式膽', 'BANKER')
                  : sd?.six_d_role === 'OPINION_BANKER'
                  ? t(lang, '意見膽', 'OPINION')
                  : sd?.six_d_role === 'COMPLEMENTARY_KNIFE'
                  ? t(lang, '互補刀', 'KNIFE')
                  : sd?.six_d_role === 'SMART_PLACE_LEG'
                  ? t(lang, '聰明腳', 'SMART P')
                  : sd && sd.blind_rank <= 3
                  ? 'Focus3'
                  : t(lang, `盲評${sd?.blind_rank ?? idx + 1}`, `#${sd?.blind_rank ?? idx + 1}`);
              const sdTagClass =
                sd?.six_d_role === 'OFFICIAL_BANKER'
                  ? 'tag-amber'
                  : sd?.six_d_role === 'OPINION_BANKER'
                  ? 'tag-coral'
                  : sd?.six_d_role === 'COMPLEMENTARY_KNIFE'
                  ? 'tag-sky'
                  : sd?.six_d_role === 'SMART_PLACE_LEG'
                  ? 'tag-emerald'
                  : 'tag-muted';
              return (
                <button
                  key={`${picksView}-${r.horse_no}`}
                  type="button"
                  className={`pick-card ${isBanker ? 'banker' : ''} ${isSixDBanker ? 'sixd-banker' : ''} ${isDarkHorseTop ? 'dark-horse' : ''} ${isSel ? 'selected' : ''}`}
                  onClick={() => setSelectedHorseNo(r.horse_no)}
                >
                  <div className="pick-card-top">
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                      {isSixDMode ? (
                        <span className={`tag ${sdTagClass}`}>{sdRoleZh}</span>
                      ) : isValueMode ? (
                        <span className={`tag ${isDarkHorseTop ? 'tag-emerald' : 'tag-sky'}`}>
                          {isDarkHorseTop ? t(lang, '黑馬膽', 'VALUE #1') : t(lang, `值博 ${idx + 1}`, `V${idx + 1}`)}
                        </span>
                      ) : heroPicks.noSteadyBanker ? (
                        <span className={`tag ${isFadedCard ? 'tag-coral' : 'tag-muted'}`}>
                          {isFadedCard ? t(lang, '飛大熱', 'FADED') : t(lang, `候選 ${idx + 1}`, `C${idx + 1}`)}
                        </span>
                      ) : (
                        <span className={`tag ${isBanker ? 'tag-amber' : 'tag-muted'}`}>
                          {isBanker
                            ? heroPicks.isLocked
                              ? t(lang, '作實膽', 'LOCKED')
                              : t(lang, '膽', 'BANKER')
                            : t(lang, `腳 ${idx}`, `L${idx}`)}
                        </span>
                      )}
                      {isSixDMode && sd?.dual_resonance && (
                        <span className="tag tag-emerald">{t(lang, '★ 共振', '★ SYNC')}</span>
                      )}
                      {isAbnormalPlaceFlow(r) && (
                        <span className="tag tag-smart-place">{t(lang, '⚠️ 異常位飛', '⚠️ SmartP')}</span>
                      )}
                      {finLabel && (
                        <span className={`tag ${finPos === 1 ? 'tag-amber' : 'tag-emerald'}`}>{finLabel}</span>
                      )}
                    </span>
                    <span className="mono">
                      {r.draw}{t(lang, '檔', 'D')} · {STYLE_LABELS[r.running_style]?.[lang] ?? r.running_style}
                    </span>
                  </div>

                  <div className="pick-card-mid">
                    <span className="pick-num-box">#{r.horse_no}</span>
                    <div className="pick-prob-block">
                      <div className="pick-prob-main">
                        {isSixDMode
                          ? `${sd ? sd.total_12.toFixed(2) : '—'} / 12`
                          : isValueMode
                          ? fmtPct(r.p_model, 1)
                          : fmtPct(r.p_final, 1)}
                      </div>
                      <div className="pick-prob-sub">
                        {isSixDMode
                          ? t(lang, `盲評 #${sd?.blind_rank ?? '—'}`, `Blind #${sd?.blind_rank ?? '—'}`)
                          : isValueMode
                          ? `${t(lang, '大眾', 'Mkt')} ${fmtPct(r.p_public, 1)}`
                          : `${t(lang, '模型', 'Mod')} ${fmtPct(r.p_model, 1)}`}
                      </div>
                    </div>
                  </div>

                  <div>
                    <div className="pick-horse-name">{t(lang, r.horse_name_zh, r.horse_name)}</div>
                    <div className="pick-connections">
                      {t(lang, `${r.jockey_zh} / ${r.trainer_zh}`, `${r.jockey} / ${r.trainer}`)}
                    </div>
                  </div>

                  <div className="pick-card-foot">
                    {isSixDMode ? (
                      <span>
                        {sd?.anti_bias_excluded ? (
                          <span className="text-coral" style={{ fontWeight: 700 }}>{t(lang, '斷層扣分', 'Cliff')}</span>
                        ) : sd?.smart_place_flag ? (
                          <span className="text-sky" style={{ fontWeight: 700 }}>{t(lang, '聰明位', 'SmartP')}</span>
                        ) : sd?.late_drift_5pct ? (
                          <span className="text-coral" style={{ fontWeight: 700 }}>{t(lang, '回飛>5%', 'Drift')}</span>
                        ) : (
                          <span>{t(lang, '評級', 'Tier')} <strong>{sd?.qual_tier ?? '—'}</strong></span>
                        )}
                      </span>
                    ) : isValueMode ? (
                      <span>
                        {t(lang, '模EV', 'ModEV')}{' '}
                        <strong className={modelEv >= 1.1 ? 'text-emerald' : 'text-sky'}>
                          {modelEv.toFixed(2)}x
                        </strong>
                        <span className="text-muted" style={{ marginLeft: 3 }}>
                          ({modelMarketRatio.toFixed(1)}×)
                        </span>
                      </span>
                    ) : (
                      <span>
                        {t(lang, '合理', 'Fair')} <strong>{fmtOdds(r.fair_win_odds)}</strong>
                      </span>
                    )}
                    <span>
                      {t(lang, '獨', 'W')} <strong>{fmtOdds(r.tote_odds)}</strong>
                    </span>
                    <span>
                      {hasAus ? 'AU' : t(lang, '位', 'P')}{' '}
                      <strong>{hasAus ? fmtOdds(r.aus_odds) : fmtOdds(r.place_odds)}</strong>
                    </span>
                  </div>
                </button>
              );
            })}
          </div>
        </section>
        );
      })()}

      {/* 3. Single-Line Action Call Bar (with progressive disclosure for Quant Details) */}
      <div className="action-call-bar">
        <div className="action-call-left">
          <span
            className={`tag ${
              offRes
                ? 'tag-emerald'
                : heroPicks.isLocked
                ? 'tag-amber'
                : st.decision_status === 'GO'
                ? 'tag-emerald'
                : st.decision_status === 'WATCHLIST'
                ? 'tag-amber'
                : 'tag-sky'
            }`}
          >
            {t(lang, '策略摘要', 'Action Call')}
          </span>
          {heroPicks.banker ? (
            <span className="mono">
              <strong>{t(lang, '膽', 'B')} #{heroPicks.banker.horse_no}</strong>
              {heroPicks.legs.length > 0 && (
                <>
                  {' '}
                  / {t(lang, '腳', 'L')} {heroPicks.legs.map((l) => `#${l.horse_no}`).join(', ')}
                </>
              )}
            </span>
          ) : heroPicks.noSteadyBanker ? (
            <span className="mono text-coral">
              <strong>{t(lang, '無穩膽', 'No Banker')}</strong>
            </span>
          ) : null}
          <span>·</span>
          <span>
            {st.decision_status === 'PASS'
              ? t(lang, '無高於門檻正 EV（觀望 $0）', 'No EV+ edge (PASS $0)')
              : `${t(lang, stratLabel.zh, stratLabel.en)} · ${st.portfolio_tickets.length} ${t(lang, '注', 'tix')} ${fmtHkd(st.total_armed_stake_hkd > 0 ? st.total_armed_stake_hkd : st.total_preview_stake_hkd)}`}
          </span>
          {st.fade_favorite && (
            <span className="tag tag-coral">{t(lang, '建議飛大熱', 'Fade Fav')}</span>
          )}
          {race.six_d_summary?.drift_warning_zh && (
            <span className="tag tag-coral">{race.six_d_summary.drift_warning_zh}</span>
          )}
          {abnormalPlaceNos.length > 0 && (
            <span className="tag tag-smart-place">
              {t(
                lang,
                `⚠️ 異常位飛 ${abnormalPlaceNos.map((n) => `#${n}`).join('/')}`,
                `⚠️ Smart Place ${abnormalPlaceNos.map((n) => `#${n}`).join('/')}`,
              )}
            </span>
          )}
          {!offRes && !heroPicks.isLocked && (
            <>
              <span>·</span>
              <span style={{ color: 'var(--text-muted)' }}>
                {t(lang, '開跑前 3–5 分鐘自動作實', 'Auto-locks T-5m to T-3m')}
              </span>
            </>
          )}
        </div>

        <div className="action-call-right">
          <button
            id="copy-race-json-btn"
            type="button"
            className="btn no-print"
            onClick={handleCopyRaceJson}
            title={t(lang, '複製此場全部馬匹量化 JSON 數據', 'Copy full race quantitative JSON')}
          >
            <Copy size={12} />
            <span>{t(lang, '複製完整 JSON', 'Copy Race JSON')}</span>
          </button>
          <button
            type="button"
            className="btn"
            onClick={() => setShowQuantDetails((v) => !v)}
          >
            <span>{t(lang, '量化詳情', 'Quant Details')}</span>
            {showQuantDetails ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
          </button>
          {onOpenBetBuilder && (
            <button type="button" className="btn no-print" onClick={onOpenBetBuilder}>
              <span>{t(lang, '投注部署 →', 'Bet Builder →')}</span>
            </button>
          )}
          <button
            id="lock-t2m-btn"
            type="button"
            className="btn btn-primary no-print"
            onClick={() => onLockT2m(race.race_no)}
            disabled={locking}
          >
            <Lock size={11} />
            <span>{locking ? t(lang, '鎖定中…', 'Locking…') : t(lang, '鎖定帳本', 'Lock Ledger')}</span>
          </button>
        </div>
      </div>

      {/* Expandable Quant Details Drawer (Alpha Bar + Kelly Portfolio + Fade-Fav Comparison) */}
      {showQuantDetails && (
        <div className="quant-drawer">
          <div className="alpha-strip">
            <div className="alpha-bar-wrap">
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11.5, fontWeight: 700 }}>
                <span>
                  {t(lang, '動態兩階段權重', 'Dynamic Stage-2 Fusion')}:{' '}
                  <span className="mono text-sky">α {(w.alpha * 100).toFixed(1)}%</span> ·{' '}
                  <span className="mono">γ {(w.gamma * 100).toFixed(1)}%</span> ·{' '}
                  <span className="mono text-amber">δ {(w.delta_weight * 100).toFixed(0)}%</span>
                </span>
                <span className="mono text-muted" style={{ fontSize: 11 }}>
                  {t(lang, '往績覆蓋', 'Speed Cov')} {(w.prior_speed_coverage * 100).toFixed(0)}%
                </span>
              </div>
              <div className="alpha-track">
                <div className="alpha-seg-model" style={{ width: `${w.alpha * 100}%` }} />
                <div className="alpha-seg-market" style={{ width: `${w.gamma * 100}%` }} />
              </div>
              <div className="alpha-reason">{t(lang, w.rationale_zh, w.rationale_en)}</div>
            </div>

            <div style={{ minWidth: 185 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, color: 'var(--text-secondary)' }}>
                <span>{t(lang, '全日注碼上限', 'Daily Cap')}</span>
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

          <div className="strategy-grid">
            <section className="panel">
              <div className="panel-header">
                <h2 className="panel-title">
                  <TrendingUp size={13} className={st.decision_status === 'PASS' ? 'text-muted' : 'text-emerald'} />
                  <span>{t(lang, '正 EV 凱利組合建議', 'Positive-EV Kelly Portfolio')}</span>
                  <span className={`tag ${st.decision_status === 'GO' ? 'tag-emerald' : st.decision_status === 'WATCHLIST' ? 'tag-amber' : 'tag-muted'}`}>
                    {st.decision_status}
                  </span>
                </h2>
              </div>
              <div className="panel-body">
                {st.portfolio_tickets.length === 0 ? (
                  <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                    {t(
                      lang,
                      `本場目前無組合高於最小 EV 門檻 (${st.effective_min_ev.toFixed(2)})。嚴格執行紀律：0 注觀望（PASS）。`,
                      `No tickets clear min EV gate (${st.effective_min_ev.toFixed(2)}). Strict PASS.`,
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
                            <span className="tag tag-coral" style={{ marginLeft: 5 }}>
                              {t(lang, '大熱正EV', 'Fav EV+')}
                            </span>
                          )}
                        </div>
                        <span className="mono text-secondary hide-sm">{fmtPct(tk.prob, 1)}</span>
                        <span className="mono">{fmtOdds(tk.odds)}x</span>
                        <span className="mono text-emerald hide-sm">EV {fmtEv(tk.ev)}</span>
                        <span className="mono" style={{ textAlign: 'right', fontWeight: 700 }}>
                          {tk.stake_hkd > 0 ? fmtHkd(tk.stake_hkd) : `${fmtHkd(tk.preview_stake_hkd)}*`}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </section>

            <section className="panel">
              <div className="panel-header">
                <h2 className="panel-title">
                  <AlertTriangle size={13} className={st.fade_favorite ? 'text-coral' : 'text-sky'} />
                  <span>{t(lang, '傳統大熱膽 vs TurfEdge 組合', 'Fav Banker vs TurfEdge')}</span>
                </h2>
              </div>
              <div className="panel-body">
                <div className="comparison-metrics">
                  <div className="metric-box">
                    <div className="metric-label">{t(lang, '大熱連贏 EV', 'Fav QIN EV')}</div>
                    <div className={`metric-value ${st.comparison.traditional_banker_avg_qin_ev >= 1 ? 'text-emerald' : 'text-coral'}`}>
                      {fmtEv(st.comparison.traditional_banker_avg_qin_ev)}
                    </div>
                    <div className="metric-sub">
                      #{st.public_favorite.horse_no} {t(lang, st.public_favorite.horse_name_zh, st.public_favorite.horse_name)}
                    </div>
                  </div>
                  <div className="metric-box">
                    <div className="metric-label">{t(lang, 'TurfEdge EV', 'TurfEdge EV')}</div>
                    <div className={`metric-value ${st.comparison.turfedge_portfolio_avg_ev >= 1 ? 'text-emerald' : 'text-muted'}`}>
                      {st.comparison.turfedge_portfolio_avg_ev > 0 ? fmtEv(st.comparison.turfedge_portfolio_avg_ev) : 'PASS'}
                    </div>
                    <div className="metric-sub">
                      {st.value_anchor ? `${t(lang, '膽', 'B')} #${st.value_anchor.horse_no}` : t(lang, '觀望', 'PASS')}
                    </div>
                  </div>
                  <div className="metric-box">
                    <div className="metric-label">{t(lang, 'EV 提升', 'Uplift')}</div>
                    <div className={`metric-value ${st.comparison.ev_uplift > 0 ? 'text-emerald' : 'text-muted'}`}>
                      {st.comparison.ev_uplift > 0 ? `+${(st.comparison.ev_uplift * 100).toFixed(0)}%` : '—'}
                    </div>
                    <div className="metric-sub">{t(lang, '相對 1B4L', 'vs 1B4L')}</div>
                  </div>
                </div>
                <div
                  style={{
                    fontSize: 11.5,
                    padding: '7px 9px',
                    borderRadius: 4,
                    background: st.fade_favorite ? 'var(--accent-coral-bg)' : 'var(--bg-canvas)',
                    border: `1px solid ${st.fade_favorite ? 'var(--accent-coral-border)' : 'var(--border-subtle)'}`,
                    color: 'var(--text-secondary)',
                  }}
                >
                  {st.fade_favorite
                    ? t(lang, st.fade_reasons_zh.join(' · '), st.fade_reasons_en.join(' · '))
                    : t(
                        lang,
                        `公眾大熱 #${st.public_favorite.horse_no} 定價未明顯過熱（EV ${fmtEv(st.public_favorite.expected_value)}）。`,
                        `Public fav #${st.public_favorite.horse_no} reasonably priced (EV ${fmtEv(st.public_favorite.expected_value)}).`,
                      )}
                </div>
              </div>
            </section>
          </div>
        </div>
      )}

      {/* 4. Asymmetric 2:1 Workspace: Full-Field Table + Selected Runner Inspector */}
      <div className="overview-grid">
        <section className="panel">
          <div className="panel-header">
            <h2 className="panel-title">
              <span>{t(lang, '全場馬匹評分與勝率', 'Full-Field Ratings & Win Chances')}</span>
              <span className="mono text-muted" style={{ fontWeight: 500, fontSize: 11 }}>
                {race.runners.length} {t(lang, '匹', 'starters')}
              </span>
            </h2>

            <div className="density-toggle" role="group" aria-label="Table Density">
              <button
                id="density-compact-btn"
                type="button"
                className={`seg-btn ${tableDensity === 'compact' ? 'active' : ''}`}
                onClick={() => setTableDensity('compact')}
              >
                {t(lang, '簡潔', 'Compact')}
              </button>
              <button
                id="density-full-btn"
                type="button"
                className={`seg-btn ${tableDensity === 'full' ? 'active' : ''}`}
                onClick={() => setTableDensity('full')}
              >
                {t(lang, '完整', 'Full')}
              </button>
            </div>
          </div>

          <div className="table-scroll">
            <table className={`data-table ${tableDensity}`}>
              <thead>
                <tr>
                  <th className="num-col sortable" onClick={() => handleSort('horse_no')} style={{ width: 34 }}>
                    #
                  </th>
                  <th className="sortable" onClick={() => handleSort('horse_no')}>
                    {t(lang, '馬匹 / 騎練', 'Horse / Connections')} <ArrowUpDown size={9} />
                  </th>
                  <th className="num-col sortable" onClick={() => handleSort('draw')}>
                    {t(lang, '檔', 'Dr')}
                  </th>
                  {tableDensity === 'full' && <th>{t(lang, '跑法', 'Style')}</th>}
                  <th className="num-col sortable" onClick={() => handleSort('ih_index_v1')}>
                    {t(lang, '評分', 'Rating')}
                  </th>
                  {tableDensity === 'full' && (
                    <>
                      <th className="num-col sortable" onClick={() => handleSort('p_model')}>
                        {t(lang, '模型%', 'Mod%')}
                      </th>
                      <th className="num-col sortable" onClick={() => handleSort('p_public')}>
                        {t(lang, '彩池%', 'Mkt%')}
                      </th>
                      <th className="num-col sortable" onClick={() => handleSort('p_place')}>
                        {t(lang, '位置%', 'Plc%')}
                      </th>
                    </>
                  )}
                  <th className="num-col sortable" onClick={() => handleSort('p_final')}>
                    {t(lang, '勝率', 'Win%')}
                  </th>
                  <th className="num-col sortable" onClick={() => handleSort('tote_odds')}>
                    {hasAus ? 'HK / AU' : t(lang, '獨贏 / 位置', 'WIN / PLA')}
                  </th>
                  <th className="num-col sortable" onClick={() => handleSort('expected_value')}>
                    {t(lang, 'EV / 訊號', 'EV / Signals')}
                  </th>
                </tr>
              </thead>
              <tbody>
                {sortedRunners.map((r) => {
                  const isSel = activeRunner?.horse_no === r.horse_no;
                  const isBanker = lockedBankerNo === r.horse_no;
                  const legIdx = lockedLegList.indexOf(r.horse_no);
                  const finPos = finishPosByNo.get(r.horse_no);
                  const finLabel = rankBadgeZh(finPos);
                  const evColor =
                    r.expected_value >= race.strategy.effective_min_ev
                      ? 'text-emerald'
                      : r.expected_value < 0.85
                      ? 'text-coral'
                      : 'text-primary';

                  // At most 1 quiet inline role badge
                  let roleBadge: React.ReactNode = null;
                  if (picksView === 'sixd' && r.six_d) {
                    const role = r.six_d.six_d_role;
                    if (role === 'OFFICIAL_BANKER') {
                      roleBadge = <span className="tag tag-amber">{t(lang, '正式膽', 'BANKER')}</span>;
                    } else if (role === 'OPINION_BANKER') {
                      roleBadge = <span className="tag tag-coral">{t(lang, '意見膽', 'OPINION')}</span>;
                    } else if (role === 'COMPLEMENTARY_KNIFE') {
                      roleBadge = <span className="tag tag-sky">{t(lang, '互補刀', 'KNIFE')}</span>;
                    } else if (role === 'SMART_PLACE_LEG') {
                      roleBadge = <span className="tag tag-emerald">{t(lang, '聰明腳', 'SMART P')}</span>;
                    } else if (r.six_d.blind_rank <= 3) {
                      roleBadge = <span className="tag tag-muted">F3</span>;
                    }
                  } else if (picksView === 'value' && darkHorseNoSet.has(r.horse_no)) {
                    const isDhTop = darkHorsePicks[0]?.horse_no === r.horse_no;
                    roleBadge = (
                      <span className={`tag ${isDhTop ? 'tag-emerald' : 'tag-sky'}`}>
                        {isDhTop ? t(lang, '黑馬膽', 'VALUE #1') : t(lang, '值博', 'VALUE')}
                      </span>
                    );
                  } else if (isBanker) {
                    roleBadge = <span className="tag tag-amber">{t(lang, '膽', 'BANKER')}</span>;
                  } else if (heroPicks.noSteadyBanker && r.role === 'FADED_FAV') {
                    roleBadge = <span className="tag tag-coral">{t(lang, '飛大熱', 'FADED')}</span>;
                  } else if (legIdx >= 0 && !heroPicks.noSteadyBanker) {
                    roleBadge = <span className="tag tag-muted">L{legIdx + 1}</span>;
                  } else if (heroPicks.noSteadyBanker && legIdx >= 0) {
                    roleBadge = <span className="tag tag-muted">{t(lang, `候${legIdx + 1}`, `C${legIdx + 1}`)}</span>;
                  } else if (r.role === 'FADED_FAV') {
                    roleBadge = <span className="tag tag-coral">{t(lang, '飛大熱', 'FADED')}</span>;
                  }

                  // Prioritize ⚠️ 異常位飛 first across all views (live win >= 6.0 && place <= 2.0)
                  const signalPills: React.ReactNode[] = [];
                  if (isAbnormalPlaceFlow(r)) {
                    signalPills.push(
                      <span
                        key="sp-alert"
                        className="tag tag-smart-place"
                        title={t(
                          lang,
                          `異常位置飛：獨贏 ${fmtOdds(r.tote_odds)}x · 位置壓至 ${fmtOdds(r.place_odds)}x`,
                          `Abnormal place flow: WIN ${fmtOdds(r.tote_odds)}x · PLA ${fmtOdds(r.place_odds)}x`,
                        )}
                      >
                        {t(lang, '⚠️ 異常位飛', '⚠️ Smart Place')}
                      </span>,
                    );
                  }
                  if (signalPills.length < 2 && r.six_d?.dual_resonance) {
                    signalPills.push(
                      <span key="res" className="tag tag-emerald">
                        {t(lang, '★ 共振', '★ SYNC')}
                      </span>,
                    );
                  }
                  if (signalPills.length < 2 && r.six_d?.smart_place_flag && !isAbnormalPlaceFlow(r)) {
                    signalPills.push(
                      <span key="sp" className="tag tag-sky">
                        {t(lang, '聰明位', 'SmartP')}
                      </span>,
                    );
                  }
                  if (signalPills.length < 2 && r.steam_tag === 'STEAM') {
                    signalPills.push(
                      <span key="steam" className="tag tag-amber">
                        {t(lang, '落飛', 'Steam')}
                      </span>,
                    );
                  }
                  if (signalPills.length < 2 && (r.late_drifter_haircut || r.six_d?.late_drift_5pct)) {
                    signalPills.push(
                      <span key="drift" className="tag tag-coral">
                        {t(lang, '回飛', 'Drift')}
                      </span>,
                    );
                  }
                  if (
                    signalPills.length < 2 &&
                    r.advanced_profile?.avg_final_400m_vs_field !== null &&
                    r.advanced_profile?.avg_final_400m_vs_field !== undefined &&
                    r.advanced_profile.avg_final_400m_vs_field >= 0.15
                  ) {
                    signalPills.push(
                      <span key="sec" className="tag tag-emerald">
                        {t(lang, '分段強', 'Fast Fin')}
                      </span>,
                    );
                  }
                  if (signalPills.length < 2 && r.rating_delta !== undefined && r.rating_delta <= -2) {
                    signalPills.push(
                      <span key="rtg" className="tag tag-sky">
                        {t(lang, `減${Math.abs(r.rating_delta)}分`, `Rtg ${r.rating_delta}`)}
                      </span>,
                    );
                  }
                  if (
                    signalPills.length < 2 &&
                    (r.intraday_adj_breakdown.jockey_form_adj ?? 0) +
                      (r.intraday_adj_breakdown.trainer_form_adj ?? 0) >=
                      0.4
                  ) {
                    signalPills.push(
                      <span key="hot" className="tag tag-amber">
                        {t(lang, '手風旺', 'Hot Form')}
                      </span>,
                    );
                  }
                  if (signalPills.length < 2 && finLabel) {
                    signalPills.push(
                      <span key="fin" className={`tag ${finPos === 1 ? 'tag-amber' : 'tag-emerald'}`}>
                        {finLabel}
                      </span>,
                    );
                  }

                  return (
                    <tr
                      key={r.horse_no}
                      className={isSel ? 'selected' : ''}
                      onClick={() => setSelectedHorseNo(r.horse_no)}
                    >
                      <td className="num-col" style={{ fontWeight: 700, color: isBanker ? 'var(--accent-amber)' : 'var(--text-secondary)' }}>
                        {r.horse_no}
                      </td>
                      <td>
                        <div className="cell-two-line">
                          <div className="cell-line-1">
                            <span>{t(lang, r.horse_name_zh, r.horse_name)}</span>
                            {roleBadge}
                          </div>
                          <div className="cell-line-2">
                            {t(
                              lang,
                              `${r.jockey_zh} (${r.wt}磅) · ${r.trainer_zh}`,
                              `${r.jockey} (${r.wt}lb) · ${r.trainer}`,
                            )}
                          </div>
                        </div>
                      </td>
                      <td className="num-col text-secondary">{r.draw}</td>
                      {tableDensity === 'full' && (
                        <td>
                          <span className="tag tag-muted">
                            {STYLE_LABELS[r.running_style]?.[lang] ?? r.running_style}
                          </span>
                        </td>
                      )}
                      <td className="num-col text-sky" style={{ fontWeight: 600 }}>
                        {r.ih_index_v1.toFixed(1)}
                      </td>
                      {tableDensity === 'full' && (
                        <>
                          <td className="num-col text-secondary">{fmtPct(r.p_model, 1)}</td>
                          <td className="num-col text-muted">{fmtPct(r.p_public, 1)}</td>
                          <td className="num-col text-secondary">{fmtPct(r.p_place, 1)}</td>
                        </>
                      )}
                      <td className="num-col" style={{ fontWeight: 700 }}>
                        {fmtPct(r.p_final, 1)}
                      </td>
                      <td className="num-col">
                        <span style={{ fontWeight: 600 }}>{fmtOdds(r.tote_odds)}</span>
                        <span className="text-muted">
                          {' / '}
                          {hasAus ? fmtOdds(r.aus_odds) : fmtOdds(r.place_odds)}
                        </span>
                      </td>
                      <td className="num-col">
                        <div className={evColor} style={{ fontWeight: 700 }}>
                          {fmtEv(r.expected_value)}x
                        </div>
                        {signalPills.length > 0 && <div className="cell-signals">{signalPills}</div>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>

        {/* Right-Hand Selected Runner Inspector */}
        {activeRunner && (
          <aside className="panel">
            <div className="panel-header">
              <div style={{ display: 'flex', alignItems: 'center', gap: 9, minWidth: 0 }}>
                <span
                  className="pick-num-box"
                  style={
                    lockedBankerNo === activeRunner.horse_no
                      ? {
                          borderColor: 'var(--accent-amber-border)',
                          background: 'var(--accent-amber-bg)',
                          color: 'var(--accent-amber)',
                        }
                      : undefined
                  }
                >
                  #{activeRunner.horse_no}
                </span>
                <div style={{ minWidth: 0 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <strong style={{ fontSize: 13.5, color: 'var(--text-primary)' }}>
                      {t(lang, activeRunner.horse_name_zh, activeRunner.horse_name)}
                    </strong>
                    <span className="mono text-muted" style={{ fontSize: 10.5 }}>
                      {activeRunner.brand_code}
                    </span>
                  </div>
                  <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 1 }}>
                    {t(
                      lang,
                      `${activeRunner.jockey_zh} · ${activeRunner.trainer_zh} · ${activeRunner.draw}檔 · 評分 ${activeRunner.official_rating}`,
                      `${activeRunner.jockey} · ${activeRunner.trainer} · D${activeRunner.draw} · OR ${activeRunner.official_rating}`,
                    )}
                  </div>
                </div>
              </div>
              <div style={{ textAlign: 'right', flexShrink: 0 }}>
                <div className="mono text-sky" style={{ fontSize: 18, fontWeight: 700, lineHeight: 1.1 }}>
                  {activeRunner.ih_index_v1.toFixed(1)}
                </div>
                <div style={{ fontSize: 10, color: 'var(--text-muted)', marginTop: 2 }}>
                  {t(lang, '評分 (100 基準)', 'Rating (100 par)')}
                </div>
              </div>
            </div>

            <div className="panel-body" style={{ display: 'flex', flexDirection: 'column', gap: 13 }}>
              {/* Material Factors Only (zero-noise progressive clarity) */}
              <div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                  <span style={{ fontSize: 11.5, fontWeight: 700 }}>
                    {t(lang, '評分加減分拆解 (100 = 班次基準)', 'Rating Breakdown (100 = Class Par)')}
                  </span>
                </div>

                {materialFactors.length === 0 ? (
                  <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                    {t(lang, '各項因子均接近班次基準 (0.00)', 'All factors sit near class par (0.00).')}
                  </div>
                ) : (
                  <div className="factor-list">
                    {materialFactors.map(([key, val]) => {
                      const widthPct = Math.min(48, (Math.abs(val) / 8.0) * 48);
                      return (
                        <div key={key} className="factor-row">
                          <div className="factor-head">
                            <span className="text-secondary">
                              {FACTOR_LABELS[key]?.[lang] ?? key}
                            </span>
                            <span className={`mono ${val > 0 ? 'text-emerald' : 'text-coral'}`}>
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
                )}

                {negligibleFactors.length > 0 && (
                  <div className="inspector-muted-line">
                    {t(lang, '無顯著調整 (0.00)：', 'No material adj (0.00): ')}
                    {negligibleFactors.map(([k]) => FACTOR_LABELS[k]?.[lang] ?? k).join(' / ')}
                  </div>
                )}

                {((activeRunner.intraday_adj_breakdown.jockey_form_adj ?? 0) !== 0 ||
                  (activeRunner.intraday_adj_breakdown.trainer_form_adj ?? 0) !== 0) && (
                  <div className="inspector-muted-line" style={{ marginTop: 4 }}>
                    {t(lang, '當日騎練手風（已計入騎練因子）：', 'Intraday J/T form (in connection factor): ')}
                    <span className="mono">
                      {t(lang, '騎師', 'J')}{' '}
                      <span
                        className={
                          (activeRunner.intraday_adj_breakdown.jockey_form_adj ?? 0) >= 0
                            ? 'text-emerald'
                            : 'text-coral'
                        }
                      >
                        {(activeRunner.intraday_adj_breakdown.jockey_form_adj ?? 0) >= 0 ? '+' : ''}
                        {(activeRunner.intraday_adj_breakdown.jockey_form_adj ?? 0).toFixed(2)}
                      </span>
                      {' · '}
                      {t(lang, '練馬師', 'T')}{' '}
                      <span
                        className={
                          (activeRunner.intraday_adj_breakdown.trainer_form_adj ?? 0) >= 0
                            ? 'text-emerald'
                            : 'text-coral'
                        }
                      >
                        {(activeRunner.intraday_adj_breakdown.trainer_form_adj ?? 0) >= 0 ? '+' : ''}
                        {(activeRunner.intraday_adj_breakdown.trainer_form_adj ?? 0).toFixed(2)}
                      </span>
                    </span>
                  </div>
                )}
              </div>

              {/* v5.0 6D Blind 12pt Breakdown */}
              {activeRunner.six_d && (() => {
                const sd = activeRunner.six_d;
                return (
                  <div className="sixd-box" id="inspector-sixd-box">
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                      <span style={{ fontSize: 11.5, fontWeight: 700 }}>
                        {t(lang, '六維量化盲評（滿分 12 分）', '6D Blind Scoring (12pt Max)')}
                      </span>
                      <span className="mono text-sky" style={{ fontSize: 12, fontWeight: 700 }}>
                        {sd.total_12.toFixed(2)} / 12 · {t(lang, `盲評 #${sd.blind_rank}`, `Rank #${sd.blind_rank}`)}
                      </span>
                    </div>
                    <div className="sixd-grid">
                      <div className="sixd-cell">
                        <span className="sixd-cell-label">{t(lang, '近績級數 /3', 'Form/Cls /3')}</span>
                        <span className="sixd-cell-val">{sd.dims.form_class.toFixed(2)}</span>
                      </div>
                      <div className="sixd-cell">
                        <span className="sixd-cell-label">{t(lang, '步跑天氣 /3', 'Pace/Trk /3')}</span>
                        <span className="sixd-cell-val">{sd.dims.pace_track_weather.toFixed(2)}</span>
                      </div>
                      <div className="sixd-cell">
                        <span className="sixd-cell-label">{t(lang, '試閘狀態 /2', 'Trial/Gear /2')}</span>
                        <span className="sixd-cell-val">{sd.dims.trial_gear_fitness.toFixed(2)}</span>
                      </div>
                      <div className="sixd-cell">
                        <span className="sixd-cell-label">{t(lang, '騎練手風 /2', 'J/T Form /2')}</span>
                        <span className="sixd-cell-val">{sd.dims.jockey_trainer.toFixed(2)}</span>
                      </div>
                      <div className="sixd-cell">
                        <span className="sixd-cell-label">{t(lang, '地況途程 /1', 'Going/Dst /1')}</span>
                        <span className="sixd-cell-val">{sd.dims.going_distance.toFixed(2)}</span>
                      </div>
                      <div className="sixd-cell">
                        <span className="sixd-cell-label">{t(lang, '負磅檔位 /1', 'Wt/Draw /1')}</span>
                        <span className="sixd-cell-val">{sd.dims.weight_draw.toFixed(2)}</span>
                      </div>
                    </div>
                    {(sd.dual_resonance ||
                      sd.smart_place_flag ||
                      sd.late_drift_5pct ||
                      sd.anti_bias_excluded ||
                      sd.weight_signal !== 'NORMAL') && (
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
                        {sd.dual_resonance && (
                          <span className="tag tag-emerald">{t(lang, '★ 雙引擎共振', '★ Dual Resonance')}</span>
                        )}
                        {sd.smart_place_flag && (
                          <span className="tag tag-sky">{t(lang, '聰明位置飛', 'Smart Place')}</span>
                        )}
                        {sd.late_drift_5pct && (
                          <span className="tag tag-coral">{t(lang, '回飛 >5%', 'Drift >5%')}</span>
                        )}
                        {sd.weight_signal === 'TRIMMED_FIT' && (
                          <span className="tag tag-emerald">{t(lang, '去肥收身', 'Trimmed Fit')}</span>
                        )}
                        {sd.weight_signal === 'HEALTH_DROP' && (
                          <span className="tag tag-coral">{t(lang, '體重暴跌警號', 'Health Drop')}</span>
                        )}
                        {sd.anti_bias_excluded && (
                          <span className="tag tag-coral">{t(lang, '逆斷層剔除', 'Cliff Excluded')}</span>
                        )}
                      </div>
                    )}
                  </div>
                );
              })()}

              {/* Odds Trajectory SVG */}
              <div style={{ borderTop: '1px solid var(--border-subtle)', paddingTop: 11 }}>
                <OddsChart runner={activeRunner} lang={lang} />
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 6, marginTop: 8 }}>
                  <div className="metric-box" style={{ padding: '6px 8px' }}>
                    <div className="metric-label" style={{ fontSize: 10 }}>{t(lang, '合理賠率', 'Fair Odds')}</div>
                    <div className="mono" style={{ fontWeight: 700, fontSize: 12.5 }}>
                      {fmtOdds(activeRunner.fair_win_odds)}
                    </div>
                  </div>
                  <div className="metric-box" style={{ padding: '6px 8px' }}>
                    <div className="metric-label" style={{ fontSize: 10 }}>{t(lang, '值博門檻', 'Trigger')}</div>
                    <div className="mono text-emerald" style={{ fontWeight: 700, fontSize: 12.5 }}>
                      {fmtOdds(activeRunner.win_trigger_odds)}
                    </div>
                  </div>
                  <div className="metric-box" style={{ padding: '6px 8px' }}>
                    <div className="metric-label" style={{ fontSize: 10 }}>{t(lang, '末段 400m', 'Avg F400m')}</div>
                    <div className="mono text-sky" style={{ fontWeight: 700, fontSize: 12.5 }}>
                      {activeRunner.advanced_profile?.avg_final_400m_s != null
                        ? `${activeRunner.advanced_profile.avg_final_400m_s.toFixed(2)}s`
                        : '—'}
                    </div>
                  </div>
                </div>
              </div>

              {/* Concise HKJC Form & Sectional Notes */}
              <div style={{ borderTop: '1px solid var(--border-subtle)', paddingTop: 11, fontSize: 11.5 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 5 }}>
                  <span style={{ fontWeight: 700 }}>{t(lang, '近績與實測分段', 'Form & Sectionals')}</span>
                  <span className="mono text-muted">{t(lang, '近績', 'Form')} {activeRunner.last_6_runs}</span>
                </div>

                {activeRunner.advanced_profile && activeRunner.advanced_profile.runs_parsed > 0 && (
                  <div className="bt-box" style={{ marginTop: 0, marginBottom: 8 }}>
                    <div className="bt-box-row">
                      <span className="sim-src-pill">{t(lang, 'HKJC 實測', 'Live')}</span>
                      <span className="mono" style={{ fontSize: 11 }}>
                        {t(lang, '走位', 'Pos')}:{' '}
                        <strong>{activeRunner.advanced_profile.recent_running_positions || '—'}</strong>
                      </span>
                      {activeRunner.advanced_profile.avg_final_400m_vs_field != null && (
                        <span
                          className={`mono ${
                            activeRunner.advanced_profile.avg_final_400m_vs_field >= 0
                              ? 'text-emerald'
                              : 'text-coral'
                          }`}
                          style={{ fontSize: 11, marginLeft: 'auto' }}
                        >
                          {t(lang, '末400', 'F400')}{' '}
                          {activeRunner.advanced_profile.avg_final_400m_vs_field >= 0 ? '+' : ''}
                          {activeRunner.advanced_profile.avg_final_400m_vs_field.toFixed(2)}s
                        </span>
                      )}
                    </div>
                    {activeRunner.advanced_profile.bt_comment_zh && (
                      <div style={{ fontSize: 11, marginTop: 5, color: 'var(--text-secondary)' }}>
                        <span className="tag tag-amber" style={{ marginRight: 5 }}>
                          {t(lang, '試閘', 'Trial')}
                        </span>
                        {activeRunner.advanced_profile.bt_comment_zh}
                      </div>
                    )}
                  </div>
                )}

                <p style={{ margin: '0 0 6px', color: 'var(--text-secondary)', fontSize: 11.5, lineHeight: 1.45 }}>
                  {t(lang, activeRunner.spatial_incident_note_zh, activeRunner.spatial_incident_note)}
                </p>

                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5, marginTop: 6 }}>
                  {activeRunner.gear && activeRunner.gear !== '—' && (
                    <span className="tag tag-sky">{t(lang, `配備 ${activeRunner.gear}`, `Gear ${activeRunner.gear}`)}</span>
                  )}
                  {activeRunner.horse_weight ? (
                    <span className="tag tag-muted">
                      {t(lang, `${activeRunner.horse_weight}磅`, `${activeRunner.horse_weight}lb`)}
                    </span>
                  ) : null}
                  {activeRunner.body_weight_delta !== 0 && (
                    <span className="tag tag-muted">
                      {t(lang, `重${activeRunner.body_weight_delta > 0 ? '+' : ''}${activeRunner.body_weight_delta}`, `Δ${activeRunner.body_weight_delta > 0 ? '+' : ''}${activeRunner.body_weight_delta}`)}
                    </span>
                  )}
                  {typeof activeRunner.rating_delta === 'number' && activeRunner.rating_delta !== 0 && (
                    <span className={`tag ${activeRunner.rating_delta > 0 ? 'tag-amber' : 'tag-emerald'}`}>
                      {t(lang, `分${activeRunner.rating_delta > 0 ? '+' : ''}${activeRunner.rating_delta}`, `Rtg ${activeRunner.rating_delta > 0 ? '+' : ''}${activeRunner.rating_delta}`)}
                    </span>
                  )}
                  {activeRunner.vet_summary.epistaxis_prior && (
                    <span className="tag tag-coral">{t(lang, '流鼻血紀錄', 'Epistaxis')}</span>
                  )}
                  {activeRunner.vet_summary.ihr_within_180d && (
                    <span className="tag tag-amber">{t(lang, '心律不齊', 'IHR 180d')}</span>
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
