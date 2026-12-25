import {
  autoSettleLedgerByRace,
  getAdvancedProfiles,
  getEmpiricalTrackBiasStats,
  getMeetingCardArchive,
  getOfficialResultsForMeeting,
  getPreRaceLocksForMeeting,
  getSyncMeta,
  listIncompleteArchivedRaces,
  markResultSectionalSynced,
  recordOddsSnapshotsBatch,
  setSyncMeta,
  upsertHistoricalPerformance,
  upsertHorseProfilesBatch,
  upsertMeetingCardArchiveBatch,
  upsertOfficialResult,
  upsertPreRaceLock,
  upsertSectionalCacheBatch,
} from "./d1Storage";
import { parseSectionalTimeHtml, recomputeSectionalAggregates } from "./hkjcAdvanced";
import { fetchRaceOddsGql } from "./hkjcLive";
import { evaluateMeeting } from "./quantEngine";
import type {
  D1Database,
  DividendEntry,
  DividendsMap,
  EmpiricalBiasSummary,
  FrozenOddsSnapshot,
  LockedLegPick,
  MeetingConfig,
  OfficialFinisher,
  OfficialRaceResult,
  PreRaceLock,
  RaceResultEvaluation,
  RawMeeting,
  RawRace,
} from "./types";

const HKJC_RESULTS_URL = "https://racing.hkjc.com/zh-hk/local/information/localresults";
const HKJC_SECTIONAL_URL = "https://racing.hkjc.com/zh-hk/local/information/displaysectionaltime";
const USER_AGENT =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";

function decodeEntities(str: string): string {
  return str
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCharCode(parseInt(dec, 10)));
}

