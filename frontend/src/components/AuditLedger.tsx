import React, { useState } from 'react';
import { CheckCircle2, Clock } from 'lucide-react';
import { fmtEv, fmtHkd, STRATEGY_LABELS, t } from '../i18n';
import { Lang, LedgerEntry, LedgerResponse } from '../types';

interface AuditLedgerProps {
  ledger: LedgerResponse | null;
  lang: Lang;
  onSettle: (lockId: number, top4: number[] | null) => Promise<void>;
}

export const AuditLedger: React.FC<AuditLedgerProps> = ({ ledger, lang, onSettle }) => {
  const [settlingId, setSettlingId] = useState<number | null>(null);
  const [modalEntry, setModalEntry] = useState<LedgerEntry | null>(null);
  const [customInput, setCustomInput] = useState<string>('');

  if (!ledger) {
    return (
      <div className="panel loading-panel">
        <span>{t(lang, '載入 T-2m 帳本中…', 'Loading T-2m ledger…')}</span>
      </div>
    );
  }

  const s = ledger.summary;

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
          <div className="kpi-label">{t(lang, '帳本總筆數', 'Ledger Records')}</div>
          <div className="kpi-val">{s.total_entries}</div>
          <div className="kpi-sub">
            {t(lang, `已鎖定 ${s.locked_count} · 已結算 ${s.settled_count}`, `Locked ${s.locked_count} · Settled ${s.settled_count}`)}
          </div>
        </div>
        <div className="kpi-card">
          <div className="kpi-label">{t(lang, '待結算注碼', 'Pending Locked Stake')}</div>
          <div className="kpi-val text-amber">{fmtHkd(s.locked_stake_hkd)}</div>
          <div className="kpi-sub">{t(lang, 'SQLite 持久化儲存', 'Persisted in SQLite')}</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-label">{t(lang, '已結算累計盈虧', 'Settled Cumulative P&L')}</div>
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
          <div className="kpi-sub">{t(lang, '按真實鎖定注單核對', 'Audited from locked tickets')}</div>
        </div>
      </div>

      <section className="panel">
        <div className="panel-header">
          <h2 className="panel-title">{t(lang, 'T-2m 實戰鎖定與結算帳本', 'T-2m Execution Audit Ledger')}</h2>
        </div>
        <div className="table-scroll">
          <table className="data-table">
            <thead>
              <tr>
                <th className="sticky-col">{t(lang, '賽日 / 場次', 'Meeting / Race')}</th>
                <th>{t(lang, '策略 / α', 'Strategy / α')}</th>
                <th>{t(lang, '鎖定注單', 'Tickets')}</th>
                <th className="num-col">{t(lang, '注碼', 'Stake')}</th>
                <th className="num-col">Avg EV</th>
                <th>{t(lang, '賽果前四', 'Top-4')}</th>
                <th className="num-col">{t(lang, '盈虧', 'P&L')}</th>
                <th>{t(lang, '狀態 / 操作', 'Status / Action')}</th>
              </tr>
            </thead>
            <tbody>
              {ledger.entries.map((e) => {
                const sl = STRATEGY_LABELS[e.strategy_type] ?? { zh: e.strategy_type, en: e.strategy_type };
                return (
                  <tr key={e.id}>
                    <td className="sticky-col">
                      <div style={{ fontWeight: 700 }}>
                        {e.meeting_date} · R{e.race_no}
                      </div>
                      <div style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
                        {t(lang, e.race_name_zh, e.race_name_en)}
                      </div>
                    </td>
                    <td>
                      <span className="tag tag-muted">{t(lang, sl.zh, sl.en)}</span>
                      <div className="mono text-sky" style={{ fontSize: 10.5, marginTop: 2 }}>
                        α {(e.alpha_used * 100).toFixed(1)}% · {e.execution_mode}
                      </div>
                    </td>
                    <td>
                      {e.tickets.length === 0 ? (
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
                    <td className="num-col">{fmtHkd(e.total_stake_hkd)}</td>
                    <td className="num-col">{e.avg_ev > 0 ? fmtEv(e.avg_ev) : '—'}</td>
                    <td className="mono">
                      {e.result_top4 ? e.result_top4.join('-') : '—'}
                    </td>
                    <td className={`num-col ${e.pnl_hkd === null ? 'text-muted' : e.pnl_hkd > 0 ? 'text-emerald' : e.pnl_hkd < 0 ? 'text-coral' : 'text-secondary'}`} style={{ fontWeight: 700 }}>
                      {e.pnl_hkd === null ? '—' : `${e.pnl_hkd > 0 ? '+' : ''}${fmtHkd(e.pnl_hkd)}`}
                    </td>
                    <td>
                      {e.status === 'SETTLED' ? (
                        <span className="tag tag-emerald">
                          <CheckCircle2 size={10} /> {t(lang, '已結算', 'SETTLED')}
                        </span>
                      ) : (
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
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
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
