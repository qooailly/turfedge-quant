import React from 'react';
import { Moon, RefreshCw, Shield, Sun } from 'lucide-react';
import { t } from '../i18n';
import { ExecMode, Lang, MeetingQueryParams, MeetingResponse, Theme } from '../types';

interface HeaderBarProps {
  meeting: MeetingResponse | null;
  params: MeetingQueryParams;
  onParamsChange: (patch: Partial<MeetingQueryParams>) => void;
  lang: Lang;
  onToggleLang: () => void;
  theme: Theme;
  onToggleTheme: () => void;
  sseConnected: boolean;
  adminUnlocked: boolean;
  onOpenAdmin: () => void;
  onQuickSync: () => void;
  syncing: boolean;
}

export const HeaderBar: React.FC<HeaderBarProps> = ({
  meeting,
  params,
  onParamsChange,
  lang,
  onToggleLang,
  theme,
  onToggleTheme,
  sseConnected,
  adminUnlocked,
  onOpenAdmin,
  onQuickSync,
  syncing,
}) => {
  const tel = meeting?.telemetry;
  const isLive = meeting?.data_mode === 'HKJC_LIVE';

  return (
    <header className="top-header">
      <div className="container">
        <div className="header-row">
          <div className="brand-group">
            <div className="brand-mark" aria-hidden="true">
              TE
            </div>
            <div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <h1 className="brand-title">TurfEdge Quant</h1>
                {meeting && (
                  <span className={`tag ${isLive ? 'tag-emerald' : 'tag-amber'}`}>
                    {isLive ? t(lang, 'HKJC 實盤', 'HKJC LIVE') : t(lang, '離線模擬', 'SIMULATED')}
                  </span>
                )}
              </div>
              <div className="brand-subtitle">
                <span>
                  {meeting
                    ? `${t(lang, meeting.venue_zh, meeting.venue)} · ${meeting.meeting_date} · ${meeting.rail_summary}`
                    : t(lang, '載入賽事中…', 'Loading fixture…')}
                </span>
                {tel && (
                  <>
                    <span className="telemetry-sep">|</span>
                    <span>
                      {t(lang, tel.going_zh, tel.going)} ·{' '}
                      {tel.penetrometer !== null
                        ? t(lang, `硬度計 ${tel.penetrometer}`, `Pen ${tel.penetrometer}`)
                        : t(lang, '硬度計 待公佈', 'Pen Pending')}{' '}
                      · {t(lang, tel.weather_zh, tel.weather)}
                    </span>
                  </>
                )}
              </div>
            </div>
          </div>

          <div className="header-controls">
            <div className="seg-group" role="group" aria-label="Execution Mode">
              {(['Mode A', 'Mode B', 'T-2m Lock'] as ExecMode[]).map((mode) => (
                <button
                  key={mode}
                  id={`mode-btn-${mode.replace(/\s+/g, '-').toLowerCase()}`}
                  type="button"
                  className={`seg-btn ${params.mode === mode ? 'active' : ''}`}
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

            <div className="param-pill" title={t(lang, '分數凱利倍數', 'Fractional Kelly Multiplier')}>
              <span>Kelly</span>
              <select
                id="kelly-select"
                value={params.kelly}
                onChange={(e) => onParamsChange({ kelly: Number(e.target.value) })}
              >
                <option value={0.125}>1/8</option>
                <option value={0.25}>1/4</option>
                <option value={0.5}>1/2</option>
              </select>
            </div>

            <label className="param-pill" style={{ cursor: 'pointer' }}>
              <input
                id="rebate-toggle"
                type="checkbox"
                checked={params.rebate}
                onChange={(e) => onParamsChange({ rebate: e.target.checked })}
              />
              <span>{t(lang, '10% 回扣', 'Rebate')}</span>
            </label>

            <div className="live-indicator" title={t(lang, '單例 SSE 即時賠率流', 'Single-flight SSE live feed')}>
              <span className={`live-dot ${sseConnected ? 'connected' : ''}`} />
              <span>{sseConnected ? t(lang, 'SSE 連線中', 'SSE Live') : t(lang, '離線', 'Idle')}</span>
            </div>

            <button
              id="admin-panel-btn"
              type="button"
              className={`btn ${adminUnlocked ? 'btn-emerald' : ''}`}
              onClick={onOpenAdmin}
              title={t(lang, '管理員同步與權限隔離', 'Admin Sync & Auth')}
            >
              <Shield size={13} />
              <span>{adminUnlocked ? t(lang, '已解鎖', 'Admin') : t(lang, '管理員', 'Admin')}</span>
            </button>

            <button
              id="quick-sync-btn"
              type="button"
              className="btn btn-icon"
              onClick={onQuickSync}
              disabled={syncing}
              title={t(lang, '手動刷新賠率 (需 Admin Token)', 'Trigger live odds tick (Admin)')}
            >
              <RefreshCw size={13} className={syncing ? 'spin' : ''} />
            </button>

            <button
              id="lang-toggle-btn"
              type="button"
              className="btn"
              onClick={onToggleLang}
            >
              {lang === 'zh' ? 'EN' : '繁中'}
            </button>

            <button
              id="theme-toggle-btn"
              type="button"
              className="btn btn-icon"
              onClick={onToggleTheme}
              aria-label="Toggle Theme"
            >
              {theme === 'dark' ? <Sun size={14} /> : <Moon size={14} />}
            </button>
          </div>
        </div>
      </div>
    </header>
  );
};
