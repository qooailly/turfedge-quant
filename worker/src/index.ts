import {
  clearOverlays,
  getAdvancedProfiles,
  getEmpiricalTrackBiasStats,
  getMeetingCardArchive,
  getMeetingSnapshots,
  getOfficialResultsForMeeting,
  getOverlays,
  getPerformanceForMeeting,
  getPreRaceLocksForMeeting,
  getRaceSnapshots,
  getResultsArchiveSummary,
  insertT2mLock,
  listLedger,
  recordOddsSnapshotsBatch,
  settleT2mLock,
  upsertOverlays,
} from "./d1Storage";
import { attachAdvancedProfiles, syncAdvancedBatch } from "./hkjcAdvanced";
import { buildFallbackMeeting, fetchLiveHkjcMeeting, fetchRaceOddsGql, refreshMeetingOddsOnly } from "./hkjcLive";
import { applyFrozenOddsToRace, computeMinutesToPost, runLifecycleTick } from "./hkjcResults";
import { buildBacktestSummary, evaluateMeeting } from "./quantEngine";
import { Env, MeetingConfig, RawMeeting } from "./types";

interface ExecutionContext {
  waitUntil(promise: Promise<unknown>): void;
  passThroughOnException(): void;
}

const RAW_MEETING_CACHE_URL = "https://turfedge-internal.cache/raw-meeting-v4";
const LIFECYCLE_THROTTLE_URL = "https://turfedge-internal.cache/lifecycle-throttle-v4";
const BACKTEST_CACHE_KEY = "https://turfedge-internal.cache/backtest-v1";
const MEETING_CACHE_TTL_S = 60;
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

  // Persist live odds snapshot in D1 asynchronously
  if (meeting.data_mode === "HKJC_LIVE") {
    ctx.waitUntil(
      recordOddsSnapshotsBatch(env.DB, meeting.meeting_date, formatHktNow(), extractSnapshotRows(meeting)).catch(
        (e) => console.log(JSON.stringify({ event: "snapshot_persist_error", error: String(e) })),
      ),
    );
  }

  return { meeting, cacheHit: false };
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
        const [overlays, advMap, archivedCards, locksMap, resultsMap, perfMap, empBias] = await Promise.all([
          getOverlays(env.DB),
          getAdvancedProfiles(env.DB),
          getMeetingCardArchive(env.DB, meeting.meeting_date, meeting.venue),
          getPreRaceLocksForMeeting(env.DB, meeting.meeting_date, meeting.venue),
          getOfficialResultsForMeeting(env.DB, meeting.meeting_date, meeting.venue),
          getPerformanceForMeeting(env.DB, meeting.meeting_date, meeting.venue),
          getEmpiricalTrackBiasStats(env.DB, meeting.meeting_date, meeting.venue),
        ]);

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
        meeting.source_status.hkjc_official_results = {
          status: finishedCount > 0 ? "Live" : lockedCount > 0 ? "Partial" : "Pending",
          detail_zh: `完場賽果 ${finishedCount}/${meeting.races.length} 場 · 臨場作實 ${lockedCount} 場 · 歷史歸檔 ${empBias.total_hist_archived} 場`,
          detail_en: `Official results ${finishedCount}/${meeting.races.length} · Pre-race locked ${lockedCount} · Archived ${empBias.total_hist_archived}`,
        };

        // Background throttled lifecycle tick when a race is in T-5m window or past post
        if (needsLifecycleTick && meeting.data_mode === "HKJC_LIVE") {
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
              runLifecycleTick(env.DB, meeting, nowMs).catch((e) =>
                console.log(JSON.stringify({ event: "bg_lifecycle_error", error: String(e) })),
              ),
            );
          }
        }

        // Hydrate real HKJC running positions, 400m/200m sectionals, and barrier trials
        attachAdvancedProfiles(meeting, advMap);

        // Hydrate snapshot history from D1 (non-fatal if empty)
        try {
          const snapMap = await getMeetingSnapshots(env.DB, meeting.meeting_date);
          attachSnapshotHistory(meeting, snapMap);
        } catch (err) {
          console.log(JSON.stringify({ event: "snapshot_read_error", error: String(err) }));
        }

        const evaluated = evaluateMeeting(meeting, config, overlays, empBias);
        const payload = {
          ...evaluated,
          meta: {
            runtime: "cloudflare-workers",
            last_synced_at: meeting.last_synced_at,
            custom_overlays_count: Object.keys(overlays).length,
            betfair_mode: env.BETFAIR_APP_KEY ? "live" : "none",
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
        console.log(JSON.stringify({ event: "meeting", status: 200, data_mode: meeting.data_mode, cache: headers["X-Cache"], ms: Date.now() - startedAt }));
        return new Response(rawJson, {
          status: 200,
          headers: {
            "Content-Type": "application/json; charset=utf-8",
            ...headers,
          },
        });
      }

      // Ultra-light 10s live single-race odds endpoint (1 HKJC GraphQL call, max-age=9s edge cache)
      const liveOddsMatch = path.match(/^\/api\/race\/(\d+)\/odds$/);
      if (method === "GET" && liveOddsMatch) {
        const raceNo = parseInt(liveOddsMatch[1], 10);
        const config = parseConfig(url);
        const { meeting } = await getOrFetchRawMeeting(env, ctx, false);
        const targetRaw = meeting.races.find((r) => r.race_no === raceNo);
        if (!targetRaw) return jsonResponse({ detail: `Race ${raceNo} not found` }, 404);

        const [overlays, advMap, locksMap, resultsMap, empBias] = await Promise.all([
          getOverlays(env.DB),
          getAdvancedProfiles(env.DB),
          getPreRaceLocksForMeeting(env.DB, meeting.meeting_date, meeting.venue),
          getOfficialResultsForMeeting(env.DB, meeting.meeting_date, meeting.venue),
          getEmpiricalTrackBiasStats(env.DB, meeting.meeting_date, meeting.venue),
        ]);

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

        // Apply fresh single-race odds onto a shallow-cloned meeting containing just this race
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

        // Throttle D1 snapshot persistence to ~1x/minute per race so sparklines stay clean
        if (!cacheHit && oddsData && Object.keys(oddsData.win).length > 0) {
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
        if (mtp !== null && mtp <= 5.5) {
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
              runLifecycleTick(env.DB, meeting, nowMs).catch((e) =>
                console.log(JSON.stringify({ event: "race_bg_lifecycle_error", error: String(e) })),
              ),
            );
          }
        }

        const singleMeeting: RawMeeting = { ...meeting, races: [clonedRace] };
        attachAdvancedProfiles(singleMeeting, advMap);
        try {
          const snapHist = await getRaceSnapshots(env.DB, meeting.meeting_date, raceNo);
          for (const r of singleMeeting.races[0].runners) {
            const hist = snapHist[r.horse_no];
            if (hist && hist.length > 0) {
              r.snapshots = hist;
              r.open_odds = hist[0].hk_odds;
              r.t30_odds = hist[0].hk_odds;
            }
          }
        } catch {
          // non-fatal
        }

        const evaluatedSingle = evaluateMeeting(singleMeeting, config, overlays, empBias);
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
        const archive = await getResultsArchiveSummary(env.DB, 120);
        return jsonResponse(archive, 200, { "Cache-Control": "public, max-age=15" });
      }

      const snapMatch = path.match(/^\/api\/snapshots\/(\d+)$/);
      if (method === "GET" && snapMatch) {
        const raceNo = parseInt(snapMatch[1], 10);
        const { meeting } = await getOrFetchRawMeeting(env, ctx, false);
        const race = meeting.races.find((r) => r.race_no === raceNo);
        if (!race) return jsonResponse({ detail: `Race ${raceNo} not found` }, 404);
        const hist = await getRaceSnapshots(env.DB, meeting.meeting_date, raceNo);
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
          const summary = await runLifecycleTick(env.DB, meeting, Date.now(), 6);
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

      // Priority 1: Always run lightweight lifecycle check (T-5m~T-3m lock + official results + sectionals feedback)
      const lifecycle = await runLifecycleTick(env.DB, meeting, startedAt, 4);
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
