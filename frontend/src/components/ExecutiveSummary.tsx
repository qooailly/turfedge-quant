import React from 'react';
import { Printer, Server } from 'lucide-react';
import { fmtEv, fmtHkd, fmtPct, STRATEGY_LABELS, t } from '../i18n';
import { Lang, MeetingResponse } from '../types';

interface ExecutiveSummaryProps {
  meeting: MeetingResponse;
  lastEtag: string | null;
  lastCacheHeader: string | null;
  lang: Lang;
  onSelectRace: (raceNo: number) => void;
}

export const ExecutiveSummary: React.FC<ExecutiveSummaryProps> = ({
  meeting,
  lastEtag,
  lastCacheHeader,
  lang,
  onSelectRace,
}) => {
  const s = meeting.meeting_summary;

  return (
    <div>
      <div className="kpi-grid">
        <div className="kpi-card">
          <div className="kpi-label">{t(lang, '總場次 / 觀望 PASS', 'Total Races / PASS')}</div>
          <div className="kpi-val">
            {s.total_races}{' '}
            <span className="text-muted" style={{ fontSize: 15 }}>
              / {s.pass_races} PASS
            </span>
          </div>
          <div className="kpi-sub">{t(lang, '無正 EV 絕不強行湊單', 'Strict zero-stake discipline')}</div>
        </div>

        <div className="kpi-card">
          <div className="kpi-label">{t(lang, '自動飛大熱場次', 'Fade-Favorite Races')}</div>
          <div className="kpi-val text-coral">{s.fade_favorite_races}</div>
          <div className="kpi-sub">{t(lang, '公眾大熱過熱已自動避開', 'Overbet public favorites flagged')}</div>
        </div>

        <div className="kpi-card">
          <div className="kpi-label">
            {s.live_pool_total_hkd && s.live_pool_total_hkd > 0
              ? t(lang, '即時總彩池 (WIN+PLA+QIN+FCT)', 'Live Total Pool (HK$)')
              : t(lang, '海外落飛 (STEAM)', 'Cross-Market STEAM')}
          </div>
          <div className="kpi-val text-sky">
            {s.live_pool_total_hkd && s.live_pool_total_hkd > 0
              ? fmtHkd(s.live_pool_total_hkd)
              : s.steam_races}
          </div>
          <div className="kpi-sub">
            {s.live_pool_total_hkd && s.live_pool_total_hkd > 0
              ? t(lang, '官方 HKJC GraphQL 即時統計', 'Official HKJC GraphQL live sum')
              : t(lang, 'Betfair/AU 匯差偵測啟用', 'Betfair/AU overlay active')}
          </div>
        </div>

        <div className="kpi-card">
          <div className="kpi-label">{t(lang, '全日已武裝總注碼', 'Armed Daily Stake')}</div>
          <div className="kpi-val text-emerald">{fmtHkd(s.total_armed_stake_hkd)}</div>
          <div className="kpi-sub">
            {t(lang, `上限使用率 ${(s.daily_cap_utilization * 100).toFixed(1)}%`, `Cap used ${(s.daily_cap_utilization * 100).toFixed(1)}%`)}
            {s.daily_cap_scaled && ` · scaled ×${s.cap_scale_factor}`}
          </div>
        </div>
      </div>

      {/* Full Card Table */}
      <section className="panel" style={{ marginBottom: 14 }}>
        <div className="panel-header">
          <h2 className="panel-title">
            {t(lang, `全日賽事執行摘要（${meeting.venue_zh} · ${meeting.meeting_date}）`, `Full-Card Summary (${meeting.venue} · ${meeting.meeting_date})`)}
          </h2>
          <button type="button" className="btn no-print" onClick={() => window.print()}>
            <Printer size={13} />
            <span>{t(lang, '列印 / 匯出 PDF', 'Print / Export PDF')}</span>
          </button>
        </div>
        <div className="table-scroll">
          <table className="data-table">
            <thead>
              <tr>
                <th className="sticky-col">{t(lang, '場次 / 賽事名稱', 'Race')}</th>
                <th>{t(lang, '跑道', 'Surface')}</th>
                <th className="num-col">{t(lang, '途程', 'Dist')}</th>
                <th className="num-col">α / γ</th>
                <th className="num-col">{t(lang, '覆蓋率', 'Cov')}</th>
                <th>{t(lang, '決策狀態', 'Status')}</th>
                <th>{t(lang, '策略模式', 'Strategy')}</th>
                <th className="num-col">{t(lang, '傳統大熱EV', 'Trad EV')}</th>
                <th className="num-col">{t(lang, '組合 EV', 'TE EV')}</th>
                <th className="num-col">{t(lang, '注數', 'Tix')}</th>
                <th className="num-col">{t(lang, '注碼', 'Stake')}</th>
              </tr>
            </thead>
            <tbody>
              {meeting.races.map((r) => {
                const st = r.strategy;
                const sl = STRATEGY_LABELS[st.strategy_type] ?? { zh: st.strategy_type, en: st.strategy_type };
                return (
                  <tr key={r.race_no} onClick={() => onSelectRace(r.race_no)}>
                    <td className="sticky-col">
                      <span className="mono" style={{ fontWeight: 700, marginRight: 6 }}>R{r.race_no}</span>
                      <strong>{t(lang, r.race_name_zh, r.race_name)}</strong>
                      <div style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
                        {r.post_time_hkt} · {t(lang, r.class_zh, r.class)}
                      </div>
                    </td>
                    <td>
                      <span className={`tag ${r.surface === 'AWT' ? 'tag-amber' : 'tag-sky'}`}>
                        {r.surface === 'AWT' ? 'AWT' : `Turf ${r.rail_config}`}
                      </span>
                    </td>
                    <td className="num-col">{r.distance}m</td>
                    <td className="num-col">
                      <span className="text-sky">{(r.weights.alpha * 100).toFixed(1)}</span>/
                      <span className="text-secondary">{(r.weights.gamma * 100).toFixed(1)}</span>
                    </td>
                    <td className="num-col text-secondary">{fmtPct(r.weights.prior_speed_coverage, 0)}</td>
                    <td>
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
                    </td>
                    <td>
                      <span className={`tag ${st.fade_favorite ? 'tag-coral' : 'tag-muted'}`}>
                        {t(lang, sl.zh, sl.en)}
                      </span>
                    </td>
                    <td className="num-col text-coral">{fmtEv(st.comparison.traditional_banker_avg_qin_ev)}</td>
                    <td className={`num-col ${st.comparison.turfedge_portfolio_avg_ev >= 1 ? 'text-emerald' : 'text-muted'}`} style={{ fontWeight: 700 }}>
                      {st.comparison.turfedge_portfolio_avg_ev > 0 ? fmtEv(st.comparison.turfedge_portfolio_avg_ev) : '—'}
                    </td>
                    <td className="num-col">{st.portfolio_tickets.length}</td>
                    <td className="num-col" style={{ fontWeight: 700 }}>
                      {st.total_armed_stake_hkd > 0
                        ? fmtHkd(st.total_armed_stake_hkd)
                        : st.total_preview_stake_hkd > 0
                        ? `${fmtHkd(st.total_preview_stake_hkd)}*`
                        : '$0'}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      {/* Source Health & Engineering Architecture Card */}
      <section className="panel">
        <div className="panel-header">
          <h2 className="panel-title">
            <Server size={14} className="text-sky" />
            <span>{t(lang, '數據源健康與快取狀態', 'Data Source Health & Cache Telemetry')}</span>
          </h2>
          <div style={{ display: 'flex', gap: 8, fontSize: 11 }}>
            <span className="tag tag-muted">GZip ON</span>
            <span className="tag tag-sky">ETag {lastEtag ?? '—'}</span>
            <span className="tag tag-emerald">X-Cache: {lastCacheHeader ?? '—'}</span>
          </div>
        </div>
        <div className="panel-body">
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 10 }}>
            {Object.entries(meeting.source_status).map(([key, info]) => (
              <div key={key} className="metric-box">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                  <span className="mono" style={{ fontSize: 11.5, fontWeight: 700 }}>{key}</span>
                  <span className={`tag ${info.status === 'Active' || info.status === 'Parsed' || info.status === 'Live API' ? 'tag-emerald' : 'tag-amber'}`}>
                    {info.status}
                  </span>
                </div>
                <div style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>
                  {t(lang, info.detail_zh, info.detail_en)}
                </div>
              </div>
            ))}
          </div>
        </div>
      </section>
    </div>
  );
};
export default ExecutiveSummary;
