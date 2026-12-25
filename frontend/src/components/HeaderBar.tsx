import React from 'react';
import { RefreshCw, Settings } from 'lucide-react';
import { t } from '../i18n';
import { HistoricalMeetingItem, Lang, MeetingResponse, Theme, TopSection } from '../types';

interface HeaderBarProps {
  meeting: MeetingResponse | null;
  historyMeetings: HistoricalMeetingItem[];
  selectedMeetingKey: string;
  onSelectMeeting: (meetingDate: string | null, venue: string | null) => void;
  section: TopSection;
  onSelectSection: (section: TopSection) => void;
  lang: Lang;
  onSetLang: (lang: Lang) => void;
  theme: Theme;
  onSetTheme: (theme: Theme) => void;
  sseConnected: boolean;
  liveOddsTime?: string | null;
  adminUnlocked: boolean;
  hasCustomParams: boolean;
  onOpenSettings: () => void;
  onQuickSync: () => void;
  syncing: boolean;
  children?: React.ReactNode;
}

export const HeaderBar: React.FC<HeaderBarProps> = ({
  meeting,
  historyMeetings,
  selectedMeetingKey,
  onSelectMeeting,
  section,
  onSelectSection,
  lang,
  onSetLang,
  theme,
  onSetTheme,
  sseConnected,
  liveOddsTime,
  adminUnlocked,
  hasCustomParams,
  onOpenSettings,
  onQuickSync,
  syncing,
  children,
}) => {
  const isLive = meeting?.data_mode === 'HKJC_LIVE';
  const isArchive = meeting?.data_mode === 'HKJC_ARCHIVE' || Boolean(meeting?.is_historical);

  const navItems: Array<{ id: TopSection; zh: string; en: string }> = [
    { id: 'summary', zh: '全卡部署', en: 'Full Card' },
    { id: 'race', zh: '單場分析', en: 'Race Analysis' },
    { id: 'backtest', zh: '回測校準', en: 'Backtest' },
    { id: 'ledger', zh: '帳本', en: 'Ledger' },
  ];

  const themeItems: Array<{ id: Theme; zh: string; en: string }> = [
    { id: 'midnight', zh: '午夜', en: 'Midnight' },
    { id: 'carbon', zh: '炭灰', en: 'Carbon' },
    { id: 'ivory', zh: '象牙', en: 'Ivory' },
  ];

  return (
    <header className="top-header">
      <div className="container">
        <div className="header-row">
          <div className="header-left">
            <div className="brand-group">
              <div className="brand-mark" aria-hidden="true">
                TE
              </div>
              <h1 className="brand-title">TurfEdge</h1>
            </div>

            {historyMeetings.length > 0 ? (
              <div style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                <select
                  id="meeting-history-select"
                  className={`meeting-select mono ${isArchive ? 'is-archive' : ''}`}
                  aria-label={t(lang, '切換賽日／歷史歸檔', 'Switch Meeting / History')}
                  value={selectedMeetingKey}
                  onChange={(e) => {
                    const val = e.target.value;
                    if (val === 'LIVE') {
                      onSelectMeeting(null, null);
                    } else {
                      const [dt, vn] = val.split('|');
                      onSelectMeeting(dt, vn);
                    }
                  }}
                >
                  {historyMeetings.map((m) => {
                    const key = m.is_live ? 'LIVE' : `${m.meeting_date}|${m.venue}`;
                    const vLbl = lang === 'zh' ? m.venue_zh : m.venue;
                    const suffix = m.is_live
                      ? t(lang, `最新 ${m.total_races}場`, `LIVE ${m.total_races}R`)
                      : t(lang, `歷史 ${m.finished_races}/${m.total_races}完場`, `ARC ${m.finished_races}/${m.total_races}`);
                    return (
                      <option key={`${m.meeting_date}|${m.venue}`} value={key}>
                        {vLbl} {m.meeting_date} · {suffix}
                      </option>
                    );
                  })}
                </select>
                {isArchive && (
                  <button
                    id="back-to-live-btn"
                    type="button"
                    className="btn"
                    style={{ padding: '2px 7px', fontSize: 10.5 }}
                    onClick={() => onSelectMeeting(null, null)}
                  >
                    {t(lang, '返回最新', 'Live')}
                  </button>
                )}
              </div>
            ) : (
              <span className="meeting-pill mono" title={isLive ? 'HKJC Live Fixture' : isArchive ? 'HKJC Archive' : 'Simulated Fixture'}>
                {meeting
                  ? `${t(lang, meeting.venue_zh, meeting.venue)} ${meeting.meeting_date}`
                  : t(lang, '載入中…', 'Loading…')}
              </span>
            )}

            <div className="header-divider" />

            <nav className="primary-nav" aria-label="Primary Sections">
              {navItems.map((item) => (
                <button
                  key={item.id}
                  id={`nav-${item.id}`}
                  type="button"
                  className={`primary-nav-btn ${section === item.id ? 'active' : ''}`}
                  onClick={() => onSelectSection(item.id)}
                >
                  {t(lang, item.zh, item.en)}
                </button>
              ))}
            </nav>
          </div>

          <div className="header-controls">
            <div
              className="live-indicator"
              title={
                isArchive
                  ? t(lang, '檢視歷史歸檔賽日（官方賽果已凍結保存）', 'Viewing archived historical meeting (frozen official results)')
                  : isLive
                  ? t(lang, '每 10 秒自動刷新當前場次 HKJC 即時賠率（無人開頁每 1 分鐘巡檢）', 'Auto-refreshes active race HKJC odds every 10s (1m cron)')
                  : t(lang, '離線模擬模式', 'Simulated Mode')
              }
            >
              <span className={`live-dot ${(sseConnected || Boolean(liveOddsTime)) && isLive ? 'connected' : isArchive ? 'archive' : ''}`} />
              <span className="mono">
                {isArchive
                  ? t(lang, '歷史歸檔', 'ARCHIVE')
                  : !isLive
                  ? t(lang, '模擬', 'SIM')
                  : liveOddsTime
                  ? `${t(lang, '10s', '10s')} ${liveOddsTime}`
                  : sseConnected
                  ? t(lang, '即時', 'LIVE')
                  : t(lang, '連線', 'SYNC')}
              </span>
              {!isArchive && (
                <button
                  id="quick-sync-btn"
                  type="button"
                  onClick={onQuickSync}
                  disabled={syncing}
                  aria-label={t(lang, '手動刷新賠率', 'Refresh live odds')}
                  title={t(lang, '手動刷新賠率 (需 Admin Token)', 'Refresh live odds (Admin)')}
                  style={{
                    border: 'none',
                    background: 'transparent',
                    padding: '0 0 0 3px',
                    display: 'inline-flex',
                    alignItems: 'center',
                    cursor: syncing ? 'wait' : 'pointer',
                    color: 'var(--text-muted)',
                  }}
                >
                  <RefreshCw size={11} className={syncing ? 'spin' : ''} />
                </button>
              )}
            </div>

            <div className="seg-group" role="group" aria-label="Theme Switcher">
              {themeItems.map((item) => (
                <button
                  key={item.id}
                  id={`theme-btn-${item.id}`}
                  type="button"
                  className={`seg-btn ${theme === item.id ? 'active' : ''}`}
                  onClick={() => onSetTheme(item.id)}
                >
                  {t(lang, item.zh, item.en)}
                </button>
              ))}
            </div>

            <div className="seg-group" role="group" aria-label="Language Switcher">
              <button
                id="lang-btn-zh"
                type="button"
                className={`seg-btn ${lang === 'zh' ? 'active' : ''}`}
                onClick={() => onSetLang('zh')}
              >
                繁
              </button>
              <button
                id="lang-btn-en"
                type="button"
                className={`seg-btn ${lang === 'en' ? 'active' : ''}`}
                onClick={() => onSetLang('en')}
              >
                EN
              </button>
            </div>

            <button
              id="admin-panel-btn"
              type="button"
              className="btn"
              onClick={onOpenSettings}
              title={t(lang, '設定與管理員控制', 'Settings & Admin Controls')}
            >
              <Settings size={13} />
              <span>{t(lang, '設定', 'Settings')}</span>
              {(adminUnlocked || hasCustomParams) && <span className="badge-dot" />}
            </button>
          </div>
        </div>
      </div>
      {children}
    </header>
  );
};
