import React, { useRef, useState } from 'react';
import { Lock, RefreshCw, Upload, X } from 'lucide-react';
import { t } from '../i18n';
import { Lang } from '../types';

interface AdminDrawerModalProps {
  lang: Lang;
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
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="panel-header">
          <h3 className="panel-title">
            <Lock size={14} className="text-sky" />
            <span>{t(lang, '管理員權限與寫入控制', 'Admin Controls & Read/Write Isolation')}</span>
          </h3>
          <button type="button" className="btn btn-icon" onClick={onClose}>
            <X size={14} />
          </button>
        </div>
        <div className="panel-body" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
            {t(
              lang,
              '公開讀取端點（/api/meeting、/api/backtest、/api/audit-ledger）無須驗證；所有寫入／爬蟲同步／T-2m 鎖定端點受 X-Admin-Token 與 Rate Limit 保護（無權限會回傳 HTTP 401）。',
              'Read endpoints are public and ETag-cached. Write/sync/lock/settle routes require X-Admin-Token and are rate-limited (HTTP 401 when missing).',
            )}
          </div>

          <div>
            <label style={{ display: 'block', fontSize: 11.5, fontWeight: 700, marginBottom: 4 }}>
              X-Admin-Token
            </label>
            <div style={{ display: 'flex', gap: 8 }}>
              <input
                id="admin-token-input"
                type="password"
                value={token}
                onChange={(e) => onTokenChange(e.target.value)}
                placeholder="turfedge-local-admin"
                style={{
                  flex: 1,
                  padding: '7px 10px',
                  borderRadius: 6,
                  border: '1px solid var(--border-strong)',
                  background: 'var(--bg-elevated)',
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
              {t(lang, '本地原型預設 Token：turfedge-local-admin', 'Local prototype default token: turfedge-local-admin')}
            </div>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy}
              onClick={() => run(onSyncLive)}
            >
              <RefreshCw size={13} className={busy ? 'spin' : ''} />
              <span>{t(lang, '即時同步賠率', 'Sync Live Odds')}</span>
            </button>
            <button
              type="button"
              className="btn"
              disabled={busy}
              onClick={() => run(onSyncFull)}
            >
              <RefreshCw size={13} />
              <span>{t(lang, '重載全場賽事', 'Full Card Reset')}</span>
            </button>
          </div>
          {onSyncAdvanced && (
            <button
              id="sync-advanced-btn"
              type="button"
              className="btn"
              disabled={busy}
              onClick={() => run(onSyncAdvanced)}
            >
              <RefreshCw size={13} className={busy ? 'spin' : ''} />
              <span>{t(lang, '同步進階走位／400m分段（分批寫入 D1）', 'Sync Advanced Running Pos & 400m Sectionals')}</span>
            </button>
          )}
          {onSyncLifecycle && (
            <button
              id="sync-lifecycle-btn"
              type="button"
              className="btn btn-primary"
              disabled={busy}
              onClick={() => run(onSyncLifecycle)}
            >
              <RefreshCw size={13} className={busy ? 'spin' : ''} />
              <span>{t(lang, '同步臨場作實／完場官方賽果', 'Sync T-3m Locks & Official Results')}</span>
            </button>
          )}

          <div style={{ borderTop: '1px solid var(--border-subtle)', paddingTop: 12 }}>
            <div style={{ fontSize: 12, fontWeight: 700, marginBottom: 4 }}>
              {t(lang, '上傳自訂 CSV 賠率／評分覆蓋', 'Upload CSV Odds / Rating Override')}
            </div>
            <div style={{ fontSize: 11, color: 'var(--text-muted)', marginBottom: 8 }}>
              <span className="mono">race_no,horse_no,tote_odds,aus_odds,base_form_vs_par</span>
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
              <Upload size={13} />
              <span>{t(lang, '選擇 CSV 並套用', 'Select & Apply CSV')}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
