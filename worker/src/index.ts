import {
  clearOverlays,
  getAdvancedProfiles,
  getHistoricalBiasRows,
  getMeetingCardArchive,
  getMeetingSnapshots,
  getOfficialResultsForMeeting,
  getOverlays,
  getPerformanceForMeeting,
  getPreRaceLocksForMeeting,
  getRaceSnapshots,
  getResultsArchiveSummary,
  insertT2mLock,
  isD1Available,
  listLedger,
  recordOddsSnapshotsBatch,
  settleT2mLock,
  upsertOverlays,
} from "./d1Storage";
import { attachAdvancedProfiles, syncAdvancedBatch } from "./hkjcAdvanced";
import { buildFallbackMeeting, fetchLiveHkjcMeeting, fetchRaceOddsGql, refreshMeetingOddsOnly } from "./hkjcLive";
import {
  applyFrozenOddsToRace,
  computeEmpiricalBiasFromResults,
  computeIntradayFormSummary,
  computeMinutesToPost,
  evaluateRacePerformance,
  fetchOfficialResultForRace,
  runLifecycleTick,
} from "./hkjcResults";
import { buildBacktestSummary, evaluateMeeting } from "./quantEngine";
import {
  EmpiricalBiasSummary,
  Env,
  IntradayFormSummary,
  MeetingConfig,
  OfficialRaceResult,
  OverlayMap,
  PreRaceLock,
  RaceResultEvaluation,
  RawMeeting,
  RawRace,
  SnapshotPoint,
} from "./types";

interface ExecutionContext {
  waitUntil(promise: Promise<unknown>): void;
  passThroughOnException(): void;
}

const RAW_MEETING_CACHE_URL = "https://turfedge-internal.cache/raw-meeting-v4";
const LIFECYCLE_THROTTLE_URL = "https://turfedge-internal.cache/lifecycle-throttle-v4";
const BACKTEST_CACHE_KEY = "https://turfedge-internal.cache/backtest-v1";
const MEETING_CACHE_TTL_S = 60;
const DB_STATE_CACHE_TTL_S = 60;
const RACE_ODDS_TTL_S = 9;
const SNAP_THROTTLE_TTL_S = 55;
const LIFECYCLE_THROTTLE_S = 30;

async function sha256Hex(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

async function verifyAdminToken(request: Request, env: Env): Promise<boolean> {
  const expected = env.TURFEDGE_ADMIN_TOKEN || "";
  if (!expected) return false;
  const provided = request.headers.get("X-Admin-Token") || "";
  if (!provided) return false;

  const enc = new TextEncoder();
  const [aBuf, bBuf] = await Promise.all([
    crypto.subtle.digest("SHA-256", enc.encode(provided)),
    crypto.subtle.digest("SHA-256", enc.encode(expected)),
  ]);
  const a = new Uint8Array(aBuf);
  const b = new Uint8Array(bBuf);
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

function jsonResponse(data: unknown, status = 200, extraHeaders?: Record<string, string>): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      ...extraHeaders,
    },
  });
}

function parseConfig(url: URL): MeetingConfig {
  const rawMode = url.searchParams.get("mode") || "Mode B";
  const mode: MeetingConfig["mode"] =
    rawMode === "Mode A" || rawMode === "T-2m Lock" ? rawMode : "Mode B";
  const num = (k: string, def: number, lo: number, hi: number) => {
    const v = Number(url.searchParams.get(k));
    if (!Number.isFinite(v)) return def;
    return Math.max(lo, Math.min(hi, v));
  };
  return {
    mode,
    bankroll_hkd: num("bankroll", 10000, 1000, 1_000_000),
    daily_cap_hkd: num("daily_cap", 2500, 100, 500_000),
    kelly_fraction_mult: num("kelly", 0.25, 0.05, 1.0),
    rebate_active: url.searchParams.get("rebate") === "true",
    min_ev: num("min_ev", 1.06, 1.0, 1.35),
    exclude_purton_chadwick: url.searchParams.get("exclude_pc") === "true",
    intraday_bias: {
      Turf: {
        theta_rail: num("turf_rail", 0, -1, 1),
        theta_pace: num("turf_pace", 0, -1, 1),
      },
      AWT: {
        theta_rail: num("awt_rail", 0, -1, 1),
        theta_pace: num("awt_pace", 0, -1, 1),
      },
    },
  };
}

function parseConfigFromBody(body: Record<string, unknown>): MeetingConfig {
  const rawMode = String(body.mode ?? "T-2m Lock");
  const mode: MeetingConfig["mode"] =
    rawMode === "Mode A" || rawMode === "Mode B" ? rawMode : "T-2m Lock";
  const num = (k: string, def: number, lo: number, hi: number) => {
    const v = Number(body[k]);
    if (!Number.isFinite(v)) return def;
    return Math.max(lo, Math.min(hi, v));
  };
  return {
    mode,
    bankroll_hkd: num("bankroll", 10000, 1000, 1_000_000),
    daily_cap_hkd: num("daily_cap", 2500, 100, 500_000),
    kelly_fraction_mult: num("kelly", 0.25, 0.05, 1.0),
    rebate_active: Boolean(body.rebate),
    min_ev: num("min_ev", 1.06, 1.0, 1.35),
    exclude_purton_chadwick: Boolean(body.exclude_pc ?? body.exclude_purton_chadwick),
    intraday_bias: {
      Turf: {
        theta_rail: num("turf_rail", 0, -1, 1),
        theta_pace: num("turf_pace", 0, -1, 1),
      },
      AWT: {
        theta_rail: num("awt_rail", 0, -1, 1),
        theta_pace: num("awt_pace", 0, -1, 1),
      },
    },
  };
}

function extractSnapshotRows(meeting: RawMeeting) {
  const rows: Array<{
    race_no: number;
    horse_no: number;
    hk_odds: number | null;
    pla_odds: number | null;
    aus_odds: number | null;
  }> = [];
  for (const r of meeting.races) {
    for (const u of r.runners) {
      rows.push({
        race_no: r.race_no,
        horse_no: u.horse_no,
        hk_odds: u.tote_odds,
        pla_odds: u.place_odds,
        aus_odds: u.aus_odds,
      });
    }
  }
  return rows;
}

function formatHktNow(): string {
  const hkt = new Date(Date.now() + 8 * 3600 * 1000);
  return `${String(hkt.getUTCHours()).padStart(2, "0")}:${String(hkt.getUTCMinutes()).padStart(2, "0")}`;
}

async function getOrFetchRawMeeting(
  env: Env,
  ctx: ExecutionContext,
  forceRefresh = false,
): Promise<{ meeting: RawMeeting; cacheHit: boolean }> {
  const cache = caches.default;
  const cacheReq = new Request(RAW_MEETING_CACHE_URL);

  if (!forceRefresh) {
    const cached = await cache.match(cacheReq);
    if (cached) {
      const meeting = (await cached.json()) as RawMeeting;
      return { meeting, cacheHit: true };
    }
  }

  let meeting: RawMeeting;
  try {
    meeting = await fetchLiveHkjcMeeting(Boolean(env.BETFAIR_APP_KEY));
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    meeting = buildFallbackMeeting(msg);
  }

  // Write to Cloudflare edge cache
  const cacheResp = new Response(JSON.stringify(meeting), {
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": `public, max-age=${meeting.data_mode === "HKJC_LIVE" ? MEETING_CACHE_TTL_S : 15}`,
    },
  });
  ctx.waitUntil(cache.put(cacheReq, cacheResp));

  // Persist live odds snapshot in D1 asynchronously (guarded by availability probe)
  if (meeting.data_mode === "HKJC_LIVE") {
    ctx.waitUntil(
      isD1Available(env.DB).then((ok) => {
        if (!ok) return;
        return recordOddsSnapshotsBatch(
          env.DB,
          meeting.meeting_date,
          formatHktNow(),
          extractSnapshotRows(meeting),
        ).catch((e) => console.log(JSON.stringify({ event: "snapshot_persist_error", error: String(e) })));
      }),
    );
  }

  return { meeting, cacheHit: false };
}

