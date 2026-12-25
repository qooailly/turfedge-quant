import React, { useMemo, useState } from 'react';
import { CheckCircle2, Clock, ExternalLink, ShieldCheck } from 'lucide-react';
import { fmtEv, fmtHkd, STRATEGY_LABELS, t } from '../i18n';
import { Lang, LedgerEntry, LedgerResponse } from '../types';

interface AuditLedgerProps {
  ledger: LedgerResponse | null;
  lang: Lang;
  onSettle: (lockId: number, top4: number[] | null) => Promise<void>;
  onOpenHistoryRace?: (meetingDate: string, venue: string, raceNo: number) => void;
}

type SourceFilter = 'ALL' | 'LIVE_ARCHIVE' | 'MANUAL_T2M';

export const AuditLedger: React.FC<AuditLedgerProps> = ({
  ledger,
  lang,
  onSettle,
  onOpenHistoryRace,
}) => {
  const [settlingId, setSettlingId] = useState<number | null>(null);
  const [modalEntry, setModalEntry] = useState<LedgerEntry | null>(null);
  const [customInput, setCustomInput] = useState<string>('');
  const [sourceFilter, setSourceFilter] = useState<SourceFilter>('ALL');
  const [meetingFilter, setMeetingFilter] = useState<string>('ALL');

  const meetingOptions = useMemo(() => {
    if (!ledger) return [];
    const seen = new Map<string, { meeting_date: string; venue: string; count: number }>();
    for (const e of ledger.entries) {
      const k = `${e.meeting_date}|${e.venue || ''}`;
      const cur = seen.get(k);
      if (cur) cur.count += 1;
      else seen.set(k, { meeting_date: e.meeting_date, venue: e.venue || '', count: 1 });
    }
    return Array.from(seen.values()).sort((a, b) => b.meeting_date.localeCompare(a.meeting_date));
  }, [ledger]);

  const filteredEntries = useMemo(() => {
    if (!ledger) return [];
    return ledger.entries.filter((e) => {
      if (sourceFilter === 'MANUAL_T2M' && e.record_source !== 'MANUAL_T2M') return false;
      if (sourceFilter === 'LIVE_ARCHIVE' && e.record_source === 'MANUAL_T2M') return false;
      if (meetingFilter !== 'ALL' && `${e.meeting_date}|${e.venue || ''}` !== meetingFilter) return false;
      return true;
    });
  }, [ledger, sourceFilter, meetingFilter]);

  if (!ledger) {
    return (
      <div className="panel loading-panel">
        <span>{t(lang, '載入統一實戰帳本中…', 'Loading unified live ledger…')}</span>
      </div>
    );
  }

  const s = ledger.summary;
  const ak = s.archive_kpis;

  const handleConfirmSettle = async (useRandom: boolean) => {
    if (!modalEntry) return;
    let top4: number[] | null = null;
    if (!useRandom) {
      const nums = customInput
        .split(/[\s,>-]+/)
        .map((x) => Number(x.trim()))
        .filter((n) => Number.isFinite(n) && n > 0);
      if (nums.length >= 2) {
        top4 = nums.slice(0, 4);
      }
    }
    setSettlingId(modalEntry.id);
    setModalEntry(null);
    await onSettle(modalEntry.id, top4);
    setSettlingId(null);
    setCustomInput('');
  };

  return (
    <div>
      <div className="kpi-grid">
        <div className="kpi-card">
          <div className="kpi-label">{t(lang, '真實實戰總場次', 'Unified Live Records')}</div>
          <div className="kpi-val">{s.total_entries}</div>
          <div className="kpi-sub">
            {t(
              lang,
              `${s.meetings_count ?? 0} 個賽日 · 自動歸檔 ${s.live_archive_count ?? 0} · 手動 ${s.manual_entries_count ?? 0}`,
              `${s.meetings_count ?? 0} meetings · Auto ${s.live_archive_count ?? 0} · Manual ${s.manual_entries_count ?? 0}`,
            )}
          </div>
        </div>
        <div className="kpi-card">
          <div className="kpi-label">{t(lang, '待結算注碼', 'Pending Locked Stake')}</div>
          <div className="kpi-val text-amber">{fmtHkd(s.locked_stake_hkd)}</div>
          <div className="kpi-sub">
            {t(lang, `已鎖定 ${s.locked_count} · 已結算 ${s.settled_count}`, `Locked ${s.locked_count} · Settled ${s.settled_count}`)}
          </div>
        </div>
        <div className="kpi-card">
          <div className="kpi-label">{t(lang, '已結算累計盈虧（實戰 QIN 1B4L）', 'Settled Cumulative P&L')}</div>
          <div className={`kpi-val ${s.settled_pnl_hkd >= 0 ? 'text-emerald' : 'text-coral'}`}>
            {s.settled_pnl_hkd >= 0 ? '+' : ''}
            {fmtHkd(s.settled_pnl_hkd)}
          </div>
          <div className="kpi-sub">{t(lang, `總注碼 ${fmtHkd(s.settled_stake_hkd)}`, `Total stake ${fmtHkd(s.settled_stake_hkd)}`)}</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-label">{t(lang, '已結算實戰 ROI', 'Settled Live ROI')}</div>
          <div className={`kpi-val ${s.settled_roi_pct >= 0 ? 'text-emerald' : 'text-coral'}`}>
            {s.settled_roi_pct >= 0 ? '+' : ''}
            {s.settled_roi_pct.toFixed(2)}%
          </div>
          <div className="kpi-sub">
            {ak
              ? t(
                  lang,
                  `膽勝 ${ak.banker_win_pct.toFixed(1)}% · 上名 ${ak.banker_place_pct.toFixed(1)}%`,
                  `B Win ${ak.banker_win_pct.toFixed(1)}% · Plc ${ak.banker_place_pct.toFixed(1)}%`,
                )
              : t(lang, '與回測校準同一數據源', 'Unified with Backtest Archive')}
          </div>
        </div>
      </div>

      <section className="panel">
        <div className="panel-header" style={{ flexWrap: 'wrap', gap: 8 }}>
          <h2 className="panel-title">
            <ShieldCheck size={14} className="text-emerald" />
            <span>{t(lang, '真實實戰帳本（與「回測校準」同一數據源）', 'Unified Live Audit Ledger')}</span>
            <span className="tag tag-emerald">{t(lang, '真實實戰紀錄', 'REAL LIVE DATA')}</span>
          </h2>

          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
            <div className="seg-group" role="group" aria-label="Source filter">
              <button
                type="button"
                className={`seg-btn ${sourceFilter === 'ALL' ? 'active' : ''}`}
                onClick={() => setSourceFilter('ALL')}
              >
                {t(lang, '全部', 'All')} ({s.total_entries})
              </button>
              <button
                type="button"
                className={`seg-btn ${sourceFilter === 'LIVE_ARCHIVE' ? 'active' : ''}`}
                onClick={() => setSourceFilter('LIVE_ARCHIVE')}
              >
                {t(lang, '自動歸檔', 'Auto')} ({s.live_archive_count ?? 0})
              </button>
              <button
                type="button"
                className={`seg-btn ${sourceFilter === 'MANUAL_T2M' ? 'active' : ''}`}
                onClick={() => setSourceFilter('MANUAL_T2M')}
              >
                {t(lang, '手動鎖定', 'Manual')} ({s.manual_entries_count ?? 0})
              </button>
            </div>

            {meetingOptions.length > 0 && (
              <select
                id="ledger-meeting-filter"
                className="meeting-select mono"
                value={meetingFilter}
                onChange={(e) => setMeetingFilter(e.target.value)}
              >
                <option value="ALL">{t(lang, '全部賽日', 'All Meetings')}</option>
                {meetingOptions.map((m) => (
                  <option key={`${m.meeting_date}|${m.venue}`} value={`${m.meeting_date}|${m.venue}`}>
                    {m.meeting_date} {m.venue} ({m.count})
                  </option>
                ))}
              </select>
            )}
          </div>
        </div>
        <div className="table-scroll">
          {filteredEntries.length === 0 ? (
            <div className="panel-body" style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>
              {t(lang, '暫無符合篩選條件的真實實戰紀錄。', 'No real live records match the selected filters.')}
            </div>
          ) : (
            <table className="data-table">
              <thead>
                <tr>
                  <th className="sticky-col">{t(lang, '賽日 / 場次', 'Meeting / Race')}</th>
                  <th>{t(lang, '來源', 'Source')}</th>
                  <th>{t(lang, '鎖定注單 / 膽腳', 'Tickets / Banker & Legs')}</th>
                  <th className="num-col">{t(lang, '注碼', 'Stake')}</th>
                  <th>{t(lang, '官方前四 / 派彩', 'Top-4 / Dividends')}</th>
                  <th className="num-col">{t(lang, '盈虧', 'P&L')}</th>
                  <th>{t(lang, '狀態 / 操作', 'Status / Action')}</th>
                </tr>
              </thead>
              <tbody>
                {filteredEntries.map((e) => {
                  const sl = STRATEGY_LABELS[e.strategy_type] ?? { zh: e.strategy_type, en: e.strategy_type };
                  const ad = e.archive_detail;
                  const srcTag =
                    e.record_source === 'MANUAL_T2M' ? (
                      <span className="tag tag-amber">{t(lang, '手動鎖', 'Manual')}</span>
                    ) : e.record_source === 'AUTO_PRE_RACE_LOCK' ? (
                      <span className="tag tag-sky">{t(lang, 'T-3m 臨場鎖', 'T-3m Lock')}</span>
                    ) : (
                      <span className="tag tag-muted">{t(lang, '官方歸檔', 'Archive')}</span>
                    );
                  return (
                    <tr key={`${e.record_source || 'M'}-${e.id}`}>
                      <td className="sticky-col">
                        <div className="mono" style={{ fontWeight: 700 }}>
                          {e.meeting_date} · {e.venue ? `${e.venue} ` : ''}R{e.race_no}
                        </div>
                        <div style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
                          {t(lang, e.race_name_zh, e.race_name_en)}
                        </div>
                      </td>
                      <td>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 3, alignItems: 'flex-start' }}>
                          {srcTag}
                          {ad && ad.distance > 0 ? (
                            <span className="mono text-muted" style={{ fontSize: 10.5 }}>
                              {ad.distance}m {ad.surface === 'AWT' ? 'AWT' : ad.rail_config}
                            </span>
                          ) : (
                            <span className="mono text-muted" style={{ fontSize: 10.5 }}>
                              {t(lang, sl.zh, sl.en)} · α {(e.alpha_used * 100).toFixed(0)}%
                            </span>
                          )}
                        </div>
                      </td>
                      <td>
                        {ad ? (
                          <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, alignItems: 'center' }}>
                              <span className="tag tag-amber">
                                {t(lang, '膽', 'B')} #{ad.banker_no ?? '—'} {ad.banker_name_zh}
                                {ad.banker_odds ? ` (${ad.banker_odds.toFixed(1)})` : ''}
                              </span>
                              {ad.banker_won && <span className="tag tag-amber">{t(lang, '中W', 'W')}</span>}
                              {!ad.banker_won && ad.banker_placed && <span className="tag tag-sky">{t(lang, '入位', 'P')}</span>}
                              {ad.qpl_1b4l_hits > 0 && (
                                <span className="tag tag-emerald">
                                  QPL×{ad.qpl_1b4l_hits} ${Math.round(ad.qpl_1b4l_return)}
                                </span>
                              )}
                              {ad.tri_1b4l_hit && (
                                <span className="tag tag-amber">TRI ${Math.round(ad.tri_1b4l_return)}</span>
                              )}
                            </div>
                            <div className="mono text-muted" style={{ fontSize: 10.5 }}>
                              QIN {ad.legs.map((lg) => `#${ad.banker_no}+${lg}`).join(' · ')}
                            </div>
                          </div>
                        ) : e.tickets.length === 0 ? (
                          <span className="text-muted">PASS ($0)</span>
                        ) : (
                          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                            {e.tickets.map((tk, i) => (
                              <span key={i} className="tag tag-sky">
                                {tk.pool} {tk.selection} ({fmtHkd(tk.stake_hkd || tk.preview_stake_hkd)})
                              </span>
                            ))}
                          </div>
                        )}
                      </td>
                      <td className="num-col">
                        {fmtHkd(e.total_stake_hkd)}
                        {!ad && e.avg_ev > 0 && (
                          <div className="text-muted" style={{ fontSize: 10.5 }}>EV {fmtEv(e.avg_ev)}</div>
                        )}
                      </td>
                      <td className="mono" style={{ fontSize: 11.5 }}>
                        <div style={{ fontWeight: 700 }}>{e.result_top4 ? e.result_top4.join(' - ') : '—'}</div>
                        {ad && ad.win_div !== null && (
                          <div className="text-muted" style={{ fontSize: 10.5 }}>
                            W ${ad.win_div} · Q ${ad.qin_div ?? '—'}
                          </div>
                        )}
                      </td>
                      <td
                        className={`num-col ${e.pnl_hkd === null ? 'text-muted' : e.pnl_hkd > 0 ? 'text-emerald' : e.pnl_hkd < 0 ? 'text-coral' : 'text-secondary'}`}
                        style={{ fontWeight: 700 }}
                      >
                        {e.pnl_hkd === null ? '—' : `${e.pnl_hkd > 0 ? '+' : ''}${fmtHkd(e.pnl_hkd)}`}
                        {e.payout_hkd !== null && e.payout_hkd > 0 && (
                          <div className="text-muted" style={{ fontSize: 10, fontWeight: 400 }}>
                            {t(lang, `派 $${Math.round(e.payout_hkd)}`, `Ret $${Math.round(e.payout_hkd)}`)}
                          </div>
                        )}
                      </td>
                      <td>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
                          {e.status === 'SETTLED' ? (
                            <span className="tag tag-emerald">
                              <CheckCircle2 size={10} /> {t(lang, '已結算', 'SETTLED')}
                            </span>
                          ) : e.can_manual_settle ? (
                            <button
                              id={`settle-btn-${e.id}`}
                              type="button"
                              className="btn btn-emerald"
                              disabled={settlingId === e.id}
                              onClick={() => {
                                setModalEntry(e);
                                setCustomInput('');
                              }}
                            >
                              <Clock size={12} />
                              <span>{settlingId === e.id ? t(lang, '結算中…', 'Settling…') : t(lang, '結算賽果', 'Settle')}</span>
                            </button>
                          ) : (
                            <span className="tag tag-amber">
                              <Clock size={10} /> {t(lang, '待官方賽果', 'Pending')}
                            </span>
                          )}
                          {onOpenHistoryRace && e.venue && (
                            <button
                              type="button"
                              className="btn"
                              style={{ padding: '2px 7px', fontSize: 10.5 }}
                              onClick={() => onOpenHistoryRace(e.meeting_date, e.venue!, e.race_no)}
                            >
                              <ExternalLink size={10} />
                              <span>{t(lang, '查看', 'View')}</span>
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      </section>

      {modalEntry && (
        <div className="modal-backdrop" onClick={() => setModalEntry(null)}>
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="panel-header">
              <h3 className="panel-title">
                {t(lang, `結算 R${modalEntry.race_no} 賽果`, `Settle Race R${modalEntry.race_no}`)}
              </h3>
            </div>
            <div className="panel-body" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>
                {t(
                  lang,
                  '你可以輸入實際前四名馬號（例如 5-2-9-4），或者直接由系統按賠率加權模擬開跑賽果。',
                  'Enter finishing top-4 horse numbers (e.g. 5-2-9-4), or simulate a weighted outcome.',
                )}
              </div>
              <input
                type="text"
                placeholder={t(lang, '例如：5-2-9-4（留空則隨機加權模擬）', 'e.g. 5-2-9-4')}
                value={customInput}
                onChange={(e) => setCustomInput(e.target.value)}
                style={{
                  padding: '8px 10px',
                  borderRadius: 6,
                  border: '1px solid var(--border-strong)',
                  background: 'var(--bg-elevated)',
                  color: 'var(--text-primary)',
                }}
              />
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                <button type="button" className="btn" onClick={() => setModalEntry(null)}>
                  {t(lang, '取消', 'Cancel')}
                </button>
                <button type="button" className="btn" onClick={() => handleConfirmSettle(false)}>
                  {t(lang, '按輸入結算', 'Settle Custom')}
                </button>
                <button id="confirm-sim-settle-btn" type="button" className="btn btn-primary" onClick={() => handleConfirmSettle(true)}>
                  {t(lang, '加權模擬結算', 'Simulate Result')}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
export default AuditLedger;