function stripTags(raw: string): string {
  return decodeEntities(raw.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
}

function roundTo(v: number, d = 3): number {
  const f = Math.pow(10, d);
  return Math.round(v * f) / f;
}

function parseNumSafe(raw: string): number | null {
  const s = (raw || "").replace(/,/g, "").replace(/\$/g, "").trim();
  if (!s || s === "-" || s === "---" || s === "N/A") return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

async function fetchText(url: string): Promise<string> {
  const resp = await fetch(url, {
    headers: {
      "User-Agent": USER_AGENT,
      Accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.8",
    },
  });
  if (!resp.ok) throw new Error(`HTTP ${resp.status} fetching ${url}`);
  return resp.text();
}

export function getHktNow(nowMs = Date.now()): {
  isoDate: string;
  minutesSinceMidnight: number;
  hhmm: string;
} {
  const hkt = new Date(nowMs + 8 * 3600 * 1000);
  const y = hkt.getUTCFullYear();
  const m = String(hkt.getUTCMonth() + 1).padStart(2, "0");
  const d = String(hkt.getUTCDate()).padStart(2, "0");
  const hh = hkt.getUTCHours();
  const mm = hkt.getUTCMinutes();
  const ss = hkt.getUTCSeconds();
  return {
    isoDate: `${y}-${m}-${d}`,
    minutesSinceMidnight: hh * 60 + mm + ss / 60,
    hhmm: `${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}`,
  };
}

export function parsePostTimeMinutes(postTimeHkt: string | undefined): number | null {
  if (!postTimeHkt) return null;
  const m = postTimeHkt.match(/(\d{1,2}):(\d{2})/);
  if (!m) return null;
  const hh = parseInt(m[1], 10);
  const mm = parseInt(m[2], 10);
  if (hh < 0 || hh > 23 || mm < 0 || mm > 59) return null;
  return hh * 60 + mm;
}

export function computeMinutesToPost(
  meetingDate: string,
  postTimeHkt: string | undefined,
  nowMs = Date.now(),
): number | null {
  const postMin = parsePostTimeMinutes(postTimeHkt);
  if (postMin === null) return null;
  const now = getHktNow(nowMs);
  if (meetingDate > now.isoDate) return 24 * 60;
  if (meetingDate < now.isoDate) return -24 * 60;
  return roundTo(postMin - now.minutesSinceMidnight, 1);
}

const POOL_NAME_MAP: Array<[string, string]> = [
  ["四重彩", "QTT"],
  ["四連環", "FF"],
  ["三重彩", "TCE"],
  ["位置Q", "QPL"],
  ["二重彩", "FCT"],
  ["單T", "TRI"],
  ["連贏", "QIN"],
  ["獨贏", "WIN"],
  ["位置", "PLA"],
];

function mapPoolCode(label: string): string | null {
  const clean = label.replace(/\s+/g, "");
  for (const [zh, code] of POOL_NAME_MAP) {
    if (clean === zh || clean.startsWith(zh)) return code;
  }
  return null;
}

export function parseLocalResultsHtml(html: string): {
  isOfficial: boolean;
  top4: number[];
  finishers: OfficialFinisher[];
  dividends: DividendsMap;
  fieldSize: number;
  winnerDraw: number | null;
  winnerEarlyPos: number | null;
  top3AvgDrawPct: number | null;
  top3AvgEarlyPct: number | null;
} {
  const tables = html.match(/<table[^>]*>[\s\S]*?<\/table>/gi) ?? [];

  // 1. Parse official finishing order table
  let resultTable = "";
  for (const tb of tables) {
    if (tb.includes("名次") && (tb.includes("頭馬") || tb.includes("沿途"))) {
      resultTable = tb;
      break;
    }
  }

  const finishers: OfficialFinisher[] = [];
  if (resultTable) {
    const rows = resultTable.match(/<tr[^>]*>[\s\S]*?<\/tr>/gi) ?? [];
    for (const rw of rows) {
      const cells = [...rw.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)].map((x) => stripTags(x[1]));
      if (cells.length < 10) continue;
      const posLabel = cells[0] || "";
      const posMatch = posLabel.match(/^(\d+)/);
      const pos = posMatch ? parseInt(posMatch[1], 10) : null;
      const horseNoMatch = (cells[1] || "").match(/(\d+)/);
      if (!horseNoMatch) continue;
      const horseNo = parseInt(horseNoMatch[1], 10);
      const rawName = cells[2] || "";
      const brandMatch = rawName.match(/\(([A-Z]\d{3})\)/);
      const brandCode = brandMatch ? brandMatch[1] : "";
      const horseNameZh = rawName.replace(/\s*\([A-Z]\d{3}\)\s*/g, "").trim();
      const jockeyZh = cells[3] || "";
      const trainerZh = cells[4] || "";
      const wt = parseNumSafe(cells[5] || "");
      const horseWeight = parseNumSafe(cells[6] || "");
      const drawNum = parseNumSafe(cells[7] || "");
      const margin = cells[8] || "";
      const runningPosRaw = (cells[9] || "").trim();
      const runningPosNums = (runningPosRaw.match(/\d+/g) ?? [])
        .map((n) => parseInt(n, 10))
        .filter((n) => n >= 1 && n <= 16);
      const finishTime = cells[10] || "";
      const winOdds = cells[11] ? parseNumSafe(cells[11]) : null;

      finishers.push({
        pos,
        pos_label: posLabel,
        horse_no: horseNo,
        horse_name_zh: horseNameZh,
        brand_code: brandCode,
        jockey_zh: jockeyZh,
        trainer_zh: trainerZh,
        wt: wt !== null ? Math.round(wt) : null,
        horse_weight: horseWeight !== null ? Math.round(horseWeight) : null,
        draw: drawNum !== null ? Math.round(drawNum) : null,
        margin,
        running_pos: runningPosNums.length ? runningPosNums.join("-") : runningPosRaw,
        running_pos_nums: runningPosNums,
        finish_time: finishTime,
        win_odds: winOdds,
      });
    }
  }

  // 2. Parse official dividends table (handles HTML rowspan for 位置 / 位置Q)
  // Always skip resultTable so horse names like 「幸運派彩」 never shadow the dividends table.
  let divTable = "";
  for (const tb of tables) {
    if (tb === resultTable) continue;
    if (tb.includes("派彩") && tb.includes("獨贏") && (tb.includes("勝出組合") || tb.includes("彩池"))) {
      divTable = tb;
      break;
    }
  }
  if (!divTable) {
    for (const tb of tables) {
      if (tb === resultTable) continue;
      if (tb.includes("派彩") && tb.includes("獨贏")) {
        divTable = tb;
        break;
      }
    }
  }

  const dividends: DividendsMap = {};
  if (divTable) {
    const rows = divTable.match(/<tr[^>]*>[\s\S]*?<\/tr>/gi) ?? [];
    let currentPool: string | null = null;
    for (const rw of rows) {
      const cells = [...rw.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)].map((x) => stripTags(x[1]));
      if (cells.length === 3) {
        const mapped = mapPoolCode(cells[0]);
        if (!mapped) {
          currentPool = null;
          continue;
        }
        currentPool = mapped;
        const comb = cells[1].replace(/\s+/g, "");
        const div = parseNumSafe(cells[2]);
        if (currentPool && comb && !comb.includes("/") && div !== null && div > 0) {
          const nums = (comb.match(/\d+/g) ?? []).map((n) => parseInt(n, 10));
          if (nums.length > 0) {
            if (!dividends[currentPool]) dividends[currentPool] = [];
            dividends[currentPool].push({ comb, nums, dividend: roundTo(div, 2) });
          }
        }
      } else if (cells.length === 2 && currentPool) {
        const comb = cells[0].replace(/\s+/g, "");
        const div = parseNumSafe(cells[1]);
        if (comb && !comb.includes("/") && div !== null && div > 0) {
          const nums = (comb.match(/\d+/g) ?? []).map((n) => parseInt(n, 10));
          if (nums.length > 0) {
            if (!dividends[currentPool]) dividends[currentPool] = [];
            dividends[currentPool].push({ comb, nums, dividend: roundTo(div, 2) });
          }
        }
      }
    }
  }

  const ranked = finishers
    .filter((f) => f.pos !== null && f.pos >= 1)
    .sort((a, b) => (a.pos ?? 99) - (b.pos ?? 99));
  const top4 = ranked.slice(0, 4).map((f) => f.horse_no);
  const fieldSize = finishers.filter((f) => f.draw !== null && f.draw >= 1).length || finishers.length;
  const denom = Math.max(fieldSize - 1, 1);

  const winner = ranked[0];
  const winnerDraw = winner?.draw ?? null;
  const winnerEarlyPos = winner?.running_pos_nums.length ? winner.running_pos_nums[0] : null;

  const top3 = ranked.slice(0, 3);
  const drawPcts = top3
    .filter((f) => f.draw !== null && f.draw >= 1)
    .map((f) => (Number(f.draw) - 1) / denom);
  const earlyPcts = top3
    .filter((f) => f.running_pos_nums.length > 0)
    .map((f) => (f.running_pos_nums[0] - 1) / denom);

  const top3AvgDrawPct = drawPcts.length
    ? roundTo(drawPcts.reduce((a, b) => a + b, 0) / drawPcts.length, 3)
    : null;
  const top3AvgEarlyPct = earlyPcts.length
    ? roundTo(earlyPcts.reduce((a, b) => a + b, 0) / earlyPcts.length, 3)
    : null;

  const isOfficial = top4.length >= 4 && (dividends.WIN?.length ?? 0) > 0;

  return {
    isOfficial,
    top4,
    finishers,
    dividends,
    fieldSize,
    winnerDraw,
    winnerEarlyPos,
    top3AvgDrawPct,
    top3AvgEarlyPct,
  };
}

function findPairDividend(entries: DividendEntry[] | undefined, a: number, b: number): number {
  if (!entries?.length) return 0;
  const lo = Math.min(a, b);
  const hi = Math.max(a, b);
  const hit = entries.find(
    (e) => e.nums.length === 2 && Math.min(e.nums[0], e.nums[1]) === lo && Math.max(e.nums[0], e.nums[1]) === hi,
  );
  return hit ? hit.dividend : 0;
}

function findSetDividend(entries: DividendEntry[] | undefined, targetNums: number[]): number {
  if (!entries?.length) return 0;
  const key = [...targetNums].sort((x, y) => x - y).join(",");
  const hit = entries.find(
    (e) =>
      e.nums.length === targetNums.length &&
      [...e.nums].sort((x, y) => x - y).join(",") === key,
  );
  return hit ? hit.dividend : 0;
}