interface CachedDbState {
  d1Available: boolean;
  overlays: OverlayMap;
  advMap: Awaited<ReturnType<typeof getAdvancedProfiles>>;
  archivedCards: Record<number, RawRace>;
  locksMap: Record<number, PreRaceLock>;
  resultsMap: Record<number, OfficialRaceResult>;
  perfMap: Record<number, RaceResultEvaluation>;
  empBias: EmpiricalBiasSummary;
  intradayForm: IntradayFormSummary;
  cachedAt: string;
}

function dbStateCacheUrl(meetingDate: string, venue: string): string {
  return `https://turfedge-internal.cache/db-state-v2/${meetingDate}/${venue}`;
}

function edgeResultsCacheUrl(meetingDate: string, venue: string): string {
  return `https://turfedge-internal.cache/edge-results-v1/${meetingDate}/${venue}`;
}

function edgeLocksCacheUrl(meetingDate: string, venue: string): string {
  return `https://turfedge-internal.cache/edge-locks-v1/${meetingDate}/${venue}`;
}

async function invalidateDbStateCache(meetingDate: string, venue: string): Promise<void> {
  try {
    await caches.default.delete(new Request(dbStateCacheUrl(meetingDate, venue)));
  } catch {
    // non-fatal
  }
}

async function getCachedMeetingDbState(
  env: Env,
  ctx: ExecutionContext,
  meeting: RawMeeting,
  forceRefresh = false,
): Promise<CachedDbState> {
  const cache = caches.default;
  const cReq = new Request(dbStateCacheUrl(meeting.meeting_date, meeting.venue));
  if (!forceRefresh) {
    const hit = await cache.match(cReq);
    if (hit) {
      return (await hit.json()) as CachedDbState;
    }
  }

  const nowMs = Date.now();
  const d1Available = await isD1Available(env.DB);
  let overlays: OverlayMap = {};
  let advMap: Awaited<ReturnType<typeof getAdvancedProfiles>> = {};
  let archivedCards: Record<number, RawRace> = {};
  let locksMap: Record<number, PreRaceLock> = {};
  let resultsMap: Record<number, OfficialRaceResult> = {};
  let perfMap: Record<number, RaceResultEvaluation> = {};
  let histBiasRows: Awaited<ReturnType<typeof getHistoricalBiasRows>> = [];

  if (d1Available) {
    [overlays, advMap, archivedCards, locksMap, resultsMap, perfMap, histBiasRows] = await Promise.all([
      getOverlays(env.DB),
      getAdvancedProfiles(env.DB),
      getMeetingCardArchive(env.DB, meeting.meeting_date, meeting.venue),
      getPreRaceLocksForMeeting(env.DB, meeting.meeting_date, meeting.venue),
      getOfficialResultsForMeeting(env.DB, meeting.meeting_date, meeting.venue),
      getPerformanceForMeeting(env.DB, meeting.meeting_date, meeting.venue),
      getHistoricalBiasRows(env.DB, meeting.meeting_date, meeting.venue),
    ]);
  } else {
    // Edge Fallback when D1 free-tier quota is exhausted: fetch & cache live official results + T-3m locks in edge cache
    const erReq = new Request(edgeResultsCacheUrl(meeting.meeting_date, meeting.venue));
    const elReq = new Request(edgeLocksCacheUrl(meeting.meeting_date, meeting.venue));
    const [erHit, elHit] = await Promise.all([cache.match(erReq), cache.match(elReq)]);
    if (erHit) {
      try {
        resultsMap = (await erHit.json()) as Record<number, OfficialRaceResult>;
      } catch {
        resultsMap = {};
      }
    }
    if (elHit) {
      try {
        locksMap = (await elHit.json()) as Record<number, PreRaceLock>;
      } catch {
        locksMap = {};
      }
    }

    if (meeting.data_mode === "HKJC_LIVE") {
      // Capture up to 5 newly finished official results per cache miss
      const missingFinished = meeting.races.filter((r) => {
        if (resultsMap[r.race_no]) return false;
        const mtp = computeMinutesToPost(meeting.meeting_date, r.post_time_hkt, nowMs);
        return mtp !== null && mtp <= -6;
      });
      if (missingFinished.length > 0) {
        const fetched = await Promise.allSettled(
          missingFinished.slice(0, 5).map((r) => fetchOfficialResultForRace(meeting.meeting_date, meeting.venue, r)),
        );
        let updated = false;
        for (const f of fetched) {
          if (f.status === "fulfilled" && f.value) {
            resultsMap[f.value.race_no] = f.value;
            updated = true;
          }
        }
        if (updated) {
          ctx.waitUntil(
            cache.put(
              erReq,
              new Response(JSON.stringify(resultsMap), {
                headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=1800" },
              }),
            ),
          );
        }
      }

      // Check T-5m~T-3m pre-race lock window into edge cache
      let lockUpdated = false;
      for (const r of meeting.races) {
        if (locksMap[r.race_no] || resultsMap[r.race_no]) continue;
        const mtp = computeMinutesToPost(meeting.meeting_date, r.post_time_hkt, nowMs);
        if (mtp !== null && mtp <= 5.2 && mtp >= 0.5) {
          try {
            const freshOd = await fetchRaceOddsGql(meeting.meeting_date, meeting.venue, r.race_no);
            const rClone: RawRace = { ...r, runners: r.runners.map((u) => ({ ...u })) };
            if (Object.keys(freshOd.win).length > 0) {
              for (const u of rClone.runners) {
                if (freshOd.win[u.horse_no] !== undefined) u.tote_odds = freshOd.win[u.horse_no];
                if (freshOd.pla[u.horse_no] !== undefined) u.place_odds = freshOd.pla[u.horse_no];
              }
              if (Object.keys(freshOd.qin).length > 0) rClone.real_qin_odds = freshOd.qin;
              if (Object.keys(freshOd.qpl).length > 0) rClone.real_qpl_odds = freshOd.qpl;
              if (Object.keys(freshOd.fct).length > 0) rClone.real_fct_odds = freshOd.fct;
            }
            const evalRes = evaluateMeeting(
              { ...meeting, races: [rClone] },
              {
                mode: "T-2m Lock",
                bankroll_hkd: 10000,
                daily_cap_hkd: 2500,
                kelly_fraction_mult: 0.25,
                rebate_active: false,
                min_ev: 1.06,
                intraday_bias: { Turf: { theta_rail: 0, theta_pace: 0 }, AWT: { theta_rail: 0, theta_pace: 0 } },
              },
              {},
            ).races[0];
            if (evalRes && evalRes.runners.length) {
              const sorted = [...evalRes.runners].sort((a, b) => b.p_final - a.p_final);
              const bNo = evalRes.strategy.value_anchor?.horse_no ?? sorted[0].horse_no;
              const bObj = evalRes.runners.find((u) => u.horse_no === bNo) ?? sorted[0];
              const legs = sorted.filter((u) => u.horse_no !== bNo).slice(0, 4);
              locksMap[r.race_no] = {
                meeting_date: meeting.meeting_date,
                venue: meeting.venue,
                race_no: r.race_no,
                post_time_hkt: r.post_time_hkt,
                locked_at: new Date(nowMs).toISOString(),
                minutes_before_post: mtp,
                lock_source: "EDGE_T3M",
                banker_no: bNo,
                banker_name_zh: bObj.horse_name_zh,
                banker_odds: bObj.tote_odds,
                banker_p_final: bObj.p_final,
                legs: legs.map((u) => ({
                  horse_no: u.horse_no,
                  horse_name: u.horse_name,
                  horse_name_zh: u.horse_name_zh,
                  odds: u.tote_odds,
                  p_final: u.p_final,
                  draw: u.draw,
                })),
                final_odds: {
                  win: Object.fromEntries(rClone.runners.map((u) => [String(u.horse_no), u.tote_odds])),
                  pla: Object.fromEntries(
                    rClone.runners.filter((u) => u.place_odds !== null).map((u) => [String(u.horse_no), u.place_odds as number]),
                  ),
                  qin: rClone.real_qin_odds,
                  qpl: rClone.real_qpl_odds,
                  fct: rClone.real_fct_odds,
                },
                runners_eval: sorted.map((u) => ({
                  horse_no: u.horse_no,
                  p_model: u.p_model,
                  p_public: u.p_public,
                  p_final: u.p_final,
                  tote_odds: u.tote_odds,
                })),
                strategy: evalRes.strategy,
                alpha_used: evalRes.weights.alpha,
              };
              lockUpdated = true;
            }
          } catch {
            // non-fatal
          }
        }
      }
      if (lockUpdated) {
        ctx.waitUntil(
          cache.put(
            elReq,
            new Response(JSON.stringify(locksMap), {
              headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=43200" },
            }),
          ),
        );
      }
    }

    // Evaluate performance for edge-cached official results
    for (const [rNoStr, offRes] of Object.entries(resultsMap)) {
      const rNo = Number(rNoStr);
      const rawRace = meeting.races.find((x) => x.race_no === rNo);
      if (rawRace && offRes.top4.length > 0) {
        try {
          const lk = locksMap[rNo] ?? null;
          let evalSrc: Parameters<typeof evaluateRacePerformance>[0];
          if (lk) {
            evalSrc = {
              has_pre_race_lock: true,
              banker_no: lk.banker_no,
              legs: lk.legs.map((l) => l.horse_no),
              runners_eval: lk.runners_eval,
            };
          } else {
            const tmpEval = evaluateMeeting(
              { ...meeting, races: [rawRace] },
              {
                mode: "Mode B",
                bankroll_hkd: 10000,
                daily_cap_hkd: 2500,
                kelly_fraction_mult: 0.25,
                rebate_active: false,
                min_ev: 1.06,
                intraday_bias: { Turf: { theta_rail: 0, theta_pace: 0 }, AWT: { theta_rail: 0, theta_pace: 0 } },
              },
              {},
            );
            const evR = tmpEval.races[0];
            const sorted = [...evR.runners].sort((a, b) => b.p_final - a.p_final);
            const bNo = evR.strategy.value_anchor?.horse_no ?? sorted[0]?.horse_no ?? null;
            evalSrc = {
              has_pre_race_lock: false,
              banker_no: bNo,
              legs: sorted.filter((x) => x.horse_no !== bNo).slice(0, 4).map((x) => x.horse_no),
              runners_eval: evR.runners.map((u) => ({
                horse_no: u.horse_no,
                p_model: u.p_model,
                p_public: u.p_public,
                p_final: u.p_final,
              })),
            };
          }
          perfMap[rNo] = evaluateRacePerformance(evalSrc, offRes);
        } catch {
          // non-fatal
        }
      }
    }
  }

  const finishedList = Object.values(resultsMap).sort((a, b) => a.race_no - b.race_no);
  const empBias = computeEmpiricalBiasFromResults(
    finishedList,
    histBiasRows,
    meeting.meeting_date,
    meeting.venue,
  );
  const intradayForm = computeIntradayFormSummary(finishedList);

  const state: CachedDbState = {
    d1Available,
    overlays,
    advMap,
    archivedCards,
    locksMap,
    resultsMap,
    perfMap,
    empBias,
    intradayForm,
    cachedAt: new Date(nowMs).toISOString(),
  };

  const hasPendingResults = meeting.races.some((r) => {
    const mtp = computeMinutesToPost(meeting.meeting_date, r.post_time_hkt, nowMs);
    return mtp !== null && mtp <= -5 && !resultsMap[r.race_no];
  });
  const ttl = hasPendingResults ? 20 : DB_STATE_CACHE_TTL_S;
  ctx.waitUntil(
    cache.put(
      cReq,
      new Response(JSON.stringify(state), {
        headers: { "Content-Type": "application/json", "Cache-Control": `public, max-age=${ttl}` },
      }),
    ),
  );
  return state;
}

