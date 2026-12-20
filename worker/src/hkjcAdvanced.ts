import {
  getAdvancedProfiles,
  getSectionalCacheEntries,
  getSectionalCacheKeys,
  getSyncMeta,
  HorseAdvancedRow,
  SectionalCacheRow,
  setSyncMeta,
  updateHorseBarrierTrialsBatch,
  updateHorseSectionalAggregatesBatch,
  upsertHorseProfilesBatch,
  upsertSectionalCacheBatch,
} from "./d1Storage";
import { AdvancedCoverage, AdvancedProfile, D1Database, RawMeeting } from "./types";

const HKJC_HORSE_URL = "https://racing.hkjc.com/zh-hk/local/information/horse?horseno=";
const HKJC_SECTIONAL_URL = "https://racing.hkjc.com/zh-hk/local/information/displaysectionaltime";
const HKJC_BT_URL = "https://racing.hkjc.com/zh-hk/local/information/btresult";

const USER_AGENT =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";

const HORSE_TTL_MS = 36 * 3600 * 1000;
const BT_TTL_MS = 18 * 3600 * 1000;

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

function roundTo(v: number, digits = 3): number {
  const f = Math.pow(10, digits);
  return Math.round(v * f) / f;
}

function median(nums: number[]): number | null {
  if (!nums.length) return null;
  const s = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 === 0 ? roundTo((s[mid - 1] + s[mid]) / 2, 3) : roundTo(s[mid], 3);
}

function avg(nums: number[]): number | null {
  if (!nums.length) return null;
  return roundTo(nums.reduce((a, b) => a + b, 0) / nums.length, 3);
}

async function fetchText(url: string): Promise<string> {
  const resp = await fetch(url, {
    headers: {
      "User-Agent": USER_AGENT,
      Accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.8",
    },
  });
  if (!resp.ok) {
    throw new Error(`HTTP ${resp.status} fetching ${url}`);
  }
  return resp.text();
}

async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  fn: (item: T, idx: number) => Promise<R>,
): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (true) {
      const i = next++;
      if (i >= items.length) break;
      out[i] = await fn(items[i], i);
    }
  });
  await Promise.all(workers);
  return out;
}

export interface RecentRaceRef {
  date: string; // YYYY-MM-DD
  race_no: number;
  dist: number;
}

export interface ParsedHorseHistory {
  brand_code: string;
  runs_parsed: number;
  true_running_style: string | null;
  avg_early_pos_pct: number | null;
  avg_mid_pos_pct: number | null;
  avg_finish_gain: number | null;
  recent_running_positions: string;
  recent_races: RecentRaceRef[];
}