export function evaluateRacePerformance(
  source: {
    has_pre_race_lock: boolean;
    banker_no: number | null;
    legs: number[];
    runners_eval?: Array<{
      horse_no: number;
      p_model: number;
      p_public: number;
      p_final: number;
    }>;
  },
  official: Pick<OfficialRaceResult, "top4" | "dividends">,
): RaceResultEvaluation {
  const top4 = official.top4;
  const winnerNo = top4[0] ?? null;
  const secondNo = top4[1] ?? null;
  const top3 = top4.slice(0, 3);
  const bankerNo = source.banker_no;
  const legs = source.legs || [];
  const legSet = new Set(legs);

  const winEntry = official.dividends.WIN?.find((d) => d.nums[0] === winnerNo);
  const winnerWinDiv = winEntry ? winEntry.dividend : null;

  const bankerWon = bankerNo !== null && winnerNo !== null && bankerNo === winnerNo;
  const bankerPlaced = bankerNo !== null && top3.includes(bankerNo);

  // 1B + 4L QIN: banker paired with any of the 4 legs finishes 1st & 2nd
  let qinHit = false;
  let qinReturn = 0;
  if (bankerNo !== null && winnerNo !== null && secondNo !== null) {
    if (
      (bankerNo === winnerNo && legSet.has(secondNo)) ||
      (bankerNo === secondNo && legSet.has(winnerNo))
    ) {
      qinHit = true;
      qinReturn = findPairDividend(official.dividends.QIN, winnerNo, secondNo);
    }
  }

  // 1B + 4L QPL: sum dividends for all {banker, leg} pairs in top 3
  let qplHits = 0;
  let qplReturn = 0;
  if (bankerNo !== null && top3.includes(bankerNo)) {
    for (const lg of legs) {
      if (lg === bankerNo || !top3.includes(lg)) continue;
      const d = findPairDividend(official.dividends.QPL, bankerNo, lg);
      if (d > 0) {
        qplHits++;
        qplReturn += d;
      }
    }
  }

  // 1B + 4L TRI: banker + 2 legs occupy top 3
  let triHit = false;
  let triReturn = 0;
  if (bankerNo !== null && top3.length === 3 && top3.includes(bankerNo)) {
    const others = top3.filter((n) => n !== bankerNo);
    if (others.length === 2 && others.every((n) => legSet.has(n))) {
      triHit = true;
      triReturn = findSetDividend(official.dividends.TRI, top3);
    }
  }

  let modelLogloss: number | null = null;
  let pubLogloss: number | null = null;
  let finalLogloss: number | null = null;
  let finalBrier: number | null = null;
  let pubBrier: number | null = null;

  if (winnerNo !== null && source.runners_eval?.length) {
    const wEval = source.runners_eval.find((r) => r.horse_no === winnerNo);
    if (wEval) {
      modelLogloss = roundTo(-Math.log(Math.max(wEval.p_model, 0.005)), 4);
      pubLogloss = roundTo(-Math.log(Math.max(wEval.p_public, 0.005)), 4);
      finalLogloss = roundTo(-Math.log(Math.max(wEval.p_final, 0.005)), 4);
    }
    let fb = 0;
    let pb = 0;
    for (const r of source.runners_eval) {
      const y = r.horse_no === winnerNo ? 1 : 0;
      fb += Math.pow(r.p_final - y, 2);
      pb += Math.pow(r.p_public - y, 2);
    }
    finalBrier = roundTo(fb, 4);
    pubBrier = roundTo(pb, 4);
  }

  return {
    has_pre_race_lock: source.has_pre_race_lock,
    banker_no: bankerNo,
    legs,
    top4,
    winner_no: winnerNo,
    winner_win_div: winnerWinDiv,
    banker_won: bankerWon,
    banker_placed: bankerPlaced,
    qin_1b4l_hit: qinHit,
    qin_1b4l_return: roundTo(qinReturn, 1),
    qpl_1b4l_hits: qplHits,
    qpl_1b4l_return: roundTo(qplReturn, 1),
    tri_1b4l_hit: triHit,
    tri_1b4l_return: roundTo(triReturn, 1),
    model_logloss: modelLogloss,
    pub_logloss: pubLogloss,
    final_logloss: finalLogloss,
    final_brier: finalBrier,
    pub_brier: pubBrier,
  };
}

export function applyFrozenOddsToRace(race: RawRace, lock: PreRaceLock): void {
  const fo = lock.final_odds;
  if (!fo) return;
  for (const r of race.runners) {
    const k = String(r.horse_no);
    if (fo.win?.[k] !== undefined && fo.win[k] > 0) {
      r.tote_odds = fo.win[k];
    }
    if (fo.pla?.[k] !== undefined && fo.pla[k] > 0) {
      r.place_odds = fo.pla[k];
    }
  }
  if (fo.qin && Object.keys(fo.qin).length > 0) race.real_qin_odds = fo.qin;
  if (fo.qpl && Object.keys(fo.qpl).length > 0) race.real_qpl_odds = fo.qpl;
  if (fo.fct && Object.keys(fo.fct).length > 0) race.real_fct_odds = fo.fct;
}

function isoToSlash(isoDate: string): string {
  return isoDate.replace(/-/g, "/");
}

function isoToDmy(isoDate: string): string {
  const [y, m, d] = isoDate.split("-");
  return `${d}/${m}/${y}`;
}

export interface LifecycleTickSummary {
  meeting_date: string;
  venue: string;
  locked_races: number[];
  results_captured: number[];
  sectionals_synced: number[];
  ledger_settled: number;
  empirical_bias: EmpiricalBiasSummary;
}