async function getCachedMeetingSnapshots(
  env: Env,
  ctx: ExecutionContext,
  meetingDate: string,
  d1Available: boolean,
): Promise<Record<string, SnapshotPoint[]>> {
  if (!d1Available) return {};
  const cache = caches.default;
  const cReq = new Request(`https://turfedge-internal.cache/snaps-v2/${meetingDate}`);
  const hit = await cache.match(cReq);
  if (hit) return (await hit.json()) as Record<string, SnapshotPoint[]>;
  const data = await getMeetingSnapshots(env.DB, meetingDate);
  ctx.waitUntil(
    cache.put(
      cReq,
      new Response(JSON.stringify(data), {
        headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=60" },
      }),
    ),
  );
  return data;
}

async function getCachedRaceSnapshots(
  env: Env,
  ctx: ExecutionContext,
  meetingDate: string,
  raceNo: number,
  d1Available: boolean,
): Promise<Record<number, SnapshotPoint[]>> {
  if (!d1Available) return {};
  const cache = caches.default;
  const cReq = new Request(`https://turfedge-internal.cache/rsnaps-v2/${meetingDate}/${raceNo}`);
  const hit = await cache.match(cReq);
  if (hit) return (await hit.json()) as Record<number, SnapshotPoint[]>;
  const data = await getRaceSnapshots(env.DB, meetingDate, raceNo);
  ctx.waitUntil(
    cache.put(
      cReq,
      new Response(JSON.stringify(data), {
        headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=55" },
      }),
    ),
  );
  return data;
}