export function parseHorseHistoryHtml(brandCode: string, html: string): ParsedHorseHistory {
  const tableMatches = html.match(/<table[^>]*>[\s\S]*?<\/table>/gi) || [];
  let targetTable = "";
  for (const tb of tableMatches) {
    if (tb.includes("沿途") && tb.includes("走位") && tb.includes("完成")) {
      targetTable = tb;
      break;
    }
  }
  if (!targetTable) {
    return {
      brand_code: brandCode,
      runs_parsed: 0,
      true_running_style: null,
      avg_early_pos_pct: null,
      avg_mid_pos_pct: null,
      avg_finish_gain: null,
      recent_running_positions: "",
      recent_races: [],
    };
  }

  const rows = targetTable.match(/<tr[^>]*>[\s\S]*?<\/tr>/gi) || [];
  const earlyPcts: number[] = [];
  const midPcts: number[] = [];
  const gains: number[] = [];
  const posStrings: string[] = [];
  const recentRaces: RecentRaceRef[] = [];
  const seenKeys = new Set<string>();
  let runsParsed = 0;

  for (const row of rows) {
    const rawCells = row.match(/<td[^>]*>[\s\S]*?<\/td>/gi) || [];
    if (rawCells.length < 15) continue;
    const cells = rawCells.map(stripTags);
    const dist = parseInt(cells[4].replace(/,/g, ""), 10) || 0;
    const posNums = (cells[14].match(/\d+/g) || []).map((n) => parseInt(n, 10)).filter((n) => n >= 1 && n <= 16);

    // Extract official localresults link for sectional time lookup
    const linkMatch = rawCells[0].match(
      /localresults\?racedate=(\d{4})\/(\d{2})\/(\d{2})[^"]*?RaceNo=(\d+)/i,
    );
    if (linkMatch && recentRaces.length < 3) {
      const isoDate = `${linkMatch[1]}-${linkMatch[2]}-${linkMatch[3]}`;
      const rno = parseInt(linkMatch[4], 10);
      const key = `${isoDate}:R${rno}`;
      if (!seenKeys.has(key) && Number.isFinite(rno) && rno >= 1) {
        seenKeys.add(key);
        recentRaces.push({ date: isoDate, race_no: rno, dist });
      }
    }

    if (posNums.length >= 2) {
      runsParsed++;
      if (runsParsed <= 5) {
        const maxPos = Math.max(...posNums);
        const fieldEst = Math.min(14, Math.max(12, maxPos));
        const denom = Math.max(fieldEst - 1, 1);
        const first = posNums[0];
        const mid = posNums[Math.floor((posNums.length - 1) / 2)];
        const last = posNums[posNums.length - 1];
        earlyPcts.push((first - 1) / denom);
        midPcts.push((mid - 1) / denom);
        gains.push(first - last);
      }
      if (posStrings.length < 3) {
        posStrings.push(posNums.join("-"));
      }
    }

    if (runsParsed >= 6 && recentRaces.length >= 3) break;
  }

  const avgEarly = avg(earlyPcts);
  const avgMid = avg(midPcts);
  const avgGain = avg(gains);
  let style: string | null = null;
  if (avgEarly !== null) {
    if (avgEarly <= 0.16) style = "SPD";
    else if (avgEarly <= 0.30) style = "OP";
    else if (avgEarly <= 0.45) style = "EP";
    else if (avgEarly <= 0.62) style = "PCK";
    else if (avgEarly <= 0.80) style = "LP";
    else style = "C";
  }

  return {
    brand_code: brandCode,
    runs_parsed: runsParsed,
    true_running_style: style,
    avg_early_pos_pct: avgEarly,
    avg_mid_pos_pct: avgMid,
    avg_finish_gain: avgGain,
    recent_running_positions: posStrings.join(" | "),
    recent_races: recentRaces,
  };
}

export interface SectionalEntry {
  first_sec: number | null;
  final_400m: number | null;
  penult_200m: number | null;
  last_200m: number | null;
  fatigue_200m: number | null;
  early_vs_field: number | null;
  closing_400m_vs_field: number | null;
}

export interface ParsedSectionalRace {
  hasData: boolean;
  distance: number | null;
  median_first_sec: number | null;
  median_final_400m: number | null;
  median_last_200m: number | null;
  entries: Record<string, SectionalEntry>;
}

export function parseSectionalTimeHtml(html: string): ParsedSectionalRace {
  const tableMatches = html.match(/<table[^>]*>[\s\S]*?<\/table>/gi) || [];
  let targetTable = "";
  for (const tb of tableMatches) {
    if (tb.includes("過終點")) {
      targetTable = tb;
      break;
    }
  }
  if (!targetTable) {
    return {
      hasData: false,
      distance: null,
      median_first_sec: null,
      median_final_400m: null,
      median_last_200m: null,
      entries: {},
    };
  }

  const distMatch = html.match(/(\d{4})米/);
  const distance = distMatch ? parseInt(distMatch[1], 10) : null;

  const rows = targetTable.match(/<tr[^>]*>[\s\S]*?<\/tr>/gi) || [];
  const rawEntries: Record<string, SectionalEntry> = {};
  const firstSecs: number[] = [];
  const final400s: number[] = [];
  const last200s: number[] = [];

  for (const row of rows) {
    const rawCells = row.match(/<td[^>]*>[\s\S]*?<\/td>/gi) || [];
    if (rawCells.length < 6) continue;
    const cells = rawCells.map(stripTags);
    const brandMatch = cells[2].match(/\(([A-Z]\d{3})\)/);
    if (!brandMatch) continue;
    const brand = brandMatch[1];

    const secCells = cells
      .slice(3, cells.length - 1)
      .filter((c) => /\d{2}\.\d{2}/.test(c));
    if (!secCells.length) continue;

    const firstMatches = secCells[0].match(/\d{2}\.\d{2}/g);
    const firstSec = firstMatches && firstMatches.length ? parseFloat(firstMatches[0]) : null;

    const lastMatches = secCells[secCells.length - 1].match(/\d{2}\.\d{2}/g) || [];
    let final400m: number | null = null;
    let penult200m: number | null = null;
    let last200m: number | null = null;
    let fatigue200m: number | null = null;
    if (lastMatches.length >= 3) {
      final400m = parseFloat(lastMatches[0]);
      penult200m = parseFloat(lastMatches[1]);
      last200m = parseFloat(lastMatches[2]);
      fatigue200m = roundTo(last200m - penult200m, 3);
    } else if (lastMatches.length >= 1) {
      final400m = parseFloat(lastMatches[0]);
    }

    if (firstSec !== null && firstSec >= 10 && firstSec <= 40) firstSecs.push(firstSec);
    if (final400m !== null && final400m >= 19 && final400m <= 30) final400s.push(final400m);
    if (last200m !== null && last200m >= 9.5 && last200m <= 16) last200s.push(last200m);

    rawEntries[brand] = {
      first_sec: firstSec,
      final_400m: final400m,
      penult_200m: penult200m,
      last_200m: last200m,
      fatigue_200m: fatigue200m,
      early_vs_field: null,
      closing_400m_vs_field: null,
    };
  }

  const medFirst = median(firstSecs);
  const medFinal = median(final400s);
  const medLast200 = median(last200s);

  for (const e of Object.values(rawEntries)) {
    if (medFirst !== null && e.first_sec !== null && e.first_sec >= 10 && e.first_sec <= 40) {
      e.early_vs_field = roundTo(medFirst - e.first_sec, 3);
    }
    if (medFinal !== null && e.final_400m !== null && e.final_400m >= 19 && e.final_400m <= 30) {
      e.closing_400m_vs_field = roundTo(medFinal - e.final_400m, 3);
    }
  }

  return {
    hasData: Object.keys(rawEntries).length > 0,
    distance,
    median_first_sec: medFirst,
    median_final_400m: medFinal,
    median_last_200m: medLast200,
    entries: rawEntries,
  };
}

export interface ParsedBarrierTrial {
  brand_code: string;
  bt_date: string | null;
  bt_pos: string | null;
  bt_time: string | null;
  bt_comment_zh: string | null;
}

export function parseBarrierTrialsHtml(html: string): Record<string, ParsedBarrierTrial> {
  const dateMatch = html.match(/(\d{2}\/\d{2}\/\d{4})/);
  const defaultDate = dateMatch
    ? (() => {
        const [d, m, y] = dateMatch[1].split("/");
        return `${y}-${m}-${d}`;
      })()
    : null;

  const out: Record<string, ParsedBarrierTrial> = {};
  const tables = html.match(/<table[^>]*>[\s\S]*?<\/table>/gi) || [];
  for (const tb of tables) {
    if (!tb.includes("沿途走勢評述") && !(tb.includes("沿途") && tb.includes("走位"))) continue;
    const rows = tb.match(/<tr[^>]*>[\s\S]*?<\/tr>/gi) || [];
    for (const row of rows) {
      const rawCells = row.match(/<td[^>]*>[\s\S]*?<\/td>/gi) || [];
      if (rawCells.length < 9) continue;
      const cells = rawCells.map(stripTags);
      const brandMatch = cells[0].match(/\(([A-Z]\d{3})\)/);
      if (!brandMatch) continue;
      const brand = brandMatch[1];
      if (out[brand]) continue; // keep first (latest) trial on page
      const btPos = (cells[6] || "").replace(/\s+/g, "-").trim() || null;
      const btTime = (cells[7] || "").trim() || null;
      const btComment = (cells[9] || cells[cells.length - 1] || "").trim() || null;
      out[brand] = {
        brand_code: brand,
        bt_date: defaultDate,
        bt_pos: btPos,
        bt_time: btTime,
        bt_comment_zh: btComment,
      };
    }
  }
  return out;
}

function isoToHkjcSlash(isoDate: string): string {
  const [y, m, d] = isoDate.split("-");
  return `${d}/${m}/${y}`;
}

function computeCoverage(meeting: RawMeeting, advMap: Record<string, HorseAdvancedRow>): AdvancedCoverage {
  let total = 0;
  let hist = 0;
  let sec = 0;
  let bt = 0;
  for (const race of meeting.races) {
    for (const r of race.runners) {
      total++;
      const ap = advMap[r.brand_code];
      if (!ap) continue;
      if (ap.runs_parsed > 0) hist++;
      if (ap.sectional_runs_count > 0) sec++;
      if (ap.bt_comment_zh || ap.bt_time) bt++;
    }
  }
  return {
    total_runners: total,
    history_parsed: hist,
    sectional_synced: sec,
    barrier_trials_matched: bt,
  };
}

function toAdvancedProfile(row: HorseAdvancedRow): AdvancedProfile {
  const dataSource: AdvancedProfile["data_source"] =
    row.sectional_runs_count > 0
      ? "HKJC_SECTIONAL"
      : row.runs_parsed > 0
      ? "HKJC_HISTORY"
      : "ESTIMATED";
  return {
    data_source: dataSource,
    runs_parsed: row.runs_parsed,
    sectional_runs: row.sectional_runs_count,
    avg_early_pos_pct: row.avg_early_pos_pct,
    avg_mid_pos_pct: row.avg_mid_pos_pct,
    avg_finish_gain: row.avg_finish_gain,
    recent_running_positions: row.recent_running_positions || "",
    avg_early_400m_vs_field: row.avg_early_400m_vs_field,
    avg_final_400m_s: row.avg_final_400m_s,
    avg_final_400m_vs_field: row.avg_final_400m_vs_field,
    avg_last_200m_s: row.avg_last_200m_s,
    avg_last_200m_fatigue: row.avg_last_200m_fatigue,
    bt_date: row.bt_date,
    bt_pos: row.bt_pos,
    bt_time: row.bt_time,
    bt_comment_zh: row.bt_comment_zh,
  };
}

export function attachAdvancedProfiles(
  meeting: RawMeeting,
  advMap: Record<string, HorseAdvancedRow>,
): AdvancedCoverage {
  const cov = computeCoverage(meeting, advMap);
  for (const race of meeting.races) {
    for (const r of race.runners) {
      const row = advMap[r.brand_code];
      if (!row) {
        r.style_source = "ESTIMATED";
        continue;
      }
      const ap = toAdvancedProfile(row);
      r.advanced_profile = ap;
      if (row.runs_parsed > 0 && row.true_running_style) {
        r.running_style = row.true_running_style;
        r.style_source = "HKJC_HISTORY";
      } else {
        r.style_source = "ESTIMATED";
      }
      if (row.avg_last_200m_s !== null && row.avg_last_200m_s > 0) {
        r.last_200m_split = row.avg_last_200m_s;
      }
      if (row.avg_last_200m_fatigue !== null) {
        r.last_200m_fatigue = row.avg_last_200m_fatigue;
      }
      const partsZh: string[] = [];
      if (ap.recent_running_positions) {
        partsZh.push(`實測沿途走位: ${ap.recent_running_positions}`);
      }
      if (ap.avg_final_400m_s !== null) {
        const vsTxt =
          ap.avg_final_400m_vs_field !== null
            ? `（vs同場 ${ap.avg_final_400m_vs_field >= 0 ? "+" : ""}${ap.avg_final_400m_vs_field.toFixed(2)}s）`
            : "";
        partsZh.push(`均末段400m ${ap.avg_final_400m_s.toFixed(2)}s${vsTxt}`);
      }
      if (ap.bt_comment_zh) {
        partsZh.push(`試閘(${ap.bt_date || "近期"}): ${ap.bt_comment_zh}`);
      }
      if (partsZh.length > 0) {
        r.spatial_incident_note_zh = partsZh.join(" · ");
      }
    }
  }
  meeting.advanced_coverage = cov;
  meeting.source_status.hkjc_advanced_sectionals = {
    status: cov.sectional_synced > 0 ? "Live" : cov.history_parsed > 0 ? "Partial" : "Pending",
    detail_zh:
      cov.history_parsed > 0
        ? `實測走位 ${cov.history_parsed}/${cov.total_runners} 匹 · 400m/200m 分段 ${cov.sectional_synced}/${cov.total_runners} 匹 · 試閘匹配 ${cov.barrier_trials_matched} 匹`
        : "背景 Cron 排隊抓取 HKJC 馬匹沿途走位、400m/200m 分段及試閘評述中",
    detail_en:
      cov.history_parsed > 0
        ? `Running Pos ${cov.history_parsed}/${cov.total_runners} · 400m/200m Sectionals ${cov.sectional_synced}/${cov.total_runners} · Barrier Trials ${cov.barrier_trials_matched}`
        : "Queued for background Cron ingestion of HKJC running positions, sectionals & barrier trials",
  };
  return cov;
}

export async function recomputeSectionalAggregates(
  db: D1Database,
  activeBrands: string[],
  advMap: Record<string, HorseAdvancedRow>,
): Promise<number> {
  const neededKeysSet = new Set<string>();
  const racesByBrand: Record<string, RecentRaceRef[]> = {};

  for (const bc of activeBrands) {
    const row = advMap[bc];
    if (!row?.recent_races_json) continue;
    try {
      const refs = JSON.parse(row.recent_races_json) as RecentRaceRef[];
      racesByBrand[bc] = refs;
      for (const rf of refs) {
        neededKeysSet.add(`${rf.date}:R${rf.race_no}`);
      }
    } catch {
      // ignore invalid json
    }
  }

  const cacheMap = await getSectionalCacheEntries(db, Array.from(neededKeysSet));
  const updates: Array<{
    brand_code: string;
    avg_early_400m_vs_field: number | null;
    avg_final_400m_s: number | null;
    avg_final_400m_vs_field: number | null;
    avg_last_200m_s: number | null;
    avg_last_200m_fatigue: number | null;
    sectional_runs_count: number;
  }> = [];

  for (const bc of activeBrands) {
    const refs = racesByBrand[bc] || [];
    const earlyVs: number[] = [];
    const final400s: number[] = [];
    const final400Vs: number[] = [];
    const last200s: number[] = [];
    const fatigues: number[] = [];

    for (const rf of refs) {
      const cacheRow = cacheMap[`${rf.date}:R${rf.race_no}`];
      if (!cacheRow) continue;
      let entries: Record<string, SectionalEntry> = {};
      try {
        entries = JSON.parse(cacheRow.entries_json) as Record<string, SectionalEntry>;
      } catch {
        continue;
      }
      const e = entries[bc];
      if (!e) continue;
      if (e.early_vs_field !== null) earlyVs.push(e.early_vs_field);
      if (e.final_400m !== null) final400s.push(e.final_400m);
      if (e.closing_400m_vs_field !== null) final400Vs.push(e.closing_400m_vs_field);
      if (e.last_200m !== null) last200s.push(e.last_200m);
      if (e.fatigue_200m !== null) fatigues.push(e.fatigue_200m);
    }

    if (final400s.length > 0 || earlyVs.length > 0) {
      updates.push({
        brand_code: bc,
        avg_early_400m_vs_field: avg(earlyVs),
        avg_final_400m_s: avg(final400s),
        avg_final_400m_vs_field: avg(final400Vs),
        avg_last_200m_s: avg(last200s),
        avg_last_200m_fatigue: avg(fatigues),
        sectional_runs_count: Math.max(final400s.length, earlyVs.length),
      });
    }
  }

  await updateHorseSectionalAggregatesBatch(db, updates);
  return updates.length;
}

export async function syncAdvancedBatch(
  db: D1Database,
  meeting: RawMeeting,
  maxFetches = 16,
): Promise<{
  phase: "horses" | "sectionals" | "barrier_trials" | "complete";
  fetched: number;
  remaining: number;
  coverage: AdvancedCoverage;
}> {
  const brandMeta = new Map<string, string>();
  for (const race of meeting.races) {
    for (const r of race.runners) {
      const bc = (r.brand_code || "").trim().toUpperCase();
      if (/^[A-Z]\d{3}$/.test(bc) && !brandMeta.has(bc)) {
        brandMeta.set(bc, r.horse_name_zh || r.horse_name || bc);
      }
    }
  }
  const activeBrands = Array.from(brandMeta.keys());
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();

  const [advMap, cachedRaceKeys] = await Promise.all([
    getAdvancedProfiles(db),
    getSectionalCacheKeys(db),
  ]);

  // Phase 1: Missing or stale horse history profiles
  const missingHorses = activeBrands.filter((bc) => {
    const row = advMap[bc];
    if (!row) return true;
    const age = nowMs - Date.parse(row.updated_at || "1970-01-01T00:00:00Z");
    return !Number.isFinite(age) || age > HORSE_TTL_MS;
  });

  if (missingHorses.length > 0) {
    const batch = missingHorses.slice(0, maxFetches);
    const parsedRows = await mapWithConcurrency(batch, 4, async (bc) => {
      try {
        const html = await fetchText(`${HKJC_HORSE_URL}${bc}`);
        const parsed = parseHorseHistoryHtml(bc, html);
        return {
          brand_code: bc,
          horse_name_zh: brandMeta.get(bc) ?? null,
          runs_parsed: parsed.runs_parsed,
          true_running_style: parsed.true_running_style,
          avg_early_pos_pct: parsed.avg_early_pos_pct,
          avg_mid_pos_pct: parsed.avg_mid_pos_pct,
          avg_finish_gain: parsed.avg_finish_gain,
          recent_running_positions: parsed.recent_running_positions,
          recent_races_json: JSON.stringify(parsed.recent_races),
          updated_at: nowIso,
        };
      } catch {
        return {
          brand_code: bc,
          horse_name_zh: brandMeta.get(bc) ?? null,
          runs_parsed: 0,
          true_running_style: null,
          avg_early_pos_pct: null,
          avg_mid_pos_pct: null,
          avg_finish_gain: null,
          recent_running_positions: "",
          recent_races_json: "[]",
          updated_at: nowIso,
        };
      }
    });
    await upsertHorseProfilesBatch(db, parsedRows);
    const updatedMap = await getAdvancedProfiles(db);
    // Refresh sectional aggregates if any races already exist in cache
    await recomputeSectionalAggregates(db, activeBrands, updatedMap);
    const finalMap = await getAdvancedProfiles(db);
    return {
      phase: "horses",
      fetched: batch.length,
      remaining: Math.max(0, missingHorses.length - batch.length),
      coverage: computeCoverage(meeting, finalMap),
    };
  }

  // Phase 2: Missing sectional races (tier 0 = latest start per horse first)
  const missingRaceMap = new Map<string, RecentRaceRef>();
  for (let tier = 0; tier < 3; tier++) {
    for (const bc of activeBrands) {
      const row = advMap[bc];
      if (!row?.recent_races_json) continue;
      let refs: RecentRaceRef[] = [];
      try {
        refs = JSON.parse(row.recent_races_json) as RecentRaceRef[];
      } catch {
        continue;
      }
      const rf = refs[tier];
      if (!rf) continue;
      const key = `${rf.date}:R${rf.race_no}`;
      if (!cachedRaceKeys.has(key) && !missingRaceMap.has(key)) {
        missingRaceMap.set(key, rf);
      }
    }
  }
  const missingRaces = Array.from(missingRaceMap.entries());
  if (missingRaces.length > 0) {
    const batch = missingRaces.slice(0, maxFetches);
    const cacheRows: SectionalCacheRow[] = await mapWithConcurrency(
      batch,
      4,
      async ([raceKey, rf]) => {
        const slashDate = isoToHkjcSlash(rf.date);
        const url = `${HKJC_SECTIONAL_URL}?racedate=${slashDate}&RaceNo=${rf.race_no}`;
        try {
          const html = await fetchText(url);
          const parsed = parseSectionalTimeHtml(html);
          return {
            race_key: raceKey,
            race_date: rf.date,
            race_no: rf.race_no,
            distance: parsed.distance ?? (rf.dist || null),
            median_first_sec: parsed.median_first_sec,
            median_final_400m: parsed.median_final_400m,
            median_last_200m: parsed.median_last_200m,
            entries_json: JSON.stringify(parsed.entries),
            fetched_at: nowIso,
          };
        } catch {
          return {
            race_key: raceKey,
            race_date: rf.date,
            race_no: rf.race_no,
            distance: rf.dist || null,
            median_first_sec: null,
            median_final_400m: null,
            median_last_200m: null,
            entries_json: "{}",
            fetched_at: nowIso,
          };
        }
      },
    );
    await upsertSectionalCacheBatch(db, cacheRows);
    await recomputeSectionalAggregates(db, activeBrands, advMap);
    const finalMap = await getAdvancedProfiles(db);
    return {
      phase: "sectionals",
      fetched: batch.length,
      remaining: Math.max(0, missingRaces.length - batch.length),
      coverage: computeCoverage(meeting, finalMap),
    };
  }

  // Phase 3: Official barrier trials page (1 subrequest)
  const btLastSync = await getSyncMeta(db, "bt_last_sync");
  const btAge = btLastSync ? nowMs - Date.parse(btLastSync) : Infinity;
  if (!Number.isFinite(btAge) || btAge > BT_TTL_MS) {
    try {
      const html = await fetchText(HKJC_BT_URL);
      const btMap = parseBarrierTrialsHtml(html);
      const activeSet = new Set(activeBrands);
      const matches = Object.values(btMap).filter((b) => activeSet.has(b.brand_code));
      await updateHorseBarrierTrialsBatch(db, matches);
      await setSyncMeta(db, "bt_last_sync", nowIso);
      const finalMap = await getAdvancedProfiles(db);
      return {
        phase: "barrier_trials",
        fetched: matches.length,
        remaining: 0,
        coverage: computeCoverage(meeting, finalMap),
      };
    } catch {
      await setSyncMeta(db, "bt_last_sync", nowIso);
    }
  }

  await recomputeSectionalAggregates(db, activeBrands, advMap);
  const finalMap = await getAdvancedProfiles(db);
  return {
    phase: "complete",
    fetched: 0,
    remaining: 0,
    coverage: computeCoverage(meeting, finalMap),
  };
}
