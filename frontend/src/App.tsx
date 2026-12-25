import React, { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { Loader2 } from 'lucide-react';
import {
  fetchLedger,
  fetchMeeting,
  fetchMeetingsHistory,
  fetchRaceLiveOdds,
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
  HistoricalMeetingItem,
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
  exclude_pc: false,
};

export const App: React.FC = () => {
  const [lang, setLang] = useState<Lang>(() => {
    const saved = localStorage.getItem('turfedge_lang');
    return saved === 'en' ? 'en' : 'zh';
  });
  const [theme, setTheme] = useState<Theme>(() => {
    const saved = localStorage.getItem('turfedge_theme');
    if (saved === 'carbon') return 'carbon';
    if (saved === 'ivory' || saved === 'light') return 'ivory';
    return 'midnight';
  });
  const [params, setParams] = useState<MeetingQueryParams>(DEFAULT_PARAMS);
  const [historyMeetings, setHistoryMeetings] = useState<HistoricalMeetingItem[]>([]);
  const [selectedMeeting, setSelectedMeeting] = useState<{ meeting_date: string; venue: string } | null>(null);
  const [meeting, setMeeting] = useState<MeetingResponse | null>(null);
  const [ledger, setLedger] = useState<LedgerResponse | null>(null);
  const [lastEtag, setLastEtag] = useState<string | null>(null);
  const [lastCacheHeader, setLastCacheHeader] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [section, setSection] = useState<TopSection>('race');
  const [selectedRaceNo, setSelectedRaceNo] = useState<number>(1);
  const [raceSubTab, setRaceSubTab] = useState<RaceSubTab>('overview');

  const [sseConnected, setSseConnected] = useState(false);
  const [liveOddsTime, setLiveOddsTime] = useState<string | null>(null);
  const [adminToken, setAdminToken] = useState<string>(() => {
    const saved = localStorage.getItem('turfedge_admin_token') || '';
    // Discard deprecated hardcoded local default if still cached in browser storage
    if (saved === 'turfedge-local-admin') {
      localStorage.removeItem('turfedge_admin_token');
      return '';
    }
    return saved;
  });
  const [adminOpen, setAdminOpen] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [locking, setLocking] = useState(false);
  const [toast, setToast] = useState<{ msg: string; tone: 'ok' | 'warn' | 'err' } | null>(null);

  const toastTimerRef = useRef<number | null>(null);
  const hasAutoSelectedRaceRef = useRef(false);
  const pendingJumpRaceRef = useRef<number | null>(null);
  const paramsRef = useRef<MeetingQueryParams>(params);
  paramsRef.current = params;
  const selectedMeetingRef = useRef(selectedMeeting);
  selectedMeetingRef.current = selectedMeeting;

  const showToast = useCallback((msg: string, tone: 'ok' | 'warn' | 'err' = 'ok') => {
    setToast({ msg, tone });
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), 3800);
  }, []);

  const showAdminError = useCallback(
    (status: number, detail?: string) => {
      if (status === 500) {
        showToast(
          t(
            lang,
            '伺服器未設定 ADMIN_TOKEN Secret（HTTP 500），寫入端點已鎖定。',
            'ADMIN_TOKEN secret is not configured (HTTP 500); write routes are locked.',
          ),
          'err',
        );
        return;
      }
      if (status === 401) {
        showToast(
          t(lang, 'Admin Token 無效或未填寫 (HTTP 401)', 'Invalid or missing Admin Token (HTTP 401)'),
          'warn',
        );
        setAdminOpen(true);
        return;
      }
      showToast(detail || `HTTP ${status}`, 'warn');
    },
    [lang, showToast],
  );

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    localStorage.setItem('turfedge_theme', theme);
  }, [theme]);

  useEffect(() => {
    document.documentElement.setAttribute('lang', lang === 'zh' ? 'zh-Hant' : 'en');
    localStorage.setItem('turfedge_lang', lang);
  }, [lang]);

  useEffect(() => {
    if (adminToken) {
      localStorage.setItem('turfedge_admin_token', adminToken);
    } else {
      localStorage.removeItem('turfedge_admin_token');
    }
  }, [adminToken]);

  const loadHistoryMeetings = useCallback(async () => {
    try {
      const data = await fetchMeetingsHistory();
      setHistoryMeetings(data.meetings || []);
    } catch {
      // non-fatal
    }
  }, []);

  const loadMeeting = useCallback(
    async (p: MeetingQueryParams, target?: { meeting_date: string; venue: string } | null) => {
      const activeTarget = target === undefined ? selectedMeetingRef.current : target;
      const fullParams: MeetingQueryParams = activeTarget
        ? { ...p, meeting_date: activeTarget.meeting_date, venue: activeTarget.venue }
        : { ...p, meeting_date: undefined, venue: undefined };
      try {
        const res = await fetchMeeting(fullParams);
        setMeeting(res.data);
        setLastEtag(res.etag);
        setLastCacheHeader(res.cacheHeader);
        setError(null);
        if (pendingJumpRaceRef.current !== null) {
          const jumpNo = pendingJumpRaceRef.current;
          pendingJumpRaceRef.current = null;
          setSelectedRaceNo(jumpNo);
          hasAutoSelectedRaceRef.current = true;
        } else if (!hasAutoSelectedRaceRef.current && res.data.races.length > 0) {
          hasAutoSelectedRaceRef.current = true;
          const firstUpcoming = res.data.races.find((r) => r.race_status !== 'FINISHED');
          setSelectedRaceNo(firstUpcoming ? firstUpcoming.race_no : res.data.races[0].race_no);
        }
      } catch (e) {
        setError(String(e));
      }
    },
    [],
  );

  const loadLedger = useCallback(async () => {
    try {
      const data = await fetchLedger();
      setLedger(data);
    } catch {
      // silent retry on open
    }
  }, []);

  useEffect(() => {
    loadHistoryMeetings();
  }, [loadHistoryMeetings]);

  useEffect(() => {
    loadMeeting(params, selectedMeeting);
  }, [params, selectedMeeting, loadMeeting]);

  useEffect(() => {
    if (section === 'ledger') {
      loadLedger();
    }
  }, [section, loadLedger]);

  // Persistent single-flight SSE stream listener (skips overwriting historical archive view)
  useEffect(() => {
    const es = new EventSource('/api/stream/odds');
    es.onopen = () => setSseConnected(true);
    es.addEventListener('status', () => setSseConnected(true));
    es.addEventListener('tick', () => {
      setSseConnected(true);
      if (!selectedMeetingRef.current) {
        loadMeeting(paramsRef.current, null);
      }
    });
    es.onerror = () => setSseConnected(false);
    return () => {
      es.close();
      setSseConnected(false);
    };
  }, [loadMeeting]);

  // 10-second live single-race HKJC odds polling (only when viewing latest live meeting)
  useEffect(() => {
    if (selectedMeeting || !meeting || meeting.data_mode !== 'HKJC_LIVE' || section !== 'race') return;
    const cur = meeting.races.find((r) => r.race_no === selectedRaceNo);
    if (!cur || cur.race_status === 'FINISHED' || cur.race_status === 'LOCKED_PRE_RACE') return;

    let cancelled = false;
    const fmtHktTime = (iso: string) => {
      const dt = new Date(iso);
      if (!Number.isFinite(dt.getTime())) return '';
      const hkt = new Date(dt.getTime() + 8 * 3600 * 1000);
      return `${String(hkt.getUTCHours()).padStart(2, '0')}:${String(hkt.getUTCMinutes()).padStart(2, '0')}:${String(hkt.getUTCSeconds()).padStart(2, '0')}`;
    };

    const tickOdds = async () => {
      if (cancelled || document.visibilityState !== 'visible' || selectedMeetingRef.current) return;
      try {
        const res = await fetchRaceLiveOdds(selectedRaceNo, paramsRef.current);
        if (cancelled) return;
        if (res.needs_full_refresh) {
          loadMeeting(paramsRef.current, null);
          return;
        }
        if (res.race && !res.frozen) {
          setMeeting((prev) => {
            if (!prev || prev.data_mode !== 'HKJC_LIVE') return prev;
            return {
              ...prev,
              races: prev.races.map((r) => (r.race_no === res.race_no ? (res.race as typeof r) : r)),
            };
          });
          setLiveOddsTime(fmtHktTime(res.odds_updated_at));
        }
      } catch {
        // silent retry on next 10s tick
      }
    };

    const timer = window.setInterval(tickOdds, 10_000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [
    selectedMeeting,
    meeting?.data_mode,
    meeting?.meeting_date,
    meeting?.races.find((r) => r.race_no === selectedRaceNo)?.race_status,
    section,
    selectedRaceNo,
    loadMeeting,
  ]);

  // Background full-card refresh every 60s (live mode only)
  useEffect(() => {
    if (selectedMeeting || !meeting || meeting.data_mode !== 'HKJC_LIVE') return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible' && !selectedMeetingRef.current) {
        loadMeeting(paramsRef.current, null);
      }
    }, 60_000);
    return () => window.clearInterval(timer);
  }, [selectedMeeting, meeting?.data_mode, loadMeeting]);

  const handleSelectMeeting = useCallback((meetingDate: string | null, venue: string | null) => {
    hasAutoSelectedRaceRef.current = false;
    setLiveOddsTime(null);
    if (!meetingDate) {
      setSelectedMeeting(null);
    } else {
      setSelectedMeeting({ meeting_date: meetingDate, venue: venue || 'ST' });
    }
  }, []);

  const handleOpenHistoryRace = useCallback(
    (meetingDate: string, venue: string, raceNo: number) => {
      pendingJumpRaceRef.current = raceNo;
      setSelectedRaceNo(raceNo);
      setSection('race');
      setRaceSubTab('overview');
      const liveItem = historyMeetings.find((m) => m.is_live);
      if (liveItem && liveItem.meeting_date === meetingDate && liveItem.venue === venue) {
        setSelectedMeeting(null);
      } else {
        setSelectedMeeting({ meeting_date: meetingDate, venue: venue || 'ST' });
      }
    },
    [historyMeetings],
  );

  const handleParamsChange = (patch: Partial<MeetingQueryParams>) => {
    setParams((prev) => ({ ...prev, ...patch }));
  };

  const handleSyncLive = async () => {
    setSyncing(true);
    try {
      const res = await postAdminSyncLive(adminToken);
      if (!res.ok) {
        showAdminError(res.status, res.detail);
        return;
      }
      await loadMeeting(params, selectedMeeting);
      showToast(t(lang, `即時賠率已同步 (v${res.version})`, `Live odds synced (v${res.version})`), 'ok');
    } finally {
      setSyncing(false);
    }
  };

  const handleSyncFull = async () => {
    const res = await postAdminSyncFull(adminToken);
    if (!res.ok) {
      showAdminError(res.status, res.detail);
      return;
    }
    await loadMeeting(params, null);
    setSelectedMeeting(null);
    await loadHistoryMeetings();
    showToast(t(lang, `全場賽事已重置 (v${res.version})`, `Full card reloaded (v${res.version})`), 'ok');
  };

  const handleSyncAdvanced = async () => {
    const res = await postAdminSyncAdvanced(adminToken);
    if (!res.ok) {
      showAdminError(res.status, res.detail);
      return;
    }
    await loadMeeting(params, selectedMeeting);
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
      showAdminError(res.status, res.detail);
      return;
    }
    await Promise.all([loadMeeting(params, selectedMeeting), loadHistoryMeetings(), loadLedger()]);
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
      showAdminError(res.status, res.detail);
      return;
    }
    await loadMeeting(params, selectedMeeting);
    showToast(
      t(lang, `已套用 ${res.rows_applied} 筆 CSV 覆蓋數據`, `Applied ${res.rows_applied} CSV overlay rows`),
      'ok',
    );
  };

  const handleLockT2m = async (raceNo: number) => {
    if (!adminToken.trim()) {
      showToast(
        t(lang, '請先在管理員面板填入 Admin Token 才能寫入 T-2m 帳本', 'Enter Admin Token first to write T-2m locks'),
        'warn',
      );
      setAdminOpen(true);
      return;
    }
    setLocking(true);
    try {
      const res = await postLockT2m(raceNo, params, adminToken);
      if (!res.ok) {
        showAdminError(res.status, res.detail);
        return;
      }
      await loadLedger();
      showToast(
        t(
          lang,
          `已鎖定 R${raceNo}（${res.tickets_locked} 注）並寫入帳本`,
          `Locked R${raceNo} (${res.tickets_locked} tickets) into ledger`,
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
      showAdminError(res.status, res.detail);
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
  const tel = meeting?.telemetry;
  const isActiveStraight =
    activeRace &&
    (activeRace.venue || meeting?.venue) === 'ST' &&
    activeRace.surface === 'Turf' &&
    Number(activeRace.distance) === 1000;
  const empSurf = activeRace
    ? isActiveStraight
      ? meeting?.empirical_bias?.Turf_Straight ?? meeting?.empirical_bias?.Turf
      : meeting?.empirical_bias?.[activeRace.surface]
    : null;
  const topHotJ = meeting?.intraday_form?.top_jockeys?.[0];
  const hasCustomParams =
    params.mode !== DEFAULT_PARAMS.mode ||
    params.kelly !== DEFAULT_PARAMS.kelly ||
    params.rebate !== DEFAULT_PARAMS.rebate ||
    params.min_ev !== DEFAULT_PARAMS.min_ev;

  const selectedMeetingKey = selectedMeeting
    ? `${selectedMeeting.meeting_date}|${selectedMeeting.venue}`
    : 'LIVE';

  const fmtMtp = (r: typeof activeRace) => {
    if (!r) return '';
    if (r.race_status === 'FINISHED') return t(lang, '已完場', 'Official');
    if (r.race_status === 'LOCKED_PRE_RACE') return t(lang, '臨場已鎖定', 'Locked');
    const m = r.minutes_to_post;
    if (m === null || m === undefined) return '';
    if (m > 0) return `T-${Math.round(m)}m`;
    return t(lang, '開跑/待派彩', 'Post / Running');
  };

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
        historyMeetings={historyMeetings}
        selectedMeetingKey={selectedMeetingKey}
        onSelectMeeting={handleSelectMeeting}
        section={section}
        onSelectSection={setSection}
        lang={lang}
        onSetLang={setLang}
        theme={theme}
        onSetTheme={setTheme}
        sseConnected={sseConnected}
        liveOddsTime={liveOddsTime}
        adminUnlocked={Boolean(adminToken.trim())}
        hasCustomParams={hasCustomParams}
        onOpenSettings={() => setAdminOpen(true)}
        onQuickSync={handleSyncLive}
        syncing={syncing}
      >
        {meeting && (
          <RaceTabs
            races={meeting.races}
            section={section}
            selectedRaceNo={selectedRaceNo}
            raceSubTab={raceSubTab}
            lang={lang}
            onSelectRace={(no) => {
              setSelectedRaceNo(no);
              setSection('race');
            }}
            onSelectSubTab={setRaceSubTab}
          />
        )}

        {meeting && section === 'race' && activeRace && (
          <div className="telemetry-ribbon">
            <div className="container">
              <div className="telemetry-ribbon-inner">
                <strong>
                  R{activeRace.race_no} {t(lang, activeRace.race_name_zh, activeRace.race_name)}
                </strong>
                <span>·</span>
                <span className="mono">
                  {activeRace.post_time_hkt} HKT
                  {fmtMtp(activeRace) ? ` (${fmtMtp(activeRace)})` : ''}
                </span>
                <span>·</span>
                <span>
                  {t(lang, activeRace.class_zh, activeRace.class)} ({activeRace.rating_band}) · {activeRace.distance}m{' '}
                  {t(lang, activeRace.surface_zh, activeRace.surface)} {activeRace.rail_config}
                </span>
                {tel && (
                  <>
                    <span>·</span>
                    <span>
                      {t(lang, tel.going_zh, tel.going)} ·{' '}
                      {tel.penetrometer !== null
                        ? t(lang, `硬度 ${tel.penetrometer}`, `Pen ${tel.penetrometer}`)
                        : t(lang, '硬度待公佈', 'Pen Pending')}{' '}
                      · {t(lang, tel.weather_zh, tel.weather)}
                    </span>
                  </>
                )}
                {empSurf && (empSurf.today_n > 0 || empSurf.hist_n > 0) && (
                  <>
                    <span>·</span>
                    <span className="text-emerald mono">
                      {t(
                        lang,
                        `${isActiveStraight ? '直路' : activeRace.surface === 'AWT' ? '泥地' : '草地'}實測欄偏 ${empSurf.theta_rail >= 0 ? '+' : ''}${empSurf.theta_rail.toFixed(2)}`,
                        `${isActiveStraight ? 'Straight' : activeRace.surface} bias ${empSurf.theta_rail >= 0 ? '+' : ''}${empSurf.theta_rail.toFixed(2)}`,
                      )}
                    </span>
                  </>
                )}
                {topHotJ && topHotJ.form_pts >= 0.2 && (
                  <>
                    <span>·</span>
                    <span className="text-amber mono">
                      {t(lang, `騎師手風 ${topHotJ.name} +${topHotJ.form_pts.toFixed(2)}`, `Hot J ${topHotJ.name} +${topHotJ.form_pts.toFixed(2)}`)}
                    </span>
                  </>
                )}
              </div>
            </div>
          </div>
        )}
      </HeaderBar>

      <main className="main-content">
        <div className="container">
          {error && (
            <div className="panel panel-body text-coral" style={{ marginTop: 12 }}>
              {error}
            </div>
          )}

          {!meeting && !error && (
            <div className="loading-panel" style={{ marginTop: 40 }}>
              <Loader2 size={22} className="spin text-sky" />
              <span>{t(lang, '正在初始化 TurfEdge 量化終端…', 'Initializing TurfEdge terminal…')}</span>
            </div>
          )}

          {meeting && section === 'race' && activeRace && (
            <>
              {raceSubTab === 'overview' && (
                <RaceOverview
                  key={`${meeting.meeting_date}-${meeting.venue}-${activeRace.race_no}`}
                  race={activeRace}
                  meetingDate={meeting.meeting_date}
                  venue={meeting.venue}
                  venueZh={meeting.venue_zh}
                  dataMode={meeting.data_mode}
                  telemetry={meeting.telemetry}
                  dailyCap={params.daily_cap}
                  totalDailyArmed={meeting.meeting_summary.total_armed_stake_hkd}
                  empiricalBias={meeting.empirical_bias ?? null}
                  intradayForm={meeting.intraday_form ?? null}
                  lang={lang}
                  onLockT2m={handleLockT2m}
                  locking={locking}
                  onOpenBetBuilder={() => setRaceSubTab('evmatrix')}
                  onToast={showToast}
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
          )}

          {section === 'backtest' && (
            <Suspense fallback={lazyFallback}>
              <BacktestCalibration
                lang={lang}
                meeting={meeting}
                onOpenHistoryRace={handleOpenHistoryRace}
              />
            </Suspense>
          )}

          {section === 'ledger' && (
            <Suspense fallback={lazyFallback}>
              <AuditLedger
                ledger={ledger}
                lang={lang}
                onSettle={handleSettle}
                onOpenHistoryRace={handleOpenHistoryRace}
              />
            </Suspense>
          )}
        </div>
      </main>

      {adminOpen && (
        <AdminDrawerModal
          lang={lang}
          params={params}
          onParamsChange={handleParamsChange}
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