function buildEdgeArchiveSummary(dbState: CachedDbState) {
  const rows = Object.entries(dbState.perfMap)
    .map(([k, p]) => ({ ...p, race_no: Number.isFinite(Number(p.race_no)) ? Number(p.race_no) : Number(k) }))
    .sort((a, b) => b.race_no - a.race_no);
  const resMap = dbState.resultsMap;
  const lockMap = dbState.locksMap;
  let bWins = 0;
  let bPlaces = 0;
  let qinHits = 0;
  let qinRet = 0;
  let qplHits = 0;
  let qplRet = 0;
  let triHits = 0;
  let triRet = 0;
  let llSum = 0;
  let pubLlSum = 0;
  let brSum = 0;
  let pubBrSum = 0;

  const races = rows.map((p) => {
    const r = resMap[p.race_no];
    const lk = lockMap[p.race_no];
    if (p.banker_won) bWins++;
    if (p.banker_placed) bPlaces++;
    if (p.qin_1b4l_hit) qinHits++;
    qinRet += p.qin_1b4l_return;
    qplHits += p.qpl_1b4l_hits;
    qplRet += p.qpl_1b4l_return;
    if (p.tri_1b4l_hit) triHits++;
    triRet += p.tri_1b4l_return;
    llSum += p.final_logloss ?? 0;
    pubLlSum += p.pub_logloss ?? 0;
    brSum += p.final_brier ?? 0;
    pubBrSum += p.pub_brier ?? 0;
    const divs = r?.dividends ?? {};
    return {
      meeting_date: r?.meeting_date ?? "",
      venue: r?.venue ?? "",
      race_no: p.race_no,
      race_name_zh: r?.race_name_zh ?? `第 ${p.race_no} 場`,
      surface: r?.surface ?? "Turf",
      rail_config: r?.rail_config ?? "",
      distance: r?.distance ?? 0,
      sectional_synced: Boolean(r?.sectional_synced),
      has_pre_race_lock: p.has_pre_race_lock,
      locked_at: lk?.locked_at ?? null,
      minutes_before_post: lk?.minutes_before_post ?? null,
      banker_no: p.banker_no,
      banker_name_zh: lk?.banker_name_zh ?? "",
      banker_odds: lk?.banker_odds ?? null,
      legs: p.legs,
      top4: p.top4,
      winner_no: p.winner_no,
      winner_draw: r?.winner_draw ?? null,
      banker_won: p.banker_won,
      banker_placed: p.banker_placed,
      qin_1b4l_hit: p.qin_1b4l_hit,
      qin_1b4l_return: p.qin_1b4l_return,
      qpl_1b4l_hits: p.qpl_1b4l_hits,
      qpl_1b4l_return: p.qpl_1b4l_return,
      tri_1b4l_hit: p.tri_1b4l_hit,
      tri_1b4l_return: p.tri_1b4l_return,
      win_div: divs.WIN?.[0]?.dividend ?? null,
      qin_div: divs.QIN?.[0]?.dividend ?? null,
      tri_div: divs.TRI?.[0]?.dividend ?? null,
      qtt_div: divs.QTT?.[0]?.dividend ?? null,
      final_logloss: p.final_logloss,
      pub_logloss: p.pub_logloss,
    };
  });

  const n = Math.max(races.length, 1);
  const qinStake = races.length * 40;
  const qplStake = races.length * 40;
  const triStake = races.length * 60;
  const r1 = (v: number) => Math.round(v * 10) / 10;
  const r4 = (v: number) => Math.round(v * 10000) / 10000;
  return {
    total_archived_races: races.length,
    total_meetings: races.length > 0 ? 1 : 0,
    pre_race_locked_races: races.filter((x) => x.has_pre_race_lock).length,
    kpis: {
      banker_win_pct: races.length ? r1((bWins / n) * 100) : 0,
      banker_place_pct: races.length ? r1((bPlaces / n) * 100) : 0,
      qin_hits: qinHits,
      qin_stake_hkd: qinStake,
      qin_return_hkd: Math.round(qinRet),
      qin_roi_pct: qinStake ? r1(((qinRet - qinStake) / qinStake) * 100) : 0,
      qpl_hits: qplHits,
      qpl_stake_hkd: qplStake,
      qpl_return_hkd: Math.round(qplRet),
      qpl_roi_pct: qplStake ? r1(((qplRet - qplStake) / qplStake) * 100) : 0,
      tri_hits: triHits,
      tri_stake_hkd: triStake,
      tri_return_hkd: Math.round(triRet),
      tri_roi_pct: triStake ? r1(((triRet - triStake) / triStake) * 100) : 0,
      final_logloss: races.length ? r4(llSum / n) : 0,
      pub_logloss: races.length ? r4(pubLlSum / n) : 0,
      final_brier: races.length ? r4(brSum / n) : 0,
      pub_brier: races.length ? r4(pubBrSum / n) : 0,
    },
    races,
    source: dbState.d1Available ? "d1" : "edge_fallback",
  };
}

function attachSnapshotHistory(meeting: RawMeeting, snapsByKey: Record<string, RawMeeting["races"][number]["runners"][number]["snapshots"]>) {
  for (const race of meeting.races) {
    for (const r of race.runners) {
      const hist = snapsByKey[`${race.race_no}:${r.horse_no}`];
      if (hist && hist.length > 0) {
        r.snapshots = hist;
        r.open_odds = hist[0].hk_odds;
        r.t30_odds = hist[0].hk_odds;
      }
    }
  }
}

