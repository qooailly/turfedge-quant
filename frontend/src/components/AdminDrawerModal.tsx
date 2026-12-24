import React, { useRef, useState } from 'react';
import { Lock, RefreshCw, SlidersHorizontal, Upload, X } from 'lucide-react';
import { t } from '../i18n';
import { ExecMode, Lang, MeetingQueryParams } from '../types';

interface AdminDrawerModalProps {
  lang: Lang;
  params: MeetingQueryParams;
  onParamsChange: (patch: Partial<MeetingQueryParams>) => void;
  token: string;
  onTokenChange: (v: string) => void;
  onClose: () => void;
  onSyncLive: () => Promise<void>;
  onSyncFull: () => Promise<void>;
  onSyncAdvanced?: () => Promise<void>;
  onSyncLifecycle?: () => Promise<void>;
  onUploadCsv: (file: File) => Promise<void>;
}

export const AdminDrawerModal: React.FC<AdminDrawerModalProps> = ({
  lang,
  params,
  onParamsChange,
  token,
  onTokenChange,
  onClose,
  onSyncLive,
  onSyncFull,
  onSyncAdvanced,
  onSyncLifecycle,
  onUploadCsv,
}) => {
  const fileRef = useRef<HTMLInputElement | null>(null);
  const [busy, setBusy] = useState(false);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    try {
      await fn();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 520 }}>
        <div className="panel-header">
          <h3 className="panel-title">
            <SlidersHorizontal size={14} className="text-sky" />
            <span>{t(lang, '設定與管理員控制', 'Settings & Admin Controls')}</span>
          </h3>
          <button type="button" className="btn btn-icon" onClick={onClose} aria-label="Close">
            <X size={14} />
          </button>
        </div>

        <div className="panel-body" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          {/* Model & Bankroll Settings (moved out of the header for calm chrome) */}
          <div>
            <div className="settings-section-title">
              {t(lang, '模型與資金參數', 'Model & Bankroll Parameters')}
            </div>

            <div style={{ marginBottom: 10 }}>
              <div style={{ fontSize: 11.5, color: 'var(--text-secondary)', marginBottom: 4 }}>
                {t(lang, '執行模式', 'Execution Mode')}
              </div>
              <div className="seg-group" role="group" aria-label="Execution Mode" style={{ width: '100%' }}>
                {(['Mode A', 'Mode B', 'T-2m Lock'] as ExecMode[]).map((mode) => (
                  <button
                    key={mode}
                    id={`mode-btn-${mode.replace(/\s+/g, '-').toLowerCase()}`}
                    type="button"
                    className={`seg-btn ${params.mode === mode ? 'active' : ''}`}
                    style={{ flex: 1, padding: '5px 8px' }}
                    onClick={() => onParamsChange({ mode })}
                  >
                    {mode === 'Mode A'
                      ? t(lang, 'Mode A 早盤', 'Mode A Early')
                      : mode === 'Mode B'
                      ? t(lang, 'Mode B 臨場', 'Mode B Live')
                      : t(lang, 'T-2m 鎖定', 'T-2m Lock')}
                  </button>
                ))}
              </div>
            </div>

            <div className="settings-grid">
              <label className="settings-field">
                <span>{t(lang, '分數凱利倍數', 'Kelly Fraction')}</span>
                <select
                  id="kelly-select"
                  value={params.kelly}
                  onChange={(e) => onParamsChange({ kelly: Number(e.target.value) })}
                >
                  <option value={0.125}>1/8 Kelly</option>
                  <option value={0.25}>1/4 Kelly</option>
                  <option value={0.5}>1/2 Kelly</option>
                </select>
              </label>

              <label className="settings-field">
                <span>{t(lang, '最低 EV 門檻', 'Min EV Gate')}</span>
                <input
                  type="number"
                  min={1.0}
                  max={1.35}
                  step={0.01}
                  value={params.min_ev}
                  onChange={(e) => onParamsChange({ min_ev: Number(e.target.value) || 1.06 })}
                />
              </label>

              <label className="settings-field">
                <span>{t(lang, '本金 (HK$)', 'Bankroll (HK$)')}</span>
                <input
                  type="number"
                  min={1000}
                  max={1000000}
                  step={1000}
                  value={params.bankroll}
                  onChange={(e) => onParamsChange({ bankroll: Number(e.target.value) || 10000 })}
                />
              </label>

              <label className="settings-field">
                <span>{t(lang, '單日注碼上限 (HK$)', 'Daily Cap (HK$)')}</span>
                <input
                  type="number"
                  min={100}
                  max={500000}
                  step={100}
                  value={params.daily_cap}
                  onChange={(e) => onParamsChange({ daily_cap: Number(e.target.value) || 2500 })}
                />
              </label>
            </div>

            <label className="settings-toggle-row" style={{ marginTop: 10 }}>
              <span>{t(lang, '啟用 10% 回扣計算（≥ 2.0 倍獨贏）', 'Apply 10% Rebate (≥ 2.0 Win Odds)')}</span>
              <input
                id="rebate-toggle"
                type="checkbox"
                checked={params.rebate}
                onChange={(e) => onParamsChange({ rebate: e.target.checked })}
              />
            </label>

            <label className="settings-toggle-row" style={{ marginTop: 8 }}>
              <span>
                {t(
                  lang,
                  '香港盤潘頓／蔡明紹不作正式膽（轉作意見膽，預設關閉）',
                  'Exclude Purton / Chadwick as Formal Banker (Opinion Only, Off by Default)',
                )}
              </span>
              <input
                id="exclude-pc-toggle"
                type="checkbox"
                checked={Boolean(params.exclude_pc)}
                onChange={(e) => onParamsChange({ exclude_pc: e.target.checked })}
              />
            </label>
          </div>

          {/* Admin Sync & Token Section */}
          <div style={{ borderTop: '1px solid var(--border-subtle)', paddingTop: 14 }}>
            <div className="settings-section-title" style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
              <Lock size={11} className="text-sky" />
              <span>{t(lang, '管理員同步與資料維護', 'Admin Sync & Read/Write Controls')}</span>
            </div>

            <div style={{ marginBottom: 10 }}>
              <div style={{ display: 'flex', gap: 8 }}>
                <input
                  id="admin-token-input"
                  type="password"
                  value={token}
                  onChange={(e) => onTokenChange(e.target.value)}
                  placeholder="X-Admin-Token"
                  style={{
                    flex: 1,
                    padding: '6px 9px',
                    borderRadius: 4,
                    border: '1px solid var(--border-strong)',
                    background: 'var(--bg-canvas)',
                    fontFamily: 'var(--font-mono)',
                    fontSize: 12,
                  }}
                />
                <button
                  id="fill-demo-token-btn"
                  type="button"
                  className="btn"
                  onClick={() => onTokenChange('turfedge-local-admin')}
                >
                  {t(lang, '填入預設', 'Use Local')}
                </button>
              </div>
              <div style={{ fontSize: 10.5, color: 'var(--text-muted)', marginTop: 4 }}>
                {t(
                  lang,
                  '讀取公開；寫入／同步／鎖定受 X-Admin-Token 保護（預設：turfedge-local-admin）',
                  'Reads are public; sync/lock/write routes require X-Admin-Token.',
                )}
              </div>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
              <button
                type="button"
                className="btn btn-primary"
                disabled={busy}
                onClick={() => run(onSyncLive)}
              >
                <RefreshCw size={12} className={busy ? 'spin' : ''} />
                <span>{t(lang, '即時同步賠率', 'Sync Live Odds')}</span>
              </button>
              <button
                type="button"
                className="btn"
                disabled={busy}
                onClick={() => run(onSyncFull)}
              >
                <RefreshCw size={12} />
                <span>{t(lang, '重載全場賽事', 'Full Card Reset')}</span>
              </button>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 7, marginTop: 8 }}>
              {onSyncLifecycle && (
                <button
                  id="sync-lifecycle-btn"
                  type="button"
                  className="btn"
                  disabled={busy}
                  onClick={() => run(onSyncLifecycle)}
                >
                  <RefreshCw size={12} className={busy ? 'spin' : ''} />
                  <span>{t(lang, '同步臨場作實／完場官方賽果', 'Sync T-3m Locks & Official Results')}</span>
                </button>
              )}
              {onSyncAdvanced && (
                <button
                  id="sync-advanced-btn"
                  type="button"
                  className="btn"
                  disabled={busy}
                  onClick={() => run(onSyncAdvanced)}
                >
                  <RefreshCw size={12} className={busy ? 'spin' : ''} />
                  <span>{t(lang, '同步進階走位／400m分段（分批）', 'Sync Advanced Running Pos & 400m Sectionals')}</span>
                </button>
              )}
            </div>

            <div style={{ borderTop: '1px solid var(--border-subtle)', paddingTop: 10, marginTop: 12 }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                <div style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>
                  <strong style={{ color: 'var(--text-primary)' }}>
                    {t(lang, '自訂 CSV 賠率覆蓋', 'CSV Odds Override')}
                  </strong>
                  <div className="mono" style={{ fontSize: 10, color: 'var(--text-muted)' }}>
                    race_no,horse_no,tote_odds,aus_odds,base_form_vs_par
                  </div>
                </div>
                <input
                  ref={fileRef}
                  type="file"
                  accept=".csv"
                  style={{ display: 'none' }}
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) {
                      run(() => onUploadCsv(file));
                      e.target.value = '';
                    }
                  }}
                />
                <button
                  type="button"
                  className="btn"
                  disabled={busy}
                  onClick={() => fileRef.current?.click()}
                >
                  <Upload size={12} />
                  <span>{t(lang, '匯入 CSV', 'Upload CSV')}</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