export async function runLifecycleTick(
  db: D1Database,
  meeting: RawMeeting,
  nowMs = Date.now(),
  maxResultFetches = 4,
): Promise<LifecycleTickSummary> {
  const meetingDate = meeting.meeting_date;
  const venue = meeting.venue;
  const nowHkt = getHktNow(nowMs);
  const nowIso = new Date(nowMs).toISOString();

  const [existingLocks, existingResults, advMap, empBias] = await Promise.all([
    getPreRaceLocksForMeeting(db, meetingDate, venue),
    getOfficialResultsForMeeting(db, meetingDate, venue),
    getAdvancedProfiles(db),
    getEmpiricalTrackBiasStats(db, meetingDate, venue),
  ]);

  const lockedSet = new Set(Object.keys(existingLocks).map(Number));
  const finishedSet = new Set(Object.keys(existingResults).map(Number));

  // Archive canonical upcoming/unlocked cards only when missing or once per 30m on race day (prevents D1 write burn)
  if (meeting.data_mode === "HKJC_LIVE") {
    const existingCards = await getMeetingCardArchive(db, meetingDate, venue);
    const missingCards = meeting.races.filter(
      (r) => r.runners.length > 0 && !existingCards[r.race_no] && !lockedSet.has(r.race_no) && !finishedSet.has(r.race_no),
    );
    const metaKey = `card_archive_ts:${meetingDate}:${venue}`;
    const lastTsStr = await getSyncMeta(db, metaKey);
    const lastTs = lastTsStr ? Number(lastTsStr) : 0;
    const shouldRefreshRaceDay =
      meetingDate === nowHkt.isoDate && nowMs - (Number.isFinite(lastTs) ? lastTs : 0) >= 30 * 60 * 1000;
    if (missingCards.length > 0) {
      await upsertMeetingCardArchiveBatch(db, meetingDate, venue, missingCards, lockedSet, finishedSet);
      await setSyncMeta(db, metaKey, String(nowMs));
    } else if (shouldRefreshRaceDay) {
      await upsertMeetingCardArchiveBatch(db, meetingDate, venue, meeting.races, lockedSet, finishedSet);
      await setSyncMeta(db, metaKey, String(nowMs));
    }
  }

  const lockedRaces: number[] = [];
  const resultsCaptured: number[] = [];
  const sectionalsSynced: number[] = [];
  let ledgerSettled = 0;

  // Phase A: T-5m to T-3m auto-lock (also locks up to 1.5m past post if a tick ran slightly late)
  const lockCandidates = meeting.races.filter((r) => {
    if (lockedSet.has(r.race_no) || finishedSet.has(r.race_no)) return false;
    const mtp = computeMinutesToPost(meetingDate, r.post_time_hkt, nowMs);
    return mtp !== null && mtp <= 5.5 && mtp >= -1.5;
  });

  if (lockCandidates.length > 0 && meeting.data_mode === "HKJC_LIVE") {
    for (const race of lockCandidates.slice(0, 2)) {
      const mtp = computeMinutesToPost(meetingDate, race.post_time_hkt, nowMs);
      let frozenOdds: FrozenOddsSnapshot = { win: {}, pla: {} };
      try {
        const od = await fetchRaceOddsGql(meetingDate, venue, race.race_no);
        if (Object.keys(od.win).length > 0) {
          for (const u of race.runners) {
            if (od.win[u.horse_no] !== undefined) u.tote_odds = od.win[u.horse_no];
            if (od.pla[u.horse_no] !== undefined) u.place_odds = od.pla[u.horse_no];
          }
          if (Object.keys(od.qin).length > 0) race.real_qin_odds = od.qin;
          if (Object.keys(od.qpl).length > 0) race.real_qpl_odds = od.qpl;
          if (Object.keys(od.fct).length > 0) race.real_fct_odds = od.fct;
          await recordOddsSnapshotsBatch(
            db,
            meetingDate,
            nowHkt.hhmm,
            race.runners.map((u) => ({
              race_no: race.race_no,
              horse_no: u.horse_no,
              hk_odds: u.tote_odds,
              pla_odds: u.place_odds,
              aus_odds: u.aus_odds,
            })),
          ).catch(() => {});
        }
      } catch {
        // Proceed with existing race odds if GraphQL momentarily errors
      }

      frozenOdds = {
        win: Object.fromEntries(race.runners.map((u) => [String(u.horse_no), u.tote_odds])),
        pla: Object.fromEntries(
          race.runners
            .filter((u) => u.place_odds !== null && u.place_odds > 0)
            .map((u) => [String(u.horse_no), u.place_odds as number]),
        ),
        qin: race.real_qin_odds,
        qpl: race.real_qpl_odds,
        fct: race.real_fct_odds,
      };

      const cfg: MeetingConfig = {
        mode: "T-2m Lock",
        bankroll_hkd: 10000,
        daily_cap_hkd: 2500,
        kelly_fraction_mult: 0.25,
        rebate_active: false,
        min_ev: 1.06,
        intraday_bias: {
          Turf: { theta_rail: 0, theta_pace: 0 },
          AWT: { theta_rail: 0, theta_pace: 0 },
        },
      };
      const evaled = evaluateMeeting(meeting, cfg, {}, empBias);
      const evRace = evaled.races.find((x) => x.race_no === race.race_no);
      if (!evRace || !evRace.runners.length) continue;

      const sortedByProb = [...evRace.runners].sort((a, b) => b.p_final - a.p_final);
      const bankerNo = evRace.strategy.value_anchor?.horse_no ?? sortedByProb[0].horse_no;
      const bankerRunner = evRace.runners.find((u) => u.horse_no === bankerNo) ?? sortedByProb[0];
      const legs: LockedLegPick[] = sortedByProb
        .filter((u) => u.horse_no !== bankerRunner.horse_no)
        .slice(0, 4)
        .map((u) => ({
          horse_no: u.horse_no,
          horse_name: u.horse_name,
          horse_name_zh: u.horse_name_zh,
          odds: u.tote_odds,
          p_final: u.p_final,
          draw: u.draw,
        }));

      const lockObj: PreRaceLock & { strategy_json: string } = {
        meeting_date: meetingDate,
        venue,
        race_no: race.race_no,
        post_time_hkt: race.post_time_hkt,
        locked_at: nowIso,
        minutes_before_post: mtp,
        lock_source: "AUTO_T3M",
        banker_no: bankerRunner.horse_no,
        banker_name_zh: bankerRunner.horse_name_zh,
        banker_odds: bankerRunner.tote_odds,
        banker_p_final: bankerRunner.p_final,
        legs,
        final_odds: frozenOdds,
        runners_eval: evRace.runners.map((u) => ({
          horse_no: u.horse_no,
          p_model: u.p_model,
          p_public: u.p_public,
          p_final: u.p_final,
          tote_odds: u.tote_odds,
        })),
        alpha_used: evRace.weights.alpha,
        strategy_json: JSON.stringify(evRace.strategy),
      };

      const inserted = await upsertPreRaceLock(db, lockObj);
      if (inserted) {
        existingLocks[race.race_no] = lockObj;
        lockedSet.add(race.race_no);
        lockedRaces.push(race.race_no);
      }
    }
  }

  // Phase B: Post-race official results + permanent archival + feedback into profiles & sectionals
  const resultCandidates = meeting.races.filter((r) => {
    if (finishedSet.has(r.race_no)) return false;
    const mtp = computeMinutesToPost(meetingDate, r.post_time_hkt, nowMs);
    return mtp !== null && mtp <= -4;
  });

  if (resultCandidates.length > 0 && meeting.data_mode === "HKJC_LIVE") {
    const slashDate = isoToSlash(meetingDate);
    const dmyDate = isoToDmy(meetingDate);

    for (const race of resultCandidates.slice(0, maxResultFetches)) {
      const url = `${HKJC_RESULTS_URL}?racedate=${slashDate}&Racecourse=${venue}&RaceNo=${race.race_no}`;
      try {
        const html = await fetchText(url);
        const parsed = parseLocalResultsHtml(html);
        if (!parsed.isOfficial) continue;

        const official: OfficialRaceResult = {
          meeting_date: meetingDate,
          venue,
          race_no: race.race_no,
          race_name_zh: race.race_name_zh,
          surface: race.surface,
          rail_config: race.rail_config,
          distance: race.distance,
          going_zh: race.going_zh,
          race_class_zh: race.class_zh,
          field_size: parsed.fieldSize,
          top4: parsed.top4,
          finishers: parsed.finishers,
          dividends: parsed.dividends,
          winner_draw: parsed.winnerDraw,
          winner_early_pos: parsed.winnerEarlyPos,
          top3_avg_draw_pct: parsed.top3AvgDrawPct,
          top3_avg_early_pct: parsed.top3AvgEarlyPct,
          sectional_synced: false,
          fetched_at: nowIso,
        };

        await upsertOfficialResult(db, official);
        resultsCaptured.push(race.race_no);
        existingResults[race.race_no] = official;
        finishedSet.add(race.race_no);

        // Evaluate vs immutable pre-race lock (or fallback model snapshot)
        const lock = existingLocks[race.race_no];
        let evalSrc: {
          has_pre_race_lock: boolean;
          banker_no: number | null;
          legs: number[];
          runners_eval?: Array<{ horse_no: number; p_model: number; p_public: number; p_final: number }>;
        };
        if (lock) {
          evalSrc = {
            has_pre_race_lock: true,
            banker_no: lock.banker_no,
            legs: lock.legs.map((l) => l.horse_no),
            runners_eval: lock.runners_eval,
          };
        } else {
          // Use final starting prices from official result table if race wasn't locked in time
          const tempRace: RawRace = {
            ...race,
            runners: race.runners.map((u) => {
              const fin = parsed.finishers.find((f) => f.horse_no === u.horse_no);
              return fin?.win_odds ? { ...u, tote_odds: fin.win_odds } : { ...u };
            }),
          };
          const tmpEval = evaluateMeeting(
            { ...meeting, races: [tempRace] },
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
            empBias,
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

        const perf = evaluateRacePerformance(evalSrc, official);
        await upsertHistoricalPerformance(
          db,
          {
            meeting_date: meetingDate,
            venue,
            race_no: race.race_no,
            surface: race.surface,
            rail_config: race.rail_config,
            distance: race.distance,
          },
          perf,
        );

        ledgerSettled += await autoSettleLedgerByRace(db, meetingDate, race.race_no, parsed.top4, parsed.dividends);

        // Feedback loop 1: append today's running positions into horse_advanced_profiles
        const profUpdates = [];
        const raceKey = `${meetingDate}:R${race.race_no}`;
        for (const f of parsed.finishers) {
          if (!f.brand_code || !/^[A-Z]\d{3}$/.test(f.brand_code) || f.running_pos_nums.length < 2) continue;
          const prev = advMap[f.brand_code];
          let prevRaces: Array<{ date: string; race_no: number; dist: number }> = [];
          if (prev?.recent_races_json) {
            try {
              prevRaces = JSON.parse(prev.recent_races_json);
            } catch {
              prevRaces = [];
            }
          }
          if (prevRaces.some((x) => `${x.date}:R${x.race_no}` === raceKey)) continue;
          const nextRaces = [{ date: meetingDate, race_no: race.race_no, dist: race.distance }, ...prevRaces].slice(0, 5);
          const nextPos = [f.running_pos, ...(prev?.recent_running_positions ? prev.recent_running_positions.split(" | ") : [])]
            .filter(Boolean)
            .slice(0, 3)
            .join(" | ");
          const denom = Math.max(parsed.fieldSize - 1, 1);
          const ePct = roundTo((f.running_pos_nums[0] - 1) / denom, 3);
          const midIdx = Math.floor((f.running_pos_nums.length - 1) / 2);
          const mPct = roundTo((f.running_pos_nums[midIdx] - 1) / denom, 3);
          const gain = f.running_pos_nums[0] - f.running_pos_nums[f.running_pos_nums.length - 1];
          const prevN = Math.min(prev?.runs_parsed ?? 0, 4);
          const avgE = prev?.avg_early_pos_pct !== null && prev?.avg_early_pos_pct !== undefined
            ? roundTo((prev.avg_early_pos_pct * prevN + ePct) / (prevN + 1), 3)
            : ePct;
          const avgM = prev?.avg_mid_pos_pct !== null && prev?.avg_mid_pos_pct !== undefined
            ? roundTo((prev.avg_mid_pos_pct * prevN + mPct) / (prevN + 1), 3)
            : mPct;
          const avgG = prev?.avg_finish_gain !== null && prev?.avg_finish_gain !== undefined
            ? roundTo((prev.avg_finish_gain * prevN + gain) / (prevN + 1), 2)
            : gain;
          const style =
            avgE <= 0.16 ? "SPD" : avgE <= 0.30 ? "OP" : avgE <= 0.45 ? "EP" : avgE <= 0.62 ? "PCK" : avgE <= 0.80 ? "LP" : "C";
          profUpdates.push({
            brand_code: f.brand_code,
            horse_name_zh: f.horse_name_zh || null,
            runs_parsed: (prev?.runs_parsed ?? 0) + 1,
            true_running_style: style,
            avg_early_pos_pct: avgE,
            avg_mid_pos_pct: avgM,
            avg_finish_gain: avgG,
            recent_running_positions: nextPos,
            recent_races_json: JSON.stringify(nextRaces),
            updated_at: nowIso,
          });
        }
        if (profUpdates.length > 0) {
          await upsertHorseProfilesBatch(db, profUpdates);
        }

        // Feedback loop 2: try pulling today's official 400m/200m sectionals
        try {
          const secHtml = await fetchText(`${HKJC_SECTIONAL_URL}?racedate=${dmyDate}&RaceNo=${race.race_no}`);
          const secParsed = parseSectionalTimeHtml(secHtml);
          if (secParsed.hasData) {
            await upsertSectionalCacheBatch(db, [
              {
                race_key: raceKey,
                race_date: meetingDate,
                race_no: race.race_no,
                distance: secParsed.distance ?? race.distance,
                median_first_sec: secParsed.median_first_sec,
                median_final_400m: secParsed.median_final_400m,
                median_last_200m: secParsed.median_last_200m,
                entries_json: JSON.stringify(secParsed.entries),
                fetched_at: nowIso,
              },
            ]);
            await markResultSectionalSynced(db, meetingDate, venue, race.race_no);
            sectionalsSynced.push(race.race_no);
          }
        } catch {
          // HKJC publishes sectionals a few minutes after official results; Phase B2 retries
        }
      } catch {
        // Race may not be official yet
      }
    }
  }

  // Phase B2: Retry sectional times for already-finished races missing sectionals
  const pendingSecRaces = Object.values(existingResults).filter((r) => !r.sectional_synced);
  if (pendingSecRaces.length > 0 && meeting.data_mode === "HKJC_LIVE") {
    const dmyDate = isoToDmy(meetingDate);
    for (const r of pendingSecRaces.slice(0, 2)) {
      try {
        const secHtml = await fetchText(`${HKJC_SECTIONAL_URL}?racedate=${dmyDate}&RaceNo=${r.race_no}`);
        const secParsed = parseSectionalTimeHtml(secHtml);
        if (secParsed.hasData) {
          await upsertSectionalCacheBatch(db, [
            {
              race_key: `${meetingDate}:R${r.race_no}`,
              race_date: meetingDate,
              race_no: r.race_no,
              distance: secParsed.distance ?? r.distance,
              median_first_sec: secParsed.median_first_sec,
              median_final_400m: secParsed.median_final_400m,
              median_last_200m: secParsed.median_last_200m,
              entries_json: JSON.stringify(secParsed.entries),
              fetched_at: nowIso,
            },
          ]);
          await markResultSectionalSynced(db, meetingDate, venue, r.race_no);
          sectionalsSynced.push(r.race_no);
        }
      } catch {
        // Will retry next tick
      }
    }
  }

  if (sectionalsSynced.length > 0) {
    const refreshedAdv = await getAdvancedProfiles(db);
    const activeBrands = Array.from(
      new Set(
        meeting.races.flatMap((rc) => rc.runners.map((u) => u.brand_code).filter((b) => /^[A-Z]\d{3}$/.test(b))),
      ),
    );
    await recomputeSectionalAggregates(db, activeBrands, refreshedAdv);
  }

  // Phase C: Self-clean legacy fake 2026-12-16 rows & catch up missed past archived meeting races
  if (maxResultFetches > 0 && resultsCaptured.length === 0 && resultCandidates.length === 0) {
    try {
      await db
        .prepare("DELETE FROM t2m_audit_ledger WHERE meeting_date = '2026-12-16' AND id <= 3")
        .run()
        .catch(() => {});
      const missed = await listIncompleteArchivedRaces(db, nowHkt.isoDate, 2);
      for (const m of missed) {
        let raceObj: RawRace;
        try {
          raceObj = JSON.parse(m.raw_race_json) as RawRace;
        } catch {
          continue;
        }
        const slashDate = isoToSlash(m.meeting_date);
        const url = `${HKJC_RESULTS_URL}?racedate=${slashDate}&Racecourse=${m.venue}&RaceNo=${m.race_no}`;
        const html = await fetchText(url);
        const parsed = parseLocalResultsHtml(html);
        if (!parsed.isOfficial) continue;
        const official: OfficialRaceResult = {
          meeting_date: m.meeting_date,
          venue: m.venue,
          race_no: m.race_no,
          race_name_zh: raceObj.race_name_zh || `第 ${m.race_no} 場`,
          surface: raceObj.surface || "Turf",
          rail_config: raceObj.rail_config || "A",
          distance: raceObj.distance || 1400,
          going_zh: raceObj.going_zh || "好地",
          race_class_zh: raceObj.class_zh || "",
          field_size: parsed.fieldSize,
          top4: parsed.top4,
          finishers: parsed.finishers,
          dividends: parsed.dividends,
          winner_draw: parsed.winnerDraw,
          winner_early_pos: parsed.winnerEarlyPos,
          top3_avg_draw_pct: parsed.top3AvgDrawPct,
          top3_avg_early_pct: parsed.top3AvgEarlyPct,
          sectional_synced: false,
          fetched_at: nowIso,
        };
        await upsertOfficialResult(db, official);
        const mLocks = await getPreRaceLocksForMeeting(db, m.meeting_date, m.venue);
        const lk = mLocks[m.race_no];
        let evalSrc: {
          has_pre_race_lock: boolean;
          banker_no: number | null;
          legs: number[];
          runners_eval?: Array<{ horse_no: number; p_model: number; p_public: number; p_final: number }>;
        };
        if (lk) {
          evalSrc = {
            has_pre_race_lock: true,
            banker_no: lk.banker_no,
            legs: lk.legs.map((x) => x.horse_no),
            runners_eval: lk.runners_eval,
          };
        } else {
          const tempRace: RawRace = {
            ...raceObj,
            runners: (raceObj.runners || []).map((u) => {
              const fin = parsed.finishers.find((f) => f.horse_no === u.horse_no);
              return fin?.win_odds ? { ...u, tote_odds: fin.win_odds } : { ...u };
            }),
          };
          const tmpEval = evaluateMeeting(
            {
              ...meeting,
              meeting_date: m.meeting_date,
              venue: m.venue,
              venue_zh: m.venue === "HV" ? "跑馬地" : "沙田",
              races: [tempRace],
            },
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
        const perf = evaluateRacePerformance(evalSrc, official);
        await upsertHistoricalPerformance(
          db,
          {
            meeting_date: m.meeting_date,
            venue: m.venue,
            race_no: m.race_no,
            surface: official.surface,
            rail_config: official.rail_config,
            distance: official.distance,
          },
          perf,
        );
        ledgerSettled += await autoSettleLedgerByRace(db, m.meeting_date, m.race_no, parsed.top4, parsed.dividends);
      }
    } catch {
      // Non-fatal catchup
    }
  }

  const updatedBias = await getEmpiricalTrackBiasStats(db, meetingDate, venue);
  return {
    meeting_date: meetingDate,
    venue,
    locked_races: lockedRaces,
    results_captured: resultsCaptured,
    sectionals_synced: sectionalsSynced,
    ledger_settled: ledgerSettled,
    empirical_bias: updatedBias,
  };
}

export function isStraightTurfRace(venue: string, surface: string, distance: number): boolean {
  return (venue || "").toUpperCase() === "ST" && (surface || "Turf") === "Turf" && Number(distance) === 1000;
}

export interface HistBiasRow {
  meeting_date: string;
  venue: string;
  surface: string;
  distance?: number | null;
  top3_avg_draw_pct: number | null;
  top3_avg_early_pct: number | null;
}

export function computeEmpiricalBiasFromResults(
  todayResults: OfficialRaceResult[],
  histRows: HistBiasRow[],
  meetingDate: string,
  venue: string,
  beforeRaceNo?: number,
): {
  Turf: {
    today_n: number;
    hist_n: number;
    raw_today_rail: number;
    raw_today_pace: number;
    raw_hist_rail: number;
    raw_hist_pace: number;
    theta_rail: number;
    theta_pace: number;
    note_zh: string;
    note_en: string;
  };
  Turf_Straight: {
    today_n: number;
    hist_n: number;
    raw_today_rail: number;
    raw_today_pace: number;
    raw_hist_rail: number;
    raw_hist_pace: number;
    theta_rail: number;
    theta_pace: number;
    note_zh: string;
    note_en: string;
  };
  AWT: {
    today_n: number;
    hist_n: number;
    raw_today_rail: number;
    raw_today_pace: number;
    raw_hist_rail: number;
    raw_hist_pace: number;
    theta_rail: number;
    theta_pace: number;
    note_zh: string;
    note_en: string;
  };
  total_today_finished: number;
  total_hist_archived: number;
} {
  const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
  const filteredToday = todayResults.filter(
    (r) =>
      r.meeting_date === meetingDate &&
      r.venue === venue &&
      r.top3_avg_draw_pct !== null &&
      (beforeRaceNo === undefined || r.race_no < beforeRaceNo),
  );
  const filteredHist = histRows.filter(
    (r) => r.meeting_date < meetingDate && r.top3_avg_draw_pct !== null,
  );

  const calcRaw = (arr: Array<{ top3_avg_draw_pct: number | null; top3_avg_early_pct: number | null }>) => {
    if (!arr.length) return { rail: 0, pace: 0 };
    const drawMean = arr.reduce((s, r) => s + Number(r.top3_avg_draw_pct ?? 0.5), 0) / arr.length;
    const earlyArr = arr.filter((r) => r.top3_avg_early_pct !== null);
    const earlyMean = earlyArr.length
      ? earlyArr.reduce((s, r) => s + Number(r.top3_avg_early_pct ?? 0.5), 0) / earlyArr.length
      : 0.5;
    return {
      rail: clamp((0.5 - drawMean) * 2.2, -1, 1),
      pace: clamp((0.5 - earlyMean) * 2.0, -1, 1),
    };
  };

  const buildBucket = (
    bucket: "Turf" | "Turf_Straight" | "AWT",
    labelZh: string,
    labelEn: string,
  ) => {
    const match = (s: string | undefined, dist: number | null | undefined) => {
      const surf = s || "Turf";
      const straight = isStraightTurfRace(venue, surf, Number(dist ?? 0));
      if (bucket === "AWT") return surf === "AWT";
      if (bucket === "Turf_Straight") return surf === "Turf" && straight;
      return surf === "Turf" && !straight;
    };
    const tArr = filteredToday.filter((r) => match(r.surface, r.distance));
    const hArr = filteredHist.filter((r) => match(r.surface, r.distance));
    const tRaw = calcRaw(tArr);
    const hRaw = calcRaw(hArr);
    const nT = tArr.length;
    const nH = hArr.length;
    const tRail = clamp(tRaw.rail * (nT / (nT + 6)), -0.45, 0.45);
    const tPace = clamp(tRaw.pace * (nT / (nT + 6)), -0.45, 0.45);
    const hRail = clamp(hRaw.rail * (nH / (nH + 20)), -0.25, 0.25);
    const hPace = clamp(hRaw.pace * (nH / (nH + 20)), -0.25, 0.25);
    const rail = roundTo(clamp(tRail + hRail, -0.55, 0.55), 3);
    const pace = roundTo(clamp(tPace + hPace, -0.55, 0.55), 3);
    return {
      today_n: nT,
      hist_n: nH,
      raw_today_rail: roundTo(tRaw.rail, 3),
      raw_today_pace: roundTo(tRaw.pace, 3),
      raw_hist_rail: roundTo(hRaw.rail, 3),
      raw_hist_pace: roundTo(hRaw.pace, 3),
      theta_rail: rail,
      theta_pace: pace,
      note_zh:
        nT === 0 && nH === 0
          ? `${labelZh} 尚無完場樣本，暫以中性基準運作`
          : `${labelZh} 實測偏差（今日 ${nT} 場 · 歷史 ${nH} 場）：內外欄 ${rail >= 0 ? "+" : ""}${rail.toFixed(2)} · 步速 ${pace >= 0 ? "+" : ""}${pace.toFixed(2)}`,
      note_en:
        nT === 0 && nH === 0
          ? `${labelEn}: no finished sample yet`
          : `${labelEn} empirical (today ${nT} · hist ${nH}): rail ${rail >= 0 ? "+" : ""}${rail.toFixed(2)} · pace ${pace >= 0 ? "+" : ""}${pace.toFixed(2)}`,
    };
  };

  return {
    Turf: buildBucket("Turf", "草地(轉彎)", "Turf (Bend)"),
    Turf_Straight: buildBucket("Turf_Straight", "草地(直路1000m)", "Turf (Straight 1000m)"),
    AWT: buildBucket("AWT", "泥地 AWT", "AWT"),
    total_today_finished: filteredToday.length,
    total_hist_archived: filteredHist.length,
  };
}

export function computeIntradayFormSummary(
  finishedResults: OfficialRaceResult[],
  beforeRaceNo?: number,
): {
  finished_races: number;
  jockeys: Record<
    string,
    {
      name: string;
      rides: number;
      wins: number;
      seconds: number;
      thirds: number;
      fourths: number;
      actual_score: number;
      expected_score: number;
      surplus: number;
      form_pts: number;
    }
  >;
  trainers: Record<
    string,
    {
      name: string;
      rides: number;
      wins: number;
      seconds: number;
      thirds: number;
      fourths: number;
      actual_score: number;
      expected_score: number;
      surplus: number;
      form_pts: number;
    }
  >;
  top_jockeys: Array<{
    name: string;
    rides: number;
    wins: number;
    seconds: number;
    thirds: number;
    fourths: number;
    actual_score: number;
    expected_score: number;
    surplus: number;
    form_pts: number;
  }>;
  top_trainers: Array<{
    name: string;
    rides: number;
    wins: number;
    seconds: number;
    thirds: number;
    fourths: number;
    actual_score: number;
    expected_score: number;
    surplus: number;
    form_pts: number;
  }>;
  note_zh: string;
  note_en: string;
} {
  const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
  const eligible = finishedResults.filter(
    (r) => beforeRaceNo === undefined || r.race_no < beforeRaceNo,
  );
  type Acc = {
    name: string;
    rides: number;
    wins: number;
    seconds: number;
    thirds: number;
    fourths: number;
    actual_score: number;
    expected_score: number;
  };
  const jAcc: Record<string, Acc> = {};
  const tAcc: Record<string, Acc> = {};

  const touch = (map: Record<string, Acc>, name: string): Acc => {
    if (!map[name]) {
      map[name] = { name, rides: 0, wins: 0, seconds: 0, thirds: 0, fourths: 0, actual_score: 0, expected_score: 0 };
    }
    return map[name];
  };

  for (const res of eligible) {
    const valid = res.finishers.filter((f) => f.pos !== null && f.pos >= 1);
    if (!valid.length) continue;
    const invArr = valid.map((f) => (f.win_odds && f.win_odds > 1.0 ? 1 / f.win_odds : 0));
    const invSum = invArr.reduce((a, b) => a + b, 0);
    const fallbackP = 1 / Math.max(valid.length, 1);

    for (let i = 0; i < valid.length; i++) {
      const f = valid[i];
      const pos = f.pos as number;
      const pWin = invSum > 0 && invArr[i] > 0 ? invArr[i] / invSum : fallbackP;
      const actual = pos === 1 ? 1.0 : pos === 2 ? 0.45 : pos === 3 ? 0.25 : pos === 4 ? 0.1 : 0.0;
      const expected = pWin * 1.8;

      const jName = (f.jockey_zh || "").trim();
      if (jName) {
        const a = touch(jAcc, jName);
        a.rides++;
        if (pos === 1) a.wins++;
        else if (pos === 2) a.seconds++;
        else if (pos === 3) a.thirds++;
        else if (pos === 4) a.fourths++;
        a.actual_score += actual;
        a.expected_score += expected;
      }

      const tName = (f.trainer_zh || "").trim();
      if (tName) {
        const a = touch(tAcc, tName);
        a.rides++;
        if (pos === 1) a.wins++;
        else if (pos === 2) a.seconds++;
        else if (pos === 3) a.thirds++;
        else if (pos === 4) a.fourths++;
        a.actual_score += actual;
        a.expected_score += expected;
      }
    }
  }

  const finalize = (map: Record<string, Acc>, mult: number, cap: number) => {
    const out: Record<string, Acc & { surplus: number; form_pts: number }> = {};
    for (const [k, a] of Object.entries(map)) {
      const surplus = a.actual_score - a.expected_score;
      const pts = clamp((surplus / (a.rides + 5)) * mult, -cap, cap);
      out[k] = {
        ...a,
        actual_score: roundTo(a.actual_score, 3),
        expected_score: roundTo(a.expected_score, 3),
        surplus: roundTo(surplus, 3),
        form_pts: roundTo(pts, 2),
      };
    }
    return out;
  };

  const jockeys = finalize(jAcc, 4.5, 1.2);
  const trainers = finalize(tAcc, 5.2, 1.5);

  const pickTop = (map: typeof jockeys) =>
    Object.values(map)
      .filter((s) => s.rides >= 1 && (Math.abs(s.form_pts) >= 0.15 || s.wins > 0))
      .sort((a, b) => b.form_pts - a.form_pts || b.wins - a.wins)
      .slice(0, 4);

  const topJockeys = pickTop(jockeys);
  const topTrainers = pickTop(trainers);
  const fmtList = (arr: typeof topJockeys) =>
    arr
      .slice(0, 2)
      .map((s) => `${s.name} ${s.form_pts >= 0 ? "+" : ""}${s.form_pts.toFixed(2)}`)
      .join(" · ");

  const noteZh =
    eligible.length === 0
      ? "尚無當日完場賽果，騎練手風暫為 0.00"
      : `今日手風（已完成 ${eligible.length} 場）：騎師 ${fmtList(topJockeys) || "平穩"} · 練馬師 ${fmtList(topTrainers) || "平穩"}`;
  const noteEn =
    eligible.length === 0
      ? "No finished races yet (neutral O/E form)"
      : `Intraday O/E (${eligible.length} races): J ${fmtList(topJockeys) || "flat"} · T ${fmtList(topTrainers) || "flat"}`;

  return {
    finished_races: eligible.length,
    jockeys,
    trainers,
    top_jockeys: topJockeys,
    top_trainers: topTrainers,
    note_zh: noteZh,
    note_en: noteEn,
  };
}

export async function fetchOfficialResultForRace(
  meetingDate: string,
  venue: string,
  race: RawRace,
): Promise<OfficialRaceResult | null> {
  try {
    const slashDate = meetingDate.replace(/-/g, "/");
    const url = `${HKJC_RESULTS_URL}?racedate=${slashDate}&Racecourse=${venue}&RaceNo=${race.race_no}`;
    const res = await fetch(url, {
      headers: {
        "User-Agent": USER_AGENT,
        "Accept-Language": "zh-HK,zh;q=0.9,en;q=0.8",
      },
    });
    if (!res.ok) return null;
    const html = await res.text();
    const parsed = parseLocalResultsHtml(html);
    if (!parsed.isOfficial) return null;
    return {
      meeting_date: meetingDate,
      venue,
      race_no: race.race_no,
      race_name_zh: race.race_name_zh,
      surface: race.surface,
      rail_config: race.rail_config,
      distance: race.distance,
      going_zh: race.going_zh ?? "",
      race_class_zh: race.class_zh,
      field_size: parsed.fieldSize,
      top4: parsed.top4,
      finishers: parsed.finishers,
      dividends: parsed.dividends,
      winner_draw: parsed.winnerDraw,
      winner_early_pos: parsed.winnerEarlyPos,
      top3_avg_draw_pct: parsed.top3AvgDrawPct,
      top3_avg_early_pct: parsed.top3AvgEarlyPct,
      sectional_synced: false,
      fetched_at: new Date().toISOString(),
    };
  } catch {
    return null;
  }
}
