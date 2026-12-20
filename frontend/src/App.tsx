import React, { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { Loader2 } from 'lucide-react';
import {
  fetchLedger,
  fetchMeeting,
  postAdminSyncAdvanced,
  postAdminSyncFull,
  postAdminSyncLifecycle,
  postAdminSyncLive,
  postLockT2m,
  postSettleLock,
  postUploadCsv,
} from './api';
import { AdminDrawerModal } from './components/AdminDrawerModal';
import { HeaderBar } from './components/HeaderBar';
import { RaceOverview } from './components/RaceOverview';
import { RaceTabs } from './components/RaceTabs';
import { t } from './i18n';
import {
  Lang,
  LedgerResponse,
  MeetingQueryParams,
  MeetingResponse,
  RaceSubTab,
  Theme,
  TopSection,
} from './types';

// Code-split secondary views into separate chunks
const SpeedMapView = lazy(() => import('./components/SpeedMapView'));
const BetBuilderView = lazy(() => import('./components/BetBuilderView'));
const RaceSimulatorView = lazy(() =>
  import('./components/RaceSimulatorView').then((m) => ({ default: m.RaceSimulatorView })),
);
const ExecutiveSummary = lazy(() => import('./components/ExecutiveSummary'));
const BacktestCalibration = lazy(() => import('./components/BacktestCalibration'));
const AuditLedger = lazy(() => import('./components/AuditLedger'));

const DEFAULT_PARAMS: MeetingQueryParams = {
  mode: 'Mode B',
  bankroll: 10000,
  daily_cap: 2500,
  kelly: 0.25,
  rebate: false,
  min_ev: 1.06,
  turf_rail: 0,
  turf_pace: 0,
  awt_rail: 0,
  awt_pace: 0,
};

export const App: React.FC = () => {
  const [lang, setLang] = useState<Lang>(() => {
    const saved = localStorage.getItem('turfedge_lang');
    return saved === 'en' ? 'en' : 'zh';
  });
  const [theme, setTheme] = useState<Theme>(() => {
    const saved = localStorage.getItem('turfedge_theme');
    return saved === 'light' ? 'light' : 'dark';
  });
  const [params, setParams] = useState<MeetingQueryParams>(DEFAULT_PARAMS);
  const [meeting, setMeeting] = useState<MeetingResponse | null>(null);
  const [ledger, setLedger] = useState<LedgerResponse | null>(null);
  const [lastEtag, setLastEtag] = useState<string | null>(null);
  const [lastCacheHeader, setLastCacheHeader] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [section, setSection] = useState<TopSection>('race');
  const [selectedRaceNo, setSelectedRaceNo] = useState<number>(1);
  const [raceSubTab, setRaceSubTab] = useState<RaceSubTab>('overview');

  const [sseConnected, setSseConnected] = useState(false);
  const [adminToken, setAdminToken] = useState<string>(() => localStorage.getItem('turfedge_admin_token') || '');
  const [adminOpen, setAdminOpen] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [locking, setLocking] = useState(false);
  const [toast, setToast] = useState<{ msg: string; tone: 'ok' | 'warn' | 'err' } | null>(null);

  const toastTimerRef = useRef<number | null>(null);
  const paramsRef = useRef<MeetingQueryParams>(params);
  paramsRef.current = params;

  const showToast = useCallback((msg: string, tone: 'ok' | 'warn' | 'err' = 'ok') => {
    setToast({ msg, tone });
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), 3600);
  }, []);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    localStorage.setItem('turfedge_theme', theme);
  }, [theme]);

  useEffect(() => {
    document.documentElement.setAttribute('lang', lang === 'zh' ? 'zh-Hant' : 'en');
    localStorage.setItem('turfedge_lang', lang);
  }, [lang]);

  useEffect(() => {
    localStorage.setItem('turfedge_admin_token', adminToken);
  }, [adminToken]);

  const loadMeeting = useCallback(async (p: MeetingQueryParams) => {
    try {
      const res = await fetchMeeting(p);
      setMeeting(res.data);
      setLastEtag(res.etag);
      setLastCacheHeader(res.cacheHeader);
      setError(null);
    } catch (e) {
      setError(String(e));
    }
  }, []);

  const loadLedger = useCallback(async () => {
    try {
      const data = await fetchLedger();
      setLedger(data);
    } catch {
      // silent retry on open
    }
  }, []);

  useEffect(() => {
    loadMeeting(params);
  }, [params, loadMeeting]);

  useEffect(() => {
    if (section === 'ledger') {
      loadLedger();
    }
  }, [section, loadLedger]);

  // Persistent single-flight SSE stream listener
  useEffect(() => {
    const es = new EventSource('/api/stream/odds');
    es.onopen = () => setSseConnected(true);
    es.addEventListener('status', () => setSseConnected(true));
    es.addEventListener('tick', () => {
      setSseConnected(true);
      loadMeeting(paramsRef.current);
    });
    es.onerror = () => setSseConnected(false);
    return () => {
      es.close();
      setSseConnected(false);
    };
  }, [loadMeeting]);

  // Smart race-day auto-refresh (30s near post/results window, 90s otherwise)
  useEffect(() => {
    if (!meeting || meeting.data_mode !== 'HKJC_LIVE') return;
    const nearAction = meeting.races.some(
      (r) =>
        r.race_status === 'LOCKING_SOON' ||
        (r.minutes_to_post !== null &&
          r.minutes_to_post !== undefined &&
          r.minutes_to_post <= 6 &&
          r.minutes_to_post >= -15 &&
          r.race_status !== 'FINISHED'),
    );
    const intervalMs = nearAction ? 30_000 : 90_000;
    const timer = window.setInterval(() => {
      loadMeeting(paramsRef.current);
    }, intervalMs);
    return () => window.clearInterval(timer);
  }, [meeting, loadMeeting]);

  const handleParamsChange = (patch: Partial<MeetingQueryParams>) => {
    setParams((prev) => ({ ...prev, ...patch }));
  };

  const handleSyncLive = async () => {
    setSyncing(true);
    try {
      const res = await postAdminSyncLive(adminToken);
      if (!res.ok) {
        showToast(
          res.status === 401
            ? t(lang, '需要 Admin Token 才可執行同步 (HTTP 401)', 'Admin Token required for sync (HTTP 401)')
            : res.detail || `Error ${res.status}`,
          'warn',
        );
        if (res.status === 401) setAdminOpen(true);
        return;
      }
      await loadMeeting(params);
      showToast(t(lang, `即時賠率已同步 (v${res.version})`, `Live odds synced (v${res.version})`), 'ok');
    } finally {
      setSyncing(false);
    }
  };

  const handleSyncFull = async () => {
    const res = await postAdminSyncFull(adminToken);
    if (!res.ok) {
      showToast(res.detail || `HTTP ${res.status}`, 'warn');
      return;
    }
    await loadMeeting(params);
    showToast(t(lang, `全場賽事已重置 (v${res.version})`, `Full card reloaded (v${res.version})`), 'ok');
  };

  const handleSyncAdvanced = async () => {
    const res = await postAdminSyncAdvanced(adminToken);
    if (!res.ok) {
      showToast(
        res.status === 401
          ? t(lang, '需要 Admin Token 才可同步進階數據 (HTTP 401)', 'Admin Token required (HTTP 401)')
          : res.detail || `HTTP ${res.status}`,
        'warn',
      );
      if (res.status === 401) setAdminOpen(true);
      return;
    }
    await loadMeeting(params);
    const cov = res.coverage;
    showToast(
      cov
        ? t(
            lang,
            `進階同步 (${res.phase})：走位 ${cov.history_parsed}/${cov.total_runners} · 分段 ${cov.sectional_synced}/${cov.total_runners} · 試閘 ${cov.barrier_trials_matched}`,
            `Advanced sync (${res.phase}): Pos ${cov.history_parsed}/${cov.total_runners} · Sec ${cov.sectional_synced}/${cov.total_runners} · BT ${cov.barrier_trials_matched}`,
          )
        : t(lang, `進階同步批次完成 (${res.phase})`, `Advanced sync done (${res.phase})`),
      'ok',
    );
  };

  const handleSyncLifecycle = async () => {
    const res = await postAdminSyncLifecycle(adminToken);
    if (!res.ok) {
      showToast(
        res.status === 401
          ? t(lang, '需要 Admin Token 才可同步賽果／作實 (HTTP 401)', 'Admin Token required (HTTP 401)')
          : res.detail || `HTTP ${res.status}`,
        'warn',
      );
      if (res.status === 401) setAdminOpen(true);
      return;
    }
    await loadMeeting(params);
    const lk = res.locked_races?.length ?? 0;
    const rc = res.results_captured?.length ?? 0;
    const sc = res.sectionals_synced?.length ?? 0;
    showToast(
      t(
        lang,
        `同步完成：臨場作實 ${lk} 場 · 新完場賽果 ${rc} 場 · 新分段 ${sc} 場`,
        `Synced: locked ${lk} · results ${rc} · sectionals ${sc}`,
      ),
      'ok',
    );
  };

  const handleUploadCsv = async (file: File) => {
    const res = await postUploadCsv(file, adminToken);
    if (!res.ok) {
      showToast(res.detail || `HTTP ${res.status}`, 'err');
      return;
    }
    await loadMeeting(params);
    showToast(
      t(lang, `已套用 ${res.rows_applied} 筆 CSV 覆蓋數據`, `Applied ${res.rows_applied} CSV overlay rows`),
      'ok',
    );
  };

  const handleLockT2m = async (raceNo: number) => {
    if (!adminToken.trim()) {
      showToast(
        t(lang, '請先在管理員面板填入 Admin Token 才能寫入 T-2m 帳本', 'Unlock Admin Token first to write T-2m locks'),
        'warn',
      );
      setAdminOpen(true);
      return;
    }
    setLocking(true);
    try {
      const res = await postLockT2m(raceNo, params, adminToken);
      if (!res.ok) {
        showToast(res.detail || `HTTP ${res.status}`, 'warn');
        if (res.status === 401) setAdminOpen(true);
        return;
      }
      await loadLedger();
      showToast(
        t(
          lang,
          `已鎖定 R${raceNo}（${res.tickets_locked} 注）並寫入 SQLite 帳本`,
          `Locked R${raceNo} (${res.tickets_locked} tickets) into SQLite ledger`,
        ),
        'ok',
      );
    } finally {
      setLocking(false);
    }
  };

  const handleSettle = async (lockId: number, top4: number[] | null) => {
    if (!adminToken.trim()) {
      showToast(t(lang, '結算需要 Admin Token (HTTP 401)', 'Admin Token required to settle (HTTP 401)'), 'warn');
      setAdminOpen(true);
      return;
    }
    const res = await postSettleLock(lockId, top4, adminToken);
    if (!res.ok) {
      showToast(res.detail || `HTTP ${res.status}`, 'warn');
      return;
    }
    await loadLedger();
    const s = res.settlement;
    showToast(
      t(
        lang,
        `已結算前四 ${s.result_top4.join('-')} · 盈虧 ${s.pnl_hkd >= 0 ? '+' : ''}$${Math.round(s.pnl_hkd)}`,
        `Settled ${s.result_top4.join('-')} · P&L ${s.pnl_hkd >= 0 ? '+' : ''}$${Math.round(s.pnl_hkd)}`,
      ),
      'ok',
    );
  };

  const activeRace = meeting?.races.find((r) => r.race_no === selectedRaceNo) ?? meeting?.races[0];

  const lazyFallback = (
    <div className="panel loading-panel">
      <Loader2 size={18} className="spin" />
      <span>{t(lang, '載入模組中…', 'Loading module…')}</span>
    </div>
  );

  return (
    <div className="app-shell">
      <HeaderBar
        meeting={meeting}
        params={params}
        onParamsChange={handleParamsChange}
        lang={lang}
        onToggleLang={() => setLang((l) => (l === 'zh' ? 'en' : 'zh'))}
        theme={theme}
        onToggleTheme={() => setTheme((th) => (th === 'dark' ? 'light' : 'dark'))}
        sseConnected={sseConnected}
        adminUnlocked={Boolean(adminToken.trim())}
        onOpenAdmin={() => setAdminOpen(true)}
        onQuickSync={handleSyncLive}
        syncing={syncing}
      />

      {meeting && (
        <RaceTabs
          races={meeting.races}
          section={section}
          selectedRaceNo={selectedRaceNo}
          lang={lang}
          onSelectSection={setSection}
          onSelectRace={(no) => {
            setSelectedRaceNo(no);
            setSection('race');
          }}
        />
      )}

      <main className="main-content">
        <div className="container">
          {error && (
            <div className="panel panel-body text-coral" style={{ marginTop: 16 }}>
              {error}
            </div>
          )}

          {!meeting && !error && (
            <div className="loading-panel" style={{ marginTop: 40 }}>
              <Loader2 size={24} className="spin text-sky" />
              <span>{t(lang, '正在初始化 TurfEdge Quant 量化終端…', 'Initializing TurfEdge Quant terminal…')}</span>
            </div>
          )}

          {meeting && section === 'race' && activeRace && (
            <>
              <div className="subnav-bar">
                <div className="subnav-tabs">
                  <button
                    id="subtab-overview"
                    type="button"
                    className={`subtab ${raceSubTab === 'overview' ? 'active' : ''}`}
                    onClick={() => setRaceSubTab('overview')}
                  >
                    {t(lang, '賽事與值博分析', 'Race Overview')}
                  </button>
                  <button
                    id="subtab-speedmap"
                    type="button"
                    className={`subtab ${raceSubTab === 'speedmap' ? 'active' : ''}`}
                    onClick={() => setRaceSubTab('speedmap')}
                  >
                    {t(lang, '步速圖與偏差調整', 'Speed Map & Bias')}
                  </button>
                  <button
                    id="subtab-evmatrix"
                    type="button"
                    className={`subtab ${raceSubTab === 'evmatrix' ? 'active' : ''}`}
                    onClick={() => setRaceSubTab('evmatrix')}
                  >
                    {t(lang, '投注部署 & EV 矩陣', 'Bet Builder & EV')}
                  </button>
                  <button
                    id="subtab-simulator"
                    type="button"
                    className={`subtab ${raceSubTab === 'simulator' ? 'active' : ''}`}
                    onClick={() => setRaceSubTab('simulator')}
                  >
                    {t(lang, '賽事模擬器', 'Race Simulator')}
                  </button>
                </div>

                <div className="race-meta-line">
                  <span className="race-meta-title">
                    R{activeRace.race_no} {t(lang, activeRace.race_name_zh, activeRace.race_name)}
                  </span>
                  <span>·</span>
                  <span>{activeRace.post_time_hkt} HKT</span>
                  <span>·</span>
                  <span>{t(lang, activeRace.class_zh, activeRace.class)} ({activeRace.rating_band})</span>
                  <span>·</span>
                  <span>{activeRace.distance}m {t(lang, activeRace.surface_zh, activeRace.surface)} {activeRace.rail_config}</span>
                </div>
              </div>

              {raceSubTab === 'overview' && (
                <RaceOverview
                  key={activeRace.race_no}
                  race={activeRace}
                  dailyCap={params.daily_cap}
                  totalDailyArmed={meeting.meeting_summary.total_armed_stake_hkd}
                  empiricalBias={meeting.empirical_bias ?? null}
                  lang={lang}
                  onLockT2m={handleLockT2m}
                  locking={locking}
                  onOpenBetBuilder={() => setRaceSubTab('evmatrix')}
                />
              )}

              {raceSubTab === 'speedmap' && (
                <Suspense fallback={lazyFallback}>
                  <SpeedMapView
                    race={activeRace}
                    params={params}
                    onParamsChange={handleParamsChange}
                    lang={lang}
                  />
                </Suspense>
              )}

              {raceSubTab === 'evmatrix' && (
                <Suspense fallback={lazyFallback}>
                  <BetBuilderView
                    race={activeRace}
                    params={params}
                    onParamsChange={handleParamsChange}
                    totalDailyArmed={meeting.meeting_summary.total_armed_stake_hkd}
                    lang={lang}
                    onToast={showToast}
                  />
                </Suspense>
              )}

              {raceSubTab === 'simulator' && (
                <Suspense fallback={lazyFallback}>
                  <RaceSimulatorView
                    race={activeRace}
                    lang={lang}
                    onToast={showToast}
                  />
                </Suspense>
              )}
            </>
          )}

          {meeting && section === 'summary' && (
            <div style={{ marginTop: 14 }}>
              <Suspense fallback={lazyFallback}>
                <ExecutiveSummary
                  meeting={meeting}
                  lastEtag={lastEtag}
                  lastCacheHeader={lastCacheHeader}
                  lang={lang}
                  onSelectRace={(no) => {
                    setSelectedRaceNo(no);
                    setSection('race');
                    setRaceSubTab('overview');
                  }}
                  onOpenBetBuilder={(no) => {
                    setSelectedRaceNo(no);
                    setSection('race');
                    setRaceSubTab('evmatrix');
                  }}
                  onToast={showToast}
                />
              </Suspense>
            </div>
          )}

          {section === 'backtest' && (
            <div style={{ marginTop: 14 }}>
              <Suspense fallback={lazyFallback}>
                <BacktestCalibration lang={lang} />
              </Suspense>
            </div>
          )}

          {section === 'ledger' && (
            <div style={{ marginTop: 14 }}>
              <Suspense fallback={lazyFallback}>
                <AuditLedger ledger={ledger} lang={lang} onSettle={handleSettle} />
              </Suspense>
            </div>
          )}
        </div>
      </main>

      {adminOpen && (
        <AdminDrawerModal
          lang={lang}
          token={adminToken}
          onTokenChange={setAdminToken}
          onClose={() => setAdminOpen(false)}
          onSyncLive={handleSyncLive}
          onSyncFull={handleSyncFull}
          onSyncAdvanced={handleSyncAdvanced}
          onSyncLifecycle={handleSyncLifecycle}
          onUploadCsv={handleUploadCsv}
        />
      )}

      {toast && (
        <div
          className="toast"
          style={{
            borderColor:
              toast.tone === 'ok'
                ? 'var(--accent-emerald)'
                : toast.tone === 'warn'
                ? 'var(--accent-amber)'
                : 'var(--accent-coral)',
          }}
        >
          {toast.msg}
        </div>
      )}
    </div>
  );
};

export default App;