function parseCsvLine(line: string): string[] {
  return line.split(",").map((s) => s.trim().replace(/^"|"$/g, ""));
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const startedAt = Date.now();
    const url = new URL(request.url);
    const path = url.pathname;
    const method = request.method.toUpperCase();

    try {
      if (!path.startsWith("/api/")) {
        return env.ASSETS.fetch(request);
      }

      // Public read endpoints
      if (method === "GET" && path === "/api/health") {
        const { meeting, cacheHit } = await getOrFetchRawMeeting(env, ctx, false);
        const body = {
          status: "ok",
          runtime: "cloudflare-workers",
          version: "4.0.0",
          data_mode: meeting.data_mode,
          meeting_date: meeting.meeting_date,
          venue: meeting.venue,
          races: meeting.races.length,
          last_synced_at: meeting.last_synced_at,
          betfair_adapter: env.BETFAIR_APP_KEY ? "Live API" : "Not Configured",
          cache_hit: cacheHit,
        };
        console.log(JSON.stringify({ event: "health", status: 200, data_mode: meeting.data_mode, ms: Date.now() - startedAt }));
        return jsonResponse(body);
      }

      if (method === "GET" && path === "/api/meeting") {
        const config = parseConfig(url);
        const { meeting, cacheHit } = await getOrFetchRawMeeting(env, ctx, false);
        const dbState = await getCachedMeetingDbState(env, ctx, meeting, false);
        const { overlays, advMap, archivedCards, locksMap, resultsMap, perfMap, empBias, intradayForm, d1Available } = dbState;

        // Restore any missing or empty race cards from permanent D1 archive
        const byNo = new Map(meeting.races.map((r) => [r.race_no, r]));
        for (const [rNoStr, arch] of Object.entries(archivedCards)) {
          const rNo = Number(rNoStr);
          const cur = byNo.get(rNo);
          if (!cur || !cur.runners.length) {
            byNo.set(rNo, { ...arch, restored_from_archive: true });
          }
        }
        meeting.races = Array.from(byNo.values()).sort((a, b) => a.race_no - b.race_no);

        // Compute race lifecycle status, apply immutable frozen odds for locked/finished races
        const nowMs = Date.now();
        let needsLifecycleTick = false;
        let finishedCount = 0;
        let lockedCount = 0;
        for (const race of meeting.races) {
          const mtp = computeMinutesToPost(meeting.meeting_date, race.post_time_hkt, nowMs);
          race.minutes_to_post = mtp;
          const lock = locksMap[race.race_no] ?? null;
          const res = resultsMap[race.race_no] ?? null;
          const perf = perfMap[race.race_no] ?? null;
          race.pre_race_lock = lock;
          race.official_result = res;
          race.result_evaluation = perf;

          if (lock) {
            applyFrozenOddsToRace(race, lock);
            lockedCount++;
          }
          if (res) {
            race.race_status = "FINISHED";
            finishedCount++;
          } else if (lock) {
            race.race_status = "LOCKED_PRE_RACE";
          } else if (mtp !== null && mtp <= 5.5 && mtp >= -4) {
            race.race_status = "LOCKING_SOON";
            needsLifecycleTick = true;
          } else {
            race.race_status = "UPCOMING";
          }
          if (!res && mtp !== null && mtp <= -5) {
            needsLifecycleTick = true;
          }
        }

        meeting.empirical_bias = empBias;
        meeting.intraday_form = intradayForm;
        meeting.source_status.hkjc_official_results = {
          status: finishedCount > 0 ? "Live" : lockedCount > 0 ? "Partial" : "Pending",
          detail_zh: d1Available
            ? `完場賽果 ${finishedCount}/${meeting.races.length} 場 · 臨場作實 ${lockedCount} 場 · 歷史歸檔 ${empBias.total_hist_archived} 場`
            : `邊緣容錯模式（D1 額度重設前）：完場賽果 ${finishedCount}/${meeting.races.length} 場 · 臨場作實 ${lockedCount} 場`,
          detail_en: d1Available
            ? `Official results ${finishedCount}/${meeting.races.length} · Pre-race locked ${lockedCount} · Archived ${empBias.total_hist_archived}`
            : `Edge fallback (D1 quota): results ${finishedCount}/${meeting.races.length} · locked ${lockedCount}`,
        };

        // Background throttled lifecycle tick when D1 is available and a race is in T-5m window or past post
        if (d1Available && needsLifecycleTick && meeting.data_mode === "HKJC_LIVE") {
          const cache = caches.default;
          const tReq = new Request(LIFECYCLE_THROTTLE_URL);
          const hit = await cache.match(tReq);
          if (!hit) {
            ctx.waitUntil(
              cache.put(
                tReq,
                new Response("1", { headers: { "Cache-Control": `public, max-age=${LIFECYCLE_THROTTLE_S}` } }),
              ),
            );
            ctx.waitUntil(
              runLifecycleTick(env.DB, meeting, nowMs)
                .then(() => invalidateDbStateCache(meeting.meeting_date, meeting.venue))
                .catch((e) => console.log(JSON.stringify({ event: "bg_lifecycle_error", error: String(e) }))),
            );
          }
        }

        // Hydrate real HKJC running positions, 400m/200m sectionals, and barrier trials
        attachAdvancedProfiles(meeting, advMap);

        // Hydrate edge-cached snapshot history (0 D1 reads on hit, skipped if D1 quota-limited)
        const snapMap = await getCachedMeetingSnapshots(env, ctx, meeting.meeting_date, d1Available);
        attachSnapshotHistory(meeting, snapMap);

        const finishedList = Object.values(resultsMap).sort((a, b) => a.race_no - b.race_no);
        const evaluated = evaluateMeeting(meeting, config, overlays, empBias, finishedList);
        const payload = {
          ...evaluated,
          meta: {
            runtime: "cloudflare-workers",
            last_synced_at: meeting.last_synced_at,
            custom_overlays_count: Object.keys(overlays).length,
            betfair_mode: env.BETFAIR_APP_KEY ? "live" : "none",
            d1_mode: d1Available ? "live" : "edge_fallback",
          },
        };
        const rawJson = JSON.stringify(payload);
        const hash = await sha256Hex(rawJson);
        const etag = `"${hash.slice(0, 20)}"`;
        const headers: Record<string, string> = {
          ETag: etag,
          "Cache-Control": "public, max-age=5, must-revalidate",
          "X-Cache": cacheHit ? "HIT" : "MISS",
        };
        if ((request.headers.get("If-None-Match") || "").trim() === etag) {
          console.log(JSON.stringify({ event: "meeting", status: 304, data_mode: meeting.data_mode, ms: Date.now() - startedAt }));
          return new Response(null, { status: 304, headers });
        }
        console.log(JSON.stringify({ event: "meeting", status: 200, data_mode: meeting.data_mode, cache: headers["X-Cache"], d1: d1Available, ms: Date.now() - startedAt }));
        return new Response(rawJson, {
          status: 200,
          headers: {
            "Content-Type": "application/json; charset=utf-8",
            ...headers,
          },
        });
      }

      // Ultra-light 10s live single-race odds endpoint (0 D1 reads on 60s dbState hit, 1 HKJC GraphQL call per 9s)
      const liveOddsMatch = path.match(/^\/api\/race\/(\d+)\/odds$/);
      if (method === "GET" && liveOddsMatch) {
        const raceNo = parseInt(liveOddsMatch[1], 10);
        const config = parseConfig(url);
        const { meeting } = await getOrFetchRawMeeting(env, ctx, false);
        const targetRaw = meeting.races.find((r) => r.race_no === raceNo);
        if (!targetRaw) return jsonResponse({ detail: `Race ${raceNo} not found` }, 404);

        const dbState = await getCachedMeetingDbState(env, ctx, meeting, false);
        const { overlays, advMap, locksMap, resultsMap, empBias, d1Available } = dbState;

        const lock = locksMap[raceNo] ?? null;
        const res = resultsMap[raceNo] ?? null;
        const nowMs = Date.now();
        const mtp = computeMinutesToPost(meeting.meeting_date, targetRaw.post_time_hkt, nowMs);

        // Do not hit HKJC for finished or pre-race locked races
        if (res || lock) {
          return jsonResponse(
            {
              ok: true,
              race_no: raceNo,
              frozen: true,
              needs_full_refresh: true,
              race_status: res ? "FINISHED" : "LOCKED_PRE_RACE",
              minutes_to_post: mtp,
              odds_updated_at: new Date(nowMs).toISOString(),
            },
            200,
            { "Cache-Control": "public, max-age=5" },
          );
        }

        if (meeting.data_mode !== "HKJC_LIVE") {
          return jsonResponse(
            {
              ok: true,
              race_no: raceNo,
              frozen: true,
              needs_full_refresh: false,
              race_status: "UPCOMING",
              minutes_to_post: mtp,
              odds_updated_at: new Date(nowMs).toISOString(),
            },
            200,
            { "Cache-Control": "public, max-age=15" },
          );
        }

        const cache = caches.default;
        const odCacheReq = new Request(
          `https://turfedge-internal.cache/race-odds-v1/${meeting.meeting_date}/${meeting.venue}/${raceNo}`,
        );
        let oddsData: {
          win: Record<number, number>;
          pla: Record<number, number>;
          qin: Record<string, number>;
          qpl: Record<string, number>;
          fct: Record<string, number>;
          lastUpdate: string | null;
          fetchedAt: string;
        } | null = null;
        let cacheHit = false;

        const cachedOdds = await cache.match(odCacheReq);
        if (cachedOdds) {
          oddsData = await cachedOdds.json();
          cacheHit = true;
        } else {
          const fresh = await fetchRaceOddsGql(meeting.meeting_date, meeting.venue, raceNo);
          oddsData = { ...fresh, fetchedAt: new Date(nowMs).toISOString() };
          ctx.waitUntil(
            cache.put(
              odCacheReq,
              new Response(JSON.stringify(oddsData), {
                headers: {
                  "Content-Type": "application/json",
                  "Cache-Control": `public, max-age=${RACE_ODDS_TTL_S}`,
                },
              }),
            ),
          );
        }

        const clonedRace = {
          ...targetRaw,
          minutes_to_post: mtp,
          race_status: (mtp !== null && mtp <= 5.5 && mtp >= -4 ? "LOCKING_SOON" : "UPCOMING") as
            | "LOCKING_SOON"
            | "UPCOMING",
          runners: targetRaw.runners.map((r) => ({ ...r })),
        };
        if (oddsData && Object.keys(oddsData.win).length > 0) {
          for (const r of clonedRace.runners) {
            if (oddsData.win[r.horse_no] !== undefined) r.tote_odds = oddsData.win[r.horse_no];
            if (oddsData.pla[r.horse_no] !== undefined) r.place_odds = oddsData.pla[r.horse_no];
          }
          if (Object.keys(oddsData.qin).length > 0) clonedRace.real_qin_odds = oddsData.qin;
          if (Object.keys(oddsData.qpl).length > 0) clonedRace.real_qpl_odds = oddsData.qpl;
          if (Object.keys(oddsData.fct).length > 0) clonedRace.real_fct_odds = oddsData.fct;
          if (oddsData.lastUpdate) clonedRace.odds_last_update = oddsData.lastUpdate;
        }

        // Throttle D1 snapshot writes to ~1x/minute per race (only when D1 is available)
        if (d1Available && !cacheHit && oddsData && Object.keys(oddsData.win).length > 0) {
          const snapThrottleReq = new Request(
            `https://turfedge-internal.cache/snap-throttle-v1/${meeting.meeting_date}/${raceNo}`,
          );
          const snapHit = await cache.match(snapThrottleReq);
          if (!snapHit) {
            ctx.waitUntil(
              cache.put(
                snapThrottleReq,
                new Response("1", { headers: { "Cache-Control": `public, max-age=${SNAP_THROTTLE_TTL_S}` } }),
              ),
            );
            ctx.waitUntil(
              recordOddsSnapshotsBatch(
                env.DB,
                meeting.meeting_date,
                formatHktNow(),
                clonedRace.runners.map((u) => ({
                  race_no: raceNo,
                  horse_no: u.horse_no,
                  hk_odds: u.tote_odds,
                  pla_odds: u.place_odds,
                  aus_odds: u.aus_odds,
                })),
              ).catch((e) => console.log(JSON.stringify({ event: "race_snap_error", error: String(e) }))),
            );
          }
        }

        // Trigger lifecycle check in T-5m~T-3m or post-race window (throttled 30s)
        if (d1Available && mtp !== null && mtp <= 5.5) {
          const tReq = new Request(LIFECYCLE_THROTTLE_URL);
          const tHit = await cache.match(tReq);
          if (!tHit) {
            ctx.waitUntil(
              cache.put(
                tReq,
                new Response("1", { headers: { "Cache-Control": `public, max-age=${LIFECYCLE_THROTTLE_S}` } }),
              ),
            );
            ctx.waitUntil(
              runLifecycleTick(env.DB, meeting, nowMs)
                .then(() => invalidateDbStateCache(meeting.meeting_date, meeting.venue))
                .catch((e) => console.log(JSON.stringify({ event: "race_bg_lifecycle_error", error: String(e) }))),
            );
          }
        }

        const singleMeeting: RawMeeting = { ...meeting, races: [clonedRace] };
        attachAdvancedProfiles(singleMeeting, advMap);
        const snapHist = await getCachedRaceSnapshots(env, ctx, meeting.meeting_date, raceNo, d1Available);
        for (const r of singleMeeting.races[0].runners) {
          const hist = snapHist[r.horse_no];
          if (hist && hist.length > 0) {
            r.snapshots = hist;
            r.open_odds = hist[0].hk_odds;
            r.t30_odds = hist[0].hk_odds;
          }
        }

        const finishedList = Object.values(resultsMap).sort((a, b) => a.race_no - b.race_no);
        const evaluatedSingle = evaluateMeeting(singleMeeting, config, overlays, empBias, finishedList);
        const evalRace = evaluatedSingle.races[0];
        return jsonResponse(
          {
            ok: true,
            race_no: raceNo,
            frozen: false,
            needs_full_refresh: false,
            cache_hit: cacheHit,
            race_status: clonedRace.race_status,
            minutes_to_post: mtp,
            odds_updated_at: oddsData?.fetchedAt ?? new Date(nowMs).toISOString(),
            hkjc_last_update: oddsData?.lastUpdate ?? null,
            race: evalRace,
          },
          200,
          { "Cache-Control": `public, max-age=5, must-revalidate` },
        );
      }

      if (method === "GET" && path === "/api/results-archive") {
        const { meeting } = await getOrFetchRawMeeting(env, ctx, false);
        const dbState = await getCachedMeetingDbState(env, ctx, meeting, false);
        if (dbState.d1Available) {
          const archive = await getResultsArchiveSummary(env.DB, 120);
          if (archive.total_archived_races > 0) {
            return jsonResponse(archive, 200, { "Cache-Control": "public, max-age=30" });
          }
        }
        return jsonResponse(buildEdgeArchiveSummary(dbState), 200, { "Cache-Control": "public, max-age=15" });
      }

      const snapMatch = path.match(/^\/api\/snapshots\/(\d+)$/);
      if (method === "GET" && snapMatch) {
        const raceNo = parseInt(snapMatch[1], 10);
        const { meeting } = await getOrFetchRawMeeting(env, ctx, false);
        const race = meeting.races.find((r) => r.race_no === raceNo);
        if (!race) return jsonResponse({ detail: `Race ${raceNo} not found` }, 404);
        const dbState = await getCachedMeetingDbState(env, ctx, meeting, false);
        const hist = await getCachedRaceSnapshots(env, ctx, meeting.meeting_date, raceNo, dbState.d1Available);
        return jsonResponse({
          race_no: raceNo,
          venue: race.venue,
          last_synced_at: meeting.last_synced_at,
          runners: race.runners.map((r) => ({
            horse_no: r.horse_no,
            horse_name: r.horse_name,
            horse_name_zh: r.horse_name_zh,
            snapshots: hist[r.horse_no] ?? r.snapshots,
          })),
        });
      }

      if (method === "GET" && path === "/api/backtest") {
        const cache = caches.default;
        const cReq = new Request(BACKTEST_CACHE_KEY);
        const cached = await cache.match(cReq);
        if (cached) return cached;
        const summary = buildBacktestSummary();
        const resp = jsonResponse(summary, 200, { "Cache-Control": "public, max-age=3600" });
        ctx.waitUntil(cache.put(cReq, resp.clone()));
        return resp;
      }

      if (method === "GET" && path === "/api/audit-ledger") {
        const ledger = await listLedger(env.DB);
        return jsonResponse(ledger);
      }

      if (method === "GET" && path === "/api/stream/odds") {
        const enc = new TextEncoder();
        const stream = new ReadableStream<Uint8Array>({
          async start(controller) {
            controller.enqueue(
              enc.encode(
                `event: status\ndata: ${JSON.stringify({ type: "connected", runtime: "cloudflare-workers" })}\n\n`,
              ),
            );
            for (let i = 0; i < 2; i++) {
              await new Promise((r) => setTimeout(r, 10000));
              try {
                controller.enqueue(
                  enc.encode(`event: status\ndata: ${JSON.stringify({ heartbeat: i + 1, ts: new Date().toISOString() })}\n\n`),
                );
              } catch {
                return;
              }
            }
            try {
              controller.close();
            } catch {
              // ignore already closed
            }
          },
        });
        return new Response(stream, {
          status: 200,
          headers: {
            "Content-Type": "text/event-stream",
            "Cache-Control": "no-cache",
            Connection: "keep-alive",
          },
        });
      }

      // Admin-protected write routes
      if (path.startsWith("/api/admin/")) {
        const ok = await verifyAdminToken(request, env);
        if (!ok) {
          console.log(JSON.stringify({ event: "admin_denied", path, status: 401 }));
          return jsonResponse(
            { detail: "Admin token required (X-Admin-Token). Read endpoints remain public." },
            401,
          );
        }

        if (method === "POST" && path === "/api/admin/sync/live") {
          const { meeting } = await getOrFetchRawMeeting(env, ctx, false);
          if (meeting.data_mode === "HKJC_LIVE") {
            const refreshed = await refreshMeetingOddsOnly(meeting);
            const cache = caches.default;
            ctx.waitUntil(
              cache.put(
                new Request(RAW_MEETING_CACHE_URL),
                new Response(JSON.stringify(refreshed.meeting), {
                  headers: { "Content-Type": "application/json", "Cache-Control": `public, max-age=${MEETING_CACHE_TTL_S}` },
                }),
              ),
            );
            ctx.waitUntil(
              recordOddsSnapshotsBatch(
                env.DB,
                refreshed.meeting.meeting_date,
                refreshed.capturedAt,
                extractSnapshotRows(refreshed.meeting),
              ).catch(() => {}),
            );
            return jsonResponse({
              ok: true,
              action: "sync_live",
              version: Date.now(),
              races_refreshed: refreshed.racesRefreshed,
              odds_changed: refreshed.oddsChanged,
              captured_at: refreshed.capturedAt,
            });
          }
          const full = await getOrFetchRawMeeting(env, ctx, true);
          return jsonResponse({
            ok: true,
            action: "sync_live",
            data_mode: full.meeting.data_mode,
            version: Date.now(),
          });
        }

        if (method === "POST" && path === "/api/admin/sync/full") {
          await clearOverlays(env.DB);
          const { meeting } = await getOrFetchRawMeeting(env, ctx, true);
          return jsonResponse({
            ok: true,
            action: "sync_full",
            data_mode: meeting.data_mode,
            races: meeting.races.length,
            version: Date.now(),
            timestamp: meeting.last_synced_at,
          });
        }

        if (method === "POST" && path === "/api/admin/sync/advanced") {
          const { meeting, cacheHit } = await getOrFetchRawMeeting(env, ctx, false);
          if (meeting.data_mode !== "HKJC_LIVE") {
            return jsonResponse(
              { ok: false, detail: "Live HKJC meeting unavailable for advanced sync" },
              503,
            );
          }
          const maxFetches = cacheHit ? 16 : 12;
          const res = await syncAdvancedBatch(env.DB, meeting, maxFetches);
          await invalidateDbStateCache(meeting.meeting_date, meeting.venue);
          return jsonResponse({
            ok: true,
            action: "sync_advanced",
            meeting_date: meeting.meeting_date,
            ...res,
            timestamp: new Date().toISOString(),
          });
        }

        if (method === "POST" && path === "/api/admin/sync/lifecycle") {
          const { meeting } = await getOrFetchRawMeeting(env, ctx, true);
          if (meeting.data_mode !== "HKJC_LIVE") {
            return jsonResponse(
              { ok: false, detail: "Live HKJC meeting unavailable for lifecycle sync" },
              503,
            );
          }
          const d1Ok = await isD1Available(env.DB);
          if (!d1Ok) {
            const edgeState = await getCachedMeetingDbState(env, ctx, meeting, true);
            return jsonResponse({
              ok: true,
              action: "sync_lifecycle",
              mode: "edge_fallback",
              meeting_date: meeting.meeting_date,
              venue: meeting.venue,
              finished: Object.keys(edgeState.resultsMap).length,
              locked: Object.keys(edgeState.locksMap).length,
              empirical_bias: edgeState.empBias,
              intraday_form: edgeState.intradayForm,
              timestamp: new Date().toISOString(),
            });
          }
          try {
            const summary = await runLifecycleTick(env.DB, meeting, Date.now(), 6);
            await invalidateDbStateCache(meeting.meeting_date, meeting.venue);
            if (
              summary.locked_races.length > 0 ||
              summary.results_captured.length > 0 ||
              summary.sectionals_synced.length > 0
            ) {
              ctx.waitUntil(caches.default.delete(new Request(RAW_MEETING_CACHE_URL)));
            }
            return jsonResponse({
              ok: true,
              action: "sync_lifecycle",
              ...summary,
              timestamp: new Date().toISOString(),
            });
          } catch (err) {
            const edgeState = await getCachedMeetingDbState(env, ctx, meeting, true);
            return jsonResponse({
              ok: true,
              action: "sync_lifecycle",
              mode: "edge_fallback",
              d1_error: String(err).slice(0, 160),
              meeting_date: meeting.meeting_date,
              venue: meeting.venue,
              finished: Object.keys(edgeState.resultsMap).length,
              locked: Object.keys(edgeState.locksMap).length,
              empirical_bias: edgeState.empBias,
              intraday_form: edgeState.intradayForm,
              timestamp: new Date().toISOString(),
            });
          }
        }

        const lockMatch = path.match(/^\/api\/admin\/lock-t2m\/(\d+)$/);
        if (method === "POST" && lockMatch) {
          const raceNo = parseInt(lockMatch[1], 10);
          const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
          const config = parseConfigFromBody(body);
          const [{ meeting }, overlays] = await Promise.all([
            getOrFetchRawMeeting(env, ctx, false),
            getOverlays(env.DB),
          ]);
          const evaluated = evaluateMeeting(meeting, config, overlays);
          const race = evaluated.races.find((r) => r.race_no === raceNo);
          if (!race) return jsonResponse({ detail: `Race ${raceNo} not found` }, 404);

          const lock = await insertT2mLock(env.DB, {
            meeting_date: evaluated.meeting_date,
            race_no: raceNo,
            race_name_zh: race.race_name_zh,
            race_name_en: race.race_name,
            execution_mode: config.mode,
            alpha_used: race.weights.alpha,
            strategy_type: race.strategy.strategy_type,
            tickets: race.strategy.portfolio_tickets,
            total_stake_hkd: race.strategy.total_armed_stake_hkd,
            avg_ev: race.strategy.comparison.turfedge_portfolio_avg_ev,
          });
          return jsonResponse({
            ok: true,
            lock,
            race_no: raceNo,
            tickets_locked: race.strategy.portfolio_tickets.length,
          });
        }

        const settleMatch = path.match(/^\/api\/admin\/settle\/(\d+)$/);
        if (method === "POST" && settleMatch) {
          const lockId = parseInt(settleMatch[1], 10);
          const body = (await request.json().catch(() => ({}))) as { top4?: number[] };
          let top4 = Array.isArray(body.top4) ? body.top4.map(Number).filter((n) => n > 0) : [];
          if (top4.length < 2) {
            const ledger = await listLedger(env.DB);
            const entry = ledger.entries.find((e) => e.id === lockId);
            if (!entry) return jsonResponse({ detail: `Ledger entry ${lockId} not found` }, 404);
            const { meeting } = await getOrFetchRawMeeting(env, ctx, false);
            const race = meeting.races.find((r) => r.race_no === entry.race_no);
            if (race && race.runners.length >= 4) {
              const pool = race.runners.map((r) => ({ no: r.horse_no, w: 1 / Math.max(r.tote_odds, 1.2) }));
              top4 = [];
              for (let k = 0; k < 4; k++) {
                const tot = pool.reduce((a, b) => a + b.w, 0);
                let pick = Math.random() * tot;
                let idx = 0;
                for (; idx < pool.length - 1; idx++) {
                  pick -= pool[idx].w;
                  if (pick <= 0) break;
                }
                top4.push(pool[idx].no);
                pool.splice(idx, 1);
              }
            } else {
              top4 = [1, 2, 3, 4];
            }
          }
          const settlement = await settleT2mLock(env.DB, lockId, top4);
          if (!settlement) return jsonResponse({ detail: `Ledger entry ${lockId} not found` }, 404);
          return jsonResponse({ ok: true, settlement });
        }

        if (method === "POST" && path === "/api/admin/upload-csv") {
          const form = await request.formData();
          const file = form.get("file");
          if (!file || typeof file === "string") {
            return jsonResponse({ detail: "Missing CSV file" }, 400);
          }
          const text = (await (file as Blob).text()).replace(/^\uFEFF/, "");
          const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
          if (lines.length < 2) {
            return jsonResponse({ detail: "CSV must have header + data rows" }, 400);
          }
          const headers = parseCsvLine(lines[0]).map((h) => h.toLowerCase());
          const idxRace = headers.indexOf("race_no");
          const idxHorse = headers.indexOf("horse_no");
          const idxTote = headers.indexOf("tote_odds");
          const idxAus = headers.indexOf("aus_odds");
          const idxForm = headers.indexOf("base_form_vs_par");
          if (idxRace < 0 || idxHorse < 0) {
            return jsonResponse({ detail: "CSV must include race_no,horse_no columns" }, 400);
          }
          const rows = [];
          for (let i = 1; i < lines.length; i++) {
            const cols = parseCsvLine(lines[i]);
            const raceNo = parseInt(cols[idxRace] ?? "", 10);
            const horseNo = parseInt(cols[idxHorse] ?? "", 10);
            if (!Number.isFinite(raceNo) || !Number.isFinite(horseNo)) continue;
            const tote = idxTote >= 0 && cols[idxTote] ? Number(cols[idxTote]) : null;
            const aus = idxAus >= 0 && cols[idxAus] ? Number(cols[idxAus]) : null;
            const formVal = idxForm >= 0 && cols[idxForm] ? Number(cols[idxForm]) : null;
            rows.push({
              race_no: raceNo,
              horse_no: horseNo,
              tote_odds: tote !== null && Number.isFinite(tote) ? tote : null,
              aus_odds: aus !== null && Number.isFinite(aus) ? aus : null,
              base_form_vs_par: formVal !== null && Number.isFinite(formVal) ? formVal : null,
            });
          }
          if (!rows.length) {
            return jsonResponse({ detail: "No valid CSV rows parsed" }, 400);
          }
          const applied = await upsertOverlays(env.DB, rows);
          try {
            const { meeting } = await getOrFetchRawMeeting(env, ctx, false);
            await invalidateDbStateCache(meeting.meeting_date, meeting.venue);
          } catch {
            // cache TTL fallback (60s)
          }
          return jsonResponse({ ok: true, rows_applied: applied, version: Date.now() });
        }

        return jsonResponse({ detail: "Admin endpoint not found" }, 404);
      }

      return jsonResponse({ detail: "API endpoint not found" }, 404);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.log(JSON.stringify({ event: "unhandled_error", path, method, error: msg, ms: Date.now() - startedAt }));
      return jsonResponse({ detail: "Internal server error", error: msg }, 500);
    }
  },

  async scheduled(
    event: { cron?: string; scheduledTime?: number },
    env: Env,
    ctx: ExecutionContext,
  ): Promise<void> {
    const startedAt = Date.now();
    try {
      const { meeting, cacheHit } = await getOrFetchRawMeeting(env, ctx, false);
      if (meeting.data_mode !== "HKJC_LIVE") {
        console.log(JSON.stringify({ event: "cron_skip", reason: meeting.data_mode, cron: event.cron }));
        return;
      }

      const d1Ok = await isD1Available(env.DB);
      if (!d1Ok) {
        const edgeState = await getCachedMeetingDbState(env, ctx, meeting, true);
        console.log(
          JSON.stringify({
            event: "cron_edge_fallback",
            cron: event.cron,
            meeting_date: meeting.meeting_date,
            finished: Object.keys(edgeState.resultsMap).length,
            locked: Object.keys(edgeState.locksMap).length,
            ms: Date.now() - startedAt,
          }),
        );
        return;
      }

      // Priority 1: Always run lightweight lifecycle check (T-5m~T-3m lock + official results + sectionals feedback)
      const lifecycle = await runLifecycleTick(env.DB, meeting, startedAt, 4);
      if (
        lifecycle.locked_races.length > 0 ||
        lifecycle.results_captured.length > 0 ||
        lifecycle.sectionals_synced.length > 0
      ) {
        await invalidateDbStateCache(meeting.meeting_date, meeting.venue);
      }
      console.log(
        JSON.stringify({
          event: "cron_lifecycle",
          cron: event.cron,
          meeting_date: meeting.meeting_date,
          locked_races: lifecycle.locked_races,
          results_captured: lifecycle.results_captured,
          sectionals_synced: lifecycle.sectionals_synced,
          ledger_settled: lifecycle.ledger_settled,
          ms: Date.now() - startedAt,
        }),
      );

      // Priority 2: Every ~15m (when no race was just locked), advance historical horse/sectional backfill
      const minute = new Date(startedAt).getUTCMinutes();
      if (
        minute % 15 < 2 &&
        lifecycle.locked_races.length === 0 &&
        lifecycle.results_captured.length === 0
      ) {
        const res = await syncAdvancedBatch(env.DB, meeting, cacheHit ? 14 : 10);
        await invalidateDbStateCache(meeting.meeting_date, meeting.venue);
        console.log(
          JSON.stringify({
            event: "cron_sync_advanced",
            cron: event.cron,
            meeting_date: meeting.meeting_date,
            phase: res.phase,
            fetched: res.fetched,
            remaining: res.remaining,
            coverage: res.coverage,
            ms: Date.now() - startedAt,
          }),
        );
      }
    } catch (err) {
      console.log(
        JSON.stringify({
          event: "cron_error",
          cron: event.cron,
          error: err instanceof Error ? err.message : String(err),
          ms: Date.now() - startedAt,
        }),
      );
    }
  },
};
