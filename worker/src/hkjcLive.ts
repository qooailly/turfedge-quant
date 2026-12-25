import { PoolSchedule, RawMeeting, RawRace, RawRunner } from "./types";

const HKJC_GRAPHQL_URL = "https://info.cld.hkjc.com/graphql/base/";
const HKJC_RACECARD_ZH_URL = "https://racing.hkjc.com/zh-hk/local/information/racecard";
const HKO_WEATHER_URL =
  "https://data.weather.gov.hk/weatherAPI/opendata/weather.php?dataType=rhrread&lang=tc";
const HKO_WIND_CSV_URL =
  "https://data.weather.gov.hk/weatherAPI/hko_data/regional-weather/latest_10min_wind_uc.csv";

const USER_AGENT =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";

const HORSE_ODDS_QUERY = `
query racing($date: String, $venueCode: String, $oddsTypes: [OddsType], $raceNo: Int) {
  raceMeetings(date: $date, venueCode: $venueCode) {
    pmPools(oddsTypes: $oddsTypes, raceNo: $raceNo) {
      id
      status
      sellStatus
      oddsType
      lastUpdateTime
      guarantee
      minTicketCost
      name_en
      name_ch
      leg {
        number
        races
      }
      cWinSelections {
        composite
        name_ch
        name_en
        starters
      }
      oddsNodes {
        combString
        oddsValue
        hotFavourite
        oddsDropValue
        bankerOdds {
          combString
          oddsValue
        }
      }
    }
  }
}`;

const TOP_JOCKEYS: Record<string, number> = {
  "Z Purton": 1.35, "潘頓": 1.35,
  "H Bowman": 0.95, "布文": 0.95,
  "J McDonald": 1.30, "麥道朗": 1.30,
  "K Teetan": 0.65, "田泰安": 0.65,
  "C Y Ho": 0.60, "何澤堯": 0.60,
  "A Atzeni": 0.50, "艾兆禮": 0.50,
  "B Avdulla": 0.45, "艾道拿": 0.45,
  "L Ferraris": 0.35, "霍宏聲": 0.35,
  "M Chadwick": 0.35, "蔡明紹": 0.35,
  "A Badel": 0.35, "巴度": 0.35,
  "D B McMonagle": 0.40, "麥文堅": 0.40,
};

const TOP_TRAINERS: Record<string, number> = {
  "J Size": 1.15, "蔡約翰": 1.15,
  "F C Lor": 0.70, "羅富全": 0.70,
  "D A Hayes": 0.75, "大衛希斯": 0.75,
  "C S Shum": 0.80, "沈集成": 0.80,
  "P C Ng": 0.70, "伍鵬志": 0.70,
  "C Fownes": 0.65, "方嘉柏": 0.65,
  "A S Cruz": 0.65, "告東尼": 0.65,
  "K W Lui": 0.60, "呂健威": 0.60,
  "M Newnham": 0.55, "廖康銘": 0.55,
  "D Eustace": 0.55, "游達榮": 0.55,
  "K L Man": 0.35, "文家良": 0.35,
};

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

function parseIntSafe(val: string, fallback = 0): number {
  const m = (val || "").replace(/,/g, "").match(/-?\d+/);
  return m ? parseInt(m[0], 10) : fallback;
}

function parseFloatSafe(val: unknown): number | null {
  if (val === null || val === undefined) return null;
  const s = String(val).trim().replace(/,/g, "");
  if (!s || s === "-" || s === "SCR" || s === "N/A") return null;
  const n = Number(s);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function formatHktTime(date = new Date()): string {
  const hkt = new Date(date.getTime() + 8 * 3600 * 1000);
  const hh = String(hkt.getUTCHours()).padStart(2, "0");
  const mm = String(hkt.getUTCMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}

async function fetchText(url: string): Promise<string> {
  const resp = await fetch(url, {
    headers: {
      "User-Agent": USER_AGENT,
      Accept: "text/html,application/json;q=0.9,*/*;q=0.8",
    },
  });
  if (!resp.ok) {
    throw new Error(`HTTP ${resp.status} fetching ${url}`);
  }
  return resp.text();
}

interface GqlPoolNode {
  combString?: string;
  oddsValue?: string | number;
}

interface GqlPool {
  oddsType?: string;
  lastUpdateTime?: string;
  leg?: {
    number?: number;
    races?: number[];
  };
  oddsNodes?: GqlPoolNode[];
}

interface GqlResponse {
  data?: {
    raceMeetings?: Array<{
      pmPools?: GqlPool[];
    }>;
  };
}

function derivePoolSchedule(raceNos: number[]): PoolSchedule {
  const rs = [...raceNos].sort((a, b) => a - b);
  const n = rs.length;
  const sixUp = n >= 6 ? rs.slice(-6) : [...rs];
  const tt =
    n >= 11 ? [5, 6, 7] : n >= 8 ? [4, 5, 6] : n >= 3 ? rs.slice(-3) : [...rs];
  const dt: number[][] = [];
  if (n >= 6) {
    for (let i = 1; i < n - 1; i += 2) dt.push([rs[i], rs[i + 1]]);
  } else if (n >= 2) {
    dt.push(rs.slice(-2));
  }
  const tbl: number[][] = [];
  if (n >= 9) {
    tbl.push(rs.slice(2, 5));
    tbl.push(rs.slice(-3));
  } else if (n >= 3) {
    tbl.push(rs.slice(-3));
  }
  const doubles: number[][] = [];
  for (let i = 0; i < n - 1; i++) doubles.push([rs[i], rs[i + 1]]);
  return {
    source: "DERIVED",
    six_up: sixUp,
    triple_trio: tt,
    double_trio: dt,
    treble: tbl,
    doubles,
  };
}

async function fetchPoolScheduleGql(
  isoDate: string,
  venue: string,
  raceNos: number[],
): Promise<PoolSchedule> {
  const derived = derivePoolSchedule(raceNos);
  try {
    const resp = await fetch(HKJC_GRAPHQL_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "User-Agent": USER_AGENT,
        Origin: "https://bet.hkjc.com",
        Referer: "https://bet.hkjc.com/",
      },
      body: JSON.stringify({
        operationName: "racing",
        query: HORSE_ODDS_QUERY,
        variables: {
          date: isoDate,
          venueCode: venue,
          oddsTypes: ["TT", "DT", "TBL"],
        },
      }),
    });
    if (!resp.ok) return derived;
    const json = (await resp.json()) as GqlResponse;
    const pools = json.data?.raceMeetings?.[0]?.pmPools ?? [];
    const ttLegs: number[][] = [];
    const dtLegs: number[][] = [];
    const tblLegs: number[][] = [];
    for (const p of pools) {
      const lr = (p.leg?.races ?? []).map((x) => Number(x)).filter((x) => Number.isFinite(x));
      if (lr.length === 0) continue;
      if (p.oddsType === "TT") ttLegs.push(lr);
      else if (p.oddsType === "DT") dtLegs.push(lr);
      else if (p.oddsType === "TBL") tblLegs.push(lr);
    }
    if (ttLegs.length > 0 || dtLegs.length > 0 || tblLegs.length > 0) {
      return {
        source: "HKJC_LIVE",
        six_up: derived.six_up,
        triple_trio: ttLegs[0] ?? derived.triple_trio,
        double_trio: dtLegs.length > 0 ? dtLegs : derived.double_trio,
        treble: tblLegs.length > 0 ? tblLegs : derived.treble,
        doubles: derived.doubles,
      };
    }
  } catch {
    // Fallback cleanly to derived schedule
  }
  return derived;
}

export async function fetchRaceOddsGql(
  isoDate: string,
  venue: string,
  raceNo: number,
): Promise<{
  win: Record<number, number>;
  pla: Record<number, number>;
  qin: Record<string, number>;
  qpl: Record<string, number>;
  fct: Record<string, number>;
  lastUpdate: string | null;
}> {
  const resp = await fetch(HKJC_GRAPHQL_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "User-Agent": USER_AGENT,
      Origin: "https://bet.hkjc.com",
      Referer: "https://bet.hkjc.com/",
    },
    body: JSON.stringify({
      operationName: "racing",
      query: HORSE_ODDS_QUERY,
      variables: {
        date: isoDate,
        venueCode: venue,
        raceNo,
        oddsTypes: ["WIN", "PLA", "QIN", "QPL", "FCT"],
      },
    }),
  });
  if (!resp.ok) {
    throw new Error(`HKJC GraphQL HTTP ${resp.status} for R${raceNo}`);
  }
  const json = (await resp.json()) as GqlResponse;
  const pools = json.data?.raceMeetings?.[0]?.pmPools ?? [];
  const win: Record<number, number> = {};
  const pla: Record<number, number> = {};
  const qin: Record<string, number> = {};
  const qpl: Record<string, number> = {};
  const fct: Record<string, number> = {};
  let lastUpdate: string | null = null;

  for (const p of pools) {
    if (p.lastUpdateTime) lastUpdate = p.lastUpdateTime;
    const otype = p.oddsType;
    for (const node of p.oddsNodes ?? []) {
      const comb = String(node.combString ?? "").trim();
      const val = parseFloatSafe(node.oddsValue);
      if (val === null) continue;
      const parts = comb
        .split(",")
        .map((x) => x.trim())
        .filter((x) => /^\d+$/.test(x))
        .map((x) => parseInt(x, 10));
      if (otype === "WIN" && parts.length === 1) {
        win[parts[0]] = val;
      } else if (otype === "PLA" && parts.length === 1) {
        pla[parts[0]] = val;
      } else if (otype === "QIN" && parts.length === 2) {
        const a = Math.min(parts[0], parts[1]);
        const b = Math.max(parts[0], parts[1]);
        qin[`${a}-${b}`] = val;
      } else if (otype === "QPL" && parts.length === 2) {
        const a = Math.min(parts[0], parts[1]);
        const b = Math.max(parts[0], parts[1]);
        qpl[`${a}-${b}`] = val;
      } else if (otype === "FCT" && parts.length === 2) {
        fct[`${parts[0]}>${parts[1]}`] = val;
      }
    }
  }
  return { win, pla, qin, qpl, fct, lastUpdate };
}

export function parseLandingRaceNo(pageHtml: string): number | null {
  const mHdr = pageHtml.match(/<div class="f_fs13"[^>]*>([\s\S]*?)<\/div>/i);
  if (mHdr) {
    const m = stripTags(mHdr[1]).match(/第\s*(\d+)\s*場|Race\s*(\d+)/i);
    if (m) return parseInt(m[1] || m[2], 10);
  }
  const mFb = pageHtml.slice(0, 40000).match(/第\s*(\d+)\s*場\s*[-–]/);
  return mFb ? parseInt(mFb[1], 10) : null;
}

function discoverActiveMeeting(zhHtml: string): {
  slashDate: string;
  isoDate: string;
  venue: string;
  raceNos: number[];
} {
  const re = /racedate=(\d{4}\/\d{2}\/\d{2})&(?:amp;)?Racecourse=(ST|HV)&(?:amp;)?RaceNo=(\d+)/gi;
  let maxRaceNo = 1;
  let slashDate = "";
  let venue = "";
  let m: RegExpExecArray | null;
  while ((m = re.exec(zhHtml)) !== null) {
    if (!slashDate) slashDate = m[1];
    if (!venue) venue = m[2].toUpperCase();
    const rno = parseInt(m[3], 10);
    if (Number.isFinite(rno) && rno > maxRaceNo) maxRaceNo = rno;
  }
  if (slashDate && venue) {
    const raceNos = Array.from({ length: maxRaceNo }, (_, i) => i + 1);
    return {
      slashDate,
      isoDate: slashDate.replace(/\//g, "-"),
      venue,
      raceNos,
    };
  }
  const md = zhHtml.match(/(\d{4})年(\d{1,2})月(\d{1,2})日/);
  if (md) {
    const y = md[1];
    const mo = md[2].padStart(2, "0");
    const d = md[3].padStart(2, "0");
    slashDate = `${y}/${mo}/${d}`;
  } else {
    const today = new Date().toISOString().slice(0, 10);
    slashDate = today.replace(/-/g, "/");
  }
  venue = zhHtml.slice(0, 25000).includes("跑馬地") ? "HV" : "ST";
  return {
    slashDate,
    isoDate: slashDate.replace(/\//g, "-"),
    venue,
    raceNos: [1],
  };
}

export function parseRaceHeader(pageHtml: string): {
  race_name?: string;
  post_time_hkt?: string;
  surface?: "Turf" | "AWT";
  rail_config?: string;
  distance?: number;
  going?: string;
  rating_band?: string;
  race_class?: string;
} {
  const m = pageHtml.match(/<div class="f_fs13"[^>]*>([\s\S]*?)<\/div>/i);
  if (!m) return {};
  const lines = m[1]
    .split(/<br\s*\/?>/i)
    .map((part) => stripTags(part))
    .filter(Boolean);

  const out: ReturnType<typeof parseRaceHeader> = {};
  if (lines[0]) {
    const dash = lines[0].indexOf("-");
    out.race_name = dash >= 0 ? lines[0].slice(dash + 1).trim() : lines[0].trim();
  }
  if (lines[1]) {
    const mt = lines[1].match(/(\d{1,2}:\d{2})/);
    if (mt) out.post_time_hkt = mt[1];
  }
  if (lines[2]) {
    const line = lines[2];
    const isAwt = line.includes("全天候") || line.includes("All Weather");
    out.surface = isAwt ? "AWT" : "Turf";
    const mr = line.match(/"([A-C](?:\+\d+)?)"/);
    out.rail_config = isAwt ? "AWT" : mr ? mr[1] : "A";
    const md = line.match(/(\d{3,4})\s*[米Mm]/);
    if (md) out.distance = parseInt(md[1], 10);
    const segs = line.split(",").map((s) => s.trim());
    if (segs.length) out.going = segs[segs.length - 1];
  }
  if (lines[3]) {
    const mb = lines[3].match(/(\d{2,3}-\d{1,3})/);
    out.rating_band = mb ? mb[1] : "Open";
    const segs = lines[3].split(",").map((s) => s.trim());
    if (segs.length) out.race_class = segs[segs.length - 1];
  }
  return out;
}

interface ParsedRow {
  horse_no: number;
  last_6_runs: string;
  name: string;
  brand_code: string;
  wt: number;
  jockey: string;
  claim_lbs: number;
  draw: number;
  trainer: string;
  official_rating: number;
  rating_delta: number;
  horse_weight: number;
  body_weight_delta: number;
  best_time: string;
  age: number;
  season_stakes: string;
  days_since_last_run: number;
  gear: string;
  import_type: string;
}

export function parseRacecardTable(pageHtml: string): ParsedRow[] {
  const mt = pageHtml.match(/<table[^>]*id="racecardlist"[^>]*>([\s\S]*?)<\/table>/i);
  if (!mt) return [];
  const rows = mt[1].match(/<tr[^>]*>[\s\S]*?<\/tr>/gi) ?? [];
  const out: ParsedRow[] = [];

  for (const tr of rows) {
    if (tr.includes("退出") || tr.includes("Scratched")) continue;
    const rawCells = [...tr.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)].map((x) => x[1]);
    if (rawCells.length < 20) continue;
    const cells = rawCells.map((c) => stripTags(c));
    if (!/^\d+$/.test(cells[0])) continue;
    if (!/^\d+$/.test(cells[8] ?? "")) continue;

    const jockeyRaw = cells[6] ?? "";
    const mc = jockeyRaw.match(/\((-\d+)\)/);
    const claimLbs = mc ? Math.abs(parseInt(mc[1], 10)) : 0;
    const jockeyClean = jockeyRaw.replace(/\s*\(-\d+\)/g, "").trim();

    out.push({
      horse_no: parseInt(cells[0], 10),
      last_6_runs: cells[1] ?? "",
      name: cells[3] ?? "",
      brand_code: cells[4] ?? "",
      wt: parseIntSafe(cells[5] ?? "", 126),
      jockey: jockeyClean,
      claim_lbs: claimLbs,
      draw: parseInt(cells[8], 10),
      trainer: cells[9] ?? "",
      official_rating: parseIntSafe(cells[11] ?? "", 50),
      rating_delta: parseIntSafe(cells[12] ?? "", 0),
      horse_weight: parseIntSafe(cells[13] ?? "", 0),
      body_weight_delta: parseIntSafe(cells[14] ?? "", 0),
      best_time: cells[15] ?? "",
      age: parseIntSafe(cells[16] ?? "", 4),
      season_stakes: cells[19] ?? "",
      days_since_last_run: parseIntSafe(cells[21] ?? "", 0),
      gear: cells[22] ?? "",
      import_type: cells[26] ?? "",
    });
  }
  return out;
}

function scoreLast6(last6: string): { score: number; hasRuns: boolean; positions: number[] } {
  if (!last6 || last6.trim() === "" || last6.trim() === "-") {
    return { score: 0, hasRuns: false, positions: [] };
  }
  const tokens = last6.split(/[/\s]+/).map((t) => t.trim()).filter(Boolean);
  const positions: number[] = [];
  for (const tok of tokens) {
    if (/^\d+$/.test(tok)) positions.push(parseInt(tok, 10));
    else if (tok === "PU" || tok === "UR" || tok === "FE" || tok === "DNF") positions.push(12);
  }
  if (!positions.length) return { score: 0, hasRuns: false, positions: [] };

  const map: Record<number, number> = {
    1: 7.0, 2: 4.5, 3: 2.8, 4: 1.5, 5: 0.4, 6: -0.6,
    7: -1.5, 8: -2.3, 9: -3.0, 10: -3.5, 11: -3.9, 12: -4.2,
  };
  let totalW = 0;
  let wSum = 0;
  for (let i = 0; i < positions.length; i++) {
    const pos = positions[positions.length - 1 - i];
    const w = Math.pow(0.65, i);
    wSum += (map[pos] ?? -4.4) * w;
    totalW += w;
  }
  return {
    score: Math.round((wSum / totalW) * 100) / 100,
    hasRuns: true,
    positions,
  };
}

function median(nums: number[]): number {
  if (!nums.length) return 50;
  const s = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 === 0 ? (s[mid - 1] + s[mid]) / 2 : s[mid];
}

function estimateRunningStyle(
  draw: number,
  fieldSize: number,
  distance: number,
  gear: string,
  positions: number[],
): string {
  const hasBlinkers = gear.includes("B") || gear.includes("V") || gear.includes("CP");
  const normDraw = (draw - 1) / Math.max(fieldSize - 1, 1);
  if (distance <= 1200 && normDraw <= 0.30 && hasBlinkers) return "SPD";
  if (normDraw <= 0.36 && (hasBlinkers || (positions.length > 0 && positions[positions.length - 1] <= 3))) {
    return "OP";
  }
  if (normDraw <= 0.52 && distance <= 1400) return "EP";
  if (distance >= 1800 && normDraw >= 0.65) return "C";
  if (positions.length > 0 && positions[positions.length - 1] <= 4 && distance <= 1650) return "PCK";
  return "LP";
}

function buildRunners(
  merged: Array<ParsedRow & { name_zh: string; jockey_zh: string; trainer_zh: string }>,
  distance: number,
  surface: "Turf" | "AWT",
): RawRunner[] {
  const ratings = merged.map((r) => r.official_rating).filter((x) => x > 0);
  const medRtg = median(ratings);
  const fieldSize = merged.length;

  return merged.map((r) => {
    const { score: formScore, hasRuns, positions } = scoreLast6(r.last_6_runs);
    const hasPriorSf = hasRuns || Boolean(r.best_time);
    const rtgDeltaMed = r.official_rating > 0 ? (r.official_rating - medRtg) * 0.22 : 0;
    const stakesNum = parseIntSafe(r.season_stakes, 0);
    const stakesBonus = stakesNum > 0 ? Math.min(1.5, stakesNum / 900_000) : 0;
    const baseForm =
      Math.round((hasPriorSf ? formScore + rtgDeltaMed + stakesBonus : rtgDeltaMed * 0.5) * 100) / 100;

    const age = r.age || 4;
    const ageAdj = age === 3 || age === 4 ? 0.7 : age === 5 ? 0.2 : age === 6 ? -0.8 : -1.5;
    const days = r.days_since_last_run;
    const recencyAdj =
      days === 0 ? -0.5 : days >= 14 && days <= 35 ? 0.6 : days <= 60 ? 0.1 : days > 90 ? -1.1 : -0.2;
    const last2DoubleDigit =
      positions.length >= 2 &&
      positions[positions.length - 1] >= 10 &&
      positions[positions.length - 2] >= 10;
    let wtAdj = 0.0;
    if (r.body_weight_delta <= -20) {
      if (last2DoubleDigit) {
        wtAdj = -0.85;
      } else if (positions.length > 0 && positions[positions.length - 1] <= 4) {
        wtAdj = 0.15;
      } else {
        wtAdj = 0.0;
      }
    } else if (r.body_weight_delta >= 25) {
      wtAdj = -0.25;
    }
    const lifecycleBase = Math.round((ageAdj + recencyAdj + wtAdj) * 100) / 100;

    const triggers: string[] = [];
    let trigPts = 0;
    if (r.claim_lbs >= 7) {
      triggers.push(`Claim_Boost(-${r.claim_lbs}lb/+2.4)`);
      trigPts += 2.4;
    } else if (r.claim_lbs >= 5) {
      triggers.push(`Claim_Boost(-${r.claim_lbs}lb/+1.7)`);
      trigPts += 1.7;
    } else if (r.claim_lbs >= 2) {
      triggers.push(`Claim_Boost(-${r.claim_lbs}lb/+0.9)`);
      trigPts += 0.9;
    }
    if (r.rating_delta >= 6) {
      triggers.push(`I_Rating_Whack(+${r.rating_delta}/-2.2)`);
      trigPts -= 2.2;
    } else if (r.rating_delta <= -4) {
      triggers.push(`I_Rating_Relief(${r.rating_delta}/+1.5)`);
      trigPts += 1.5;
    }
    if (/(?:B|CP|H|TT|V|XB|PC)1/.test(r.gear)) {
      triggers.push("I_First_Gear(+1.4)");
      trigPts += 1.4;
    } else if (/(?:B|CP|V)-/.test(r.gear)) {
      triggers.push("I_Gear_Removal(+0.8)");
      trigPts += 0.8;
    }
    if (days >= 14 && days <= 28 && positions.length > 0 && positions[positions.length - 1] <= 3) {
      triggers.push("I_Fresh_Peak(+1.1)");
      trigPts += 1.1;
    }

    const jBonus = TOP_JOCKEYS[r.jockey] ?? TOP_JOCKEYS[r.jockey_zh] ?? 0;
    const tBonus = TOP_TRAINERS[r.trainer] ?? TOP_TRAINERS[r.trainer_zh] ?? 0;
    const connDelta = Math.round((jBonus * 0.55 + tBonus * 0.45) * 100) / 100;
    const ceLogit = Math.round(connDelta * 0.04 * 10000) / 10000;

    const hasBest = Boolean(r.best_time);
    const residDist = hasBest ? 0.65 : 0;
    const residSurface = surface === "AWT" && r.import_type === "PP" ? 0.45 : hasBest ? 0.2 : 0;
    const goingAffinity = r.import_type === "PP" || r.import_type === "PPG" ? 0.35 : 0;
    const softGroundBeta = distance >= 1600 ? 0.3 : -0.15;

    const style = estimateRunningStyle(r.draw, fieldSize, distance, r.gear, positions);
    const normDraw = (r.draw - 1) / Math.max(fieldSize - 1, 1);
    const draftingAdj =
      (distance === 1200 || distance === 1400) && normDraw >= 0.85 ? -0.9 : 0.0;

    return {
      horse_no: r.horse_no,
      horse_name: r.name,
      horse_name_zh: r.name_zh,
      brand_code: r.brand_code,
      draw: r.draw,
      jockey: r.jockey,
      jockey_zh: r.jockey_zh,
      trainer: r.trainer,
      trainer_zh: r.trainer_zh,
      wt: r.wt,
      claim_lbs: r.claim_lbs,
      age,
      hk_starts: positions.length,
      days_since_last_run: days,
      horse_weight: r.horse_weight,
      body_weight_delta: r.body_weight_delta,
      official_rating: r.official_rating,
      rating_delta: r.rating_delta,
      season_stakes: r.season_stakes,
      gear: r.gear || "—",
      import_type: r.import_type || "—",
      best_time: r.best_time || "—",
      running_style: style,
      has_prior_speed_figure: hasPriorSf,
      speed_figure_s2_peak3: hasRuns ? formScore : null,
      base_form_vs_par: baseForm,
      lifecycle_base: lifecycleBase,
      discrete_triggers_pts: Math.round(trigPts * 100) / 100,
      v1_trigger_flags: triggers,
      resid_dist: residDist,
      resid_surface: residSurface,
      going_affinity: goingAffinity,
      soft_ground_beta: softGroundBeta,
      drafting_incident_adj: draftingAdj,
      connection_surface_delta: connDelta,
      ce_logit: ceLogit,
      tote_odds: 10.0,
      place_odds: null,
      t30_odds: 10.0,
      open_odds: 10.0,
      aus_odds: null,
      last_200m_split: 0,
      last_200m_fatigue: 0,
      hkdn_ability_rating: "—",
      hkdn_trackwork_rating: "—",
      hkdn_notes_en: `Official HKJC RaceCard | Gear: ${r.gear || "None"} | Stakes: $${r.season_stakes || "0"} | Best: ${r.best_time || "—"}`,
      hkdn_notes_zh: `HKJC 官方排位資料｜配備：${r.gear || "無"}｜今季獎金：$${r.season_stakes || "0"}｜最佳時間：${r.best_time || "—"}`,
      spatial_incident_note: draftingAdj < 0 ? "Wide draw projection" : "Official RaceCard estimate",
      spatial_incident_note_zh: draftingAdj < 0 ? "排大外檔（預計走位稍蝕）" : "官方排位正常推估",
      stewards_extract_en: `Import: ${r.import_type || "—"} | Form: ${r.last_6_runs || "Debut"} | Days: ${days || "—"}`,
      stewards_extract_zh: `進口類別：${r.import_type || "—"}｜6次近績：${r.last_6_runs || "初出"}｜上賽距今：${days || "初出"}日`,
      vet_summary: { n_prior_vet_events: 0, ihr_within_180d: false, epistaxis_prior: false },
      snapshots: [],
      last_6_runs: r.last_6_runs || "—",
    };
  });
}

interface HkoResponse {
  temperature?: { data?: Array<{ place?: string; value?: number }> };
  rainfall?: { data?: Array<{ place?: string; max?: number }> };
  humidity?: { data?: Array<{ value?: number }> };
  updateTime?: string;
}

function classifyStraightWind(
  venue: string,
  dirZh: string | null,
  meanKph: number | null,
): { regime: "HEADWIND" | "TAILWIND" | "CROSSWIND" | "CALM"; regime_zh: string } {
  const dir = (dirZh ?? "").trim();
  const spd = meanKph ?? 0;
  if (spd < 8 || !dir) return { regime: "CALM", regime_zh: "微風" };
  if (venue === "ST") {
    if (dir === "北" || dir === "東北") return { regime: "HEADWIND", regime_zh: "逆風利後上" };
    if (dir === "南" || dir === "西南") return { regime: "TAILWIND", regime_zh: "順風利放頭" };
    if (spd >= 15) return { regime: "CROSSWIND", regime_zh: "側風影響平衡" };
    return { regime: "CALM", regime_zh: "側微風" };
  }
  if (dir === "東" || dir === "東北") return { regime: "HEADWIND", regime_zh: "逆風利後上" };
  if (dir === "西" || dir === "西南") return { regime: "TAILWIND", regime_zh: "順風利放頭" };
  if (spd >= 15) return { regime: "CROSSWIND", regime_zh: "側風影響平衡" };
  return { regime: "CALM", regime_zh: "側微風" };
}

const WIND_STATION_EN: Record<string, string> = {
  沙田: "Sha Tin",
  京士柏: "King's Park",
  北角: "North Point",
  中環碼頭: "Central Pier",
  天星碼頭: "Star Ferry",
  黃竹坑: "Wong Chuk Hang",
};

const TEMP_STATION_EN: Record<string, string> = {
  沙田: "Sha Tin",
  跑馬地: "Happy Valley",
  香港天文台: "HKO HQ",
  香港公園: "Hong Kong Park",
  京士柏: "King's Park",
};

const RAIN_DISTRICT_EN: Record<string, string> = {
  沙田: "Sha Tin",
  灣仔: "Wan Chai",
  中西區: "Central & Western",
  東區: "Eastern",
};

async function fetchHkoWind(venue: string): Promise<{
  wind_dir_zh: string | null;
  wind_kph: number | null;
  wind_gust_kph: number | null;
  wind_regime: "HEADWIND" | "TAILWIND" | "CROSSWIND" | "CALM";
  wind_regime_zh: string;
  station_zh: string | null;
  station_en: string | null;
}> {
  const isHv = venue === "HV";
  const priority = isHv
    ? ["京士柏", "北角", "中環碼頭", "天星碼頭", "黃竹坑"]
    : ["沙田"];
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 3500);
  try {
    const resp = await fetch(HKO_WIND_CSV_URL, {
      headers: { "User-Agent": USER_AGENT },
      signal: ac.signal,
    });
    if (!resp.ok) throw new Error(`HKO Wind HTTP ${resp.status}`);
    const csv = (await resp.text()).replace(/^\uFEFF/, "");
    const byStation = new Map<string, string[]>();
    for (const line of csv.split(/\r?\n/)) {
      const cols = line.split(",").map((s) => s.trim());
      if (cols.length >= 4 && cols[1]) {
        byStation.set(cols[1], cols);
      }
    }
    for (const target of priority) {
      const cols = byStation.get(target);
      if (!cols) continue;
      const dirZh = cols[2] || null;
      const meanVal = Number(cols[3]);
      const gustVal = cols[4] ? Number(cols[4]) : NaN;
      const windKph = Number.isFinite(meanVal) ? meanVal : null;
      const gustKph = Number.isFinite(gustVal) ? gustVal : null;
      const { regime, regime_zh } = classifyStraightWind(venue, dirZh, windKph);
      return {
        wind_dir_zh: dirZh,
        wind_kph: windKph,
        wind_gust_kph: gustKph,
        wind_regime: regime,
        wind_regime_zh: regime_zh,
        station_zh: target,
        station_en: WIND_STATION_EN[target] ?? target,
      };
    }
  } catch {
    // Non-fatal fallback
  } finally {
    clearTimeout(timer);
  }
  return {
    wind_dir_zh: null,
    wind_kph: null,
    wind_gust_kph: null,
    wind_regime: "CALM",
    wind_regime_zh: "微風",
    station_zh: null,
    station_en: null,
  };
}

export async function fetchHkoWeather(venue = "ST") {
  const isHv = venue === "HV";
  const normVenue = isHv ? "HV" : "ST";
  const [wxRes, windRes] = await Promise.allSettled([
    (async () => {
      const ac = new AbortController();
      const timer = setTimeout(() => ac.abort(), 4500);
      try {
        const resp = await fetch(HKO_WEATHER_URL, { headers: { "User-Agent": USER_AGENT }, signal: ac.signal });
        if (!resp.ok) throw new Error(`HKO HTTP ${resp.status}`);
        return (await resp.json()) as HkoResponse;
      } finally {
        clearTimeout(timer);
      }
    })(),
    fetchHkoWind(normVenue),
  ]);

  const wind =
    windRes.status === "fulfilled"
      ? windRes.value
      : {
          wind_dir_zh: null,
          wind_kph: null,
          wind_gust_kph: null,
          wind_regime: "CALM" as const,
          wind_regime_zh: "微風",
          station_zh: null,
          station_en: null,
        };
  const windStationZhNote =
    wind.station_zh && wind.station_zh !== (isHv ? "跑馬地" : "沙田")
      ? `（${wind.station_zh}站）`
      : "";
  const windStationEnNote =
    wind.station_en && wind.station_en !== (isHv ? "Happy Valley" : "Sha Tin")
      ? ` (${wind.station_en})`
      : "";
  const windSnippetZh =
    wind.wind_dir_zh && wind.wind_kph !== null
      ? ` · ${wind.wind_dir_zh}風 ${wind.wind_kph}km/h ${wind.wind_regime_zh}${windStationZhNote}`
      : "";
  const windSnippetEn =
    wind.wind_dir_zh && wind.wind_kph !== null
      ? ` · ${wind.wind_kph}km/h ${wind.wind_regime}${windStationEnNote}`
      : "";

  const venueLabelZh = isHv ? "跑馬地" : "沙田";
  const venueLabelEn = isHv ? "Happy Valley" : "Sha Tin";

  if (wxRes.status === "fulfilled") {
    const data = wxRes.value;
    const tempPriorities = isHv
      ? ["跑馬地", "香港天文台", "香港公園", "京士柏"]
      : ["沙田"];
    const rainPriorities = isHv
      ? ["灣仔", "中西區", "東區"]
      : ["沙田"];

    let temp: number | null = null;
    let tempStation = "";
    for (const pk of tempPriorities) {
      const hit = data.temperature?.data?.find((x) => (x.place ?? "").includes(pk));
      if (hit && Number.isFinite(hit.value)) {
        temp = hit.value;
        tempStation = pk;
        break;
      }
    }

    let rain = 0;
    let rainDistrict = isHv ? "灣仔" : "沙田";
    for (const rk of rainPriorities) {
      const hit = data.rainfall?.data?.find((x) => (x.place ?? "").includes(rk));
      if (hit && Number.isFinite(hit.max)) {
        rain = hit.max;
        rainDistrict = rk;
        break;
      }
    }

    const hum = data.humidity?.data?.[0]?.value ?? null;
    const tStr = temp !== null ? `${temp}°C` : "—";
    const hStr = hum !== null ? `${hum}%` : "—";
    const tempNoteZh = tempStation && tempStation !== venueLabelZh ? `(${tempStation})` : "";
    const tempNoteEn = tempStation && tempStation !== venueLabelZh ? ` (${TEMP_STATION_EN[tempStation] ?? tempStation})` : "";
    const rainLabelZh = isHv ? `${rainDistrict}雨量` : "降雨";
    const rainLabelEn = isHv ? `${RAIN_DISTRICT_EN[rainDistrict] ?? rainDistrict} Rain` : "Rain";

    return {
      ok: true,
      temperature_c: temp,
      rainfall_mm: rain,
      humidity_pct: hum,
      update_time: data.updateTime ?? null,
      weather: `${venueLabelEn} ${tStr}${tempNoteEn} · RH ${hStr} · ${rainLabelEn} ${rain}mm${windSnippetEn}`,
      weather_zh: `${venueLabelZh} ${tStr}${tempNoteZh} · 濕度 ${hStr} · ${rainLabelZh} ${rain}mm${windSnippetZh}`,
      wind_label: wind.wind_kph !== null ? `${wind.wind_kph}km/h ${wind.wind_regime}${windStationEnNote}` : "HKO Live",
      wind_zh: wind.wind_dir_zh && wind.wind_kph !== null ? `${wind.wind_dir_zh}風 ${wind.wind_kph}km/h${windStationZhNote}` : "天文台實時",
      ...wind,
    };
  }
  return {
    ok: false,
    temperature_c: null,
    rainfall_mm: null,
    humidity_pct: null,
    update_time: null,
    weather: `${venueLabelEn} HKO Unavailable${windSnippetEn}`,
    weather_zh: `${venueLabelZh} 天文台數據暫停${windSnippetZh}`,
    wind_label: wind.wind_kph !== null ? `${wind.wind_kph}km/h ${wind.wind_regime}${windStationEnNote}` : "—",
    wind_zh: wind.wind_dir_zh && wind.wind_kph !== null ? `${wind.wind_dir_zh}風 ${wind.wind_kph}km/h${windStationZhNote}` : "—",
    ...wind,
  };
}

async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIdx = 0;
  const workerCount = Math.min(limit, items.length);
  const workers = Array.from({ length: workerCount }, async () => {
    while (true) {
      const i = nextIdx++;
      if (i >= items.length) break;
      results[i] = await fn(items[i], i);
    }
  });
  await Promise.all(workers);
  return results;
}

export async function fetchLiveHkjcMeeting(betfairConfigured: boolean): Promise<RawMeeting> {
  // 1 subrequest: canonical zero-redirect ZH HTML (only reused for its actual RaceNo!)
  const zhLanding = await fetchText(HKJC_RACECARD_ZH_URL);
  const landingRaceNo = parseLandingRaceNo(zhLanding);
  const { slashDate, isoDate, venue, raceNos } = discoverActiveMeeting(zhLanding);

  // Fetch remaining ZH RaceCard pages with concurrency 4 (1 landing + N-1 ZH = 11 subrequests, 0 redirects)
  const buildRaceFromHtml = (no: number, zhHtml: string): RawRace => {
    const hdrZh = parseRaceHeader(zhHtml);
    const rowsZh = parseRacecardTable(zhHtml);
    const merged = rowsZh.map((rz) => ({
      ...rz,
      name_zh: rz.name,
      name: rz.name,
      jockey_zh: rz.jockey,
      jockey: rz.jockey,
      trainer_zh: rz.trainer,
      trainer: rz.trainer,
    }));

    const surface = hdrZh.surface ?? "Turf";
    const railCfg = hdrZh.rail_config ?? (surface === "AWT" ? "AWT" : "A");
    const dist = hdrZh.distance ?? 1400;

    return {
      race_no: no,
      race_name: hdrZh.race_name || `RACE ${no}`,
      race_name_zh: hdrZh.race_name || `第 ${no} 場`,
      post_time_hkt: hdrZh.post_time_hkt || "—",
      venue,
      class: hdrZh.race_class || "Open",
      class_zh: hdrZh.race_class || "公開賽",
      rating_band: hdrZh.rating_band || "Open",
      distance: dist,
      surface,
      surface_zh: surface === "AWT" ? "全天候泥地" : "草地",
      rail_config: railCfg,
      going: (hdrZh.going || "Good").toUpperCase(),
      going_zh: hdrZh.going || "好地",
      penetrometer: 2.7,
      penetrometer_official: null,
      clegg_hammer: null,
      wind_kph: 8,
      pace_regime: "Estimated from RaceCard",
      pace_regime_zh: "依排位表推估",
      straight_m: surface === "AWT" ? 365 : venue === "ST" ? 430 : 310,
      track_width_m: surface === "AWT" ? 22.0 : 18.3,
      runners: buildRunners(merged, dist, surface),
    };
  };

  // 11 ZH + 11 GraphQL odds + 1 Schedule GQL + 1 HKO = 24 subrequests total (0 redirects)!
  const [races, oddsResults, poolSchedule, weather] = await Promise.all([
    mapWithConcurrency(raceNos, 4, async (no) => {
      const zhUrl = `${HKJC_RACECARD_ZH_URL}?RaceDate=${slashDate}&Racecourse=${venue}&RaceNo=${no}`;
      const zhHtml = landingRaceNo !== null && no === landingRaceNo ? zhLanding : await fetchText(zhUrl);
      return buildRaceFromHtml(no, zhHtml);
    }),
    mapWithConcurrency(raceNos, 4, async (no): Promise<PromiseSettledResult<Awaited<ReturnType<typeof fetchRaceOddsGql>>>> => {
      try {
        return { status: "fulfilled", value: await fetchRaceOddsGql(isoDate, venue, no) };
      } catch (reason) {
        return { status: "rejected", reason };
      }
    }),
    fetchPoolScheduleGql(isoDate, venue, raceNos),
    fetchHkoWeather(venue),
  ]);

  const capturedLabel = formatHktTime();
  let oddsOk = 0;
  for (let i = 0; i < races.length; i++) {
    races[i].wind_kph = weather.wind_kph ?? 8;
    const res = oddsResults[i];
    if (res.status === "fulfilled" && Object.keys(res.value.win).length > 0) {
      const od = res.value;
      const race = races[i];
      for (const r of race.runners) {
        if (od.win[r.horse_no] !== undefined) {
          r.tote_odds = od.win[r.horse_no];
          r.open_odds = od.win[r.horse_no];
          r.t30_odds = od.win[r.horse_no];
        }
        if (od.pla[r.horse_no] !== undefined) {
          r.place_odds = od.pla[r.horse_no];
        }
        r.snapshots = [
          { time: capturedLabel, hk_odds: r.tote_odds, pla_odds: r.place_odds, aus_odds: null },
        ];
      }
      if (Object.keys(od.qin).length > 0) race.real_qin_odds = od.qin;
      if (Object.keys(od.qpl).length > 0) race.real_qpl_odds = od.qpl;
      if (Object.keys(od.fct).length > 0) race.real_fct_odds = od.fct;
      if (od.lastUpdate) race.odds_last_update = od.lastUpdate;
      oddsOk++;
    }
  }

  const rails = Array.from(new Set(races.map((r) => r.rail_config))).sort();

  return {
    data_mode: "HKJC_LIVE",
    meeting_date: isoDate,
    venue,
    venue_zh: venue === "ST" ? "沙田" : "跑馬地",
    rail_summary: rails.join(" + "),
    pool_schedule: poolSchedule,
    last_synced_at: new Date().toISOString(),
    telemetry: {
      going: races[0]?.going ?? "GOOD",
      going_zh: races[0]?.going_zh ?? "好地",
      penetrometer: null,
      clegg_hammer: null,
      temperature_c: weather.temperature_c,
      rainfall_mm: weather.rainfall_mm,
      humidity_pct: weather.humidity_pct,
      weather: weather.weather,
      weather_zh: weather.weather_zh,
      wind_label: weather.wind_label,
      wind_zh: weather.wind_zh,
      wind_dir_zh: weather.wind_dir_zh,
      wind_kph: weather.wind_kph,
      wind_gust_kph: weather.wind_gust_kph,
      wind_regime: weather.wind_regime,
      wind_regime_zh: weather.wind_regime_zh,
      hko_update_time: weather.update_time,
    },
    source_status: {
      hkjc_racecard: {
        status: "Live",
        detail_zh: `已抓取官方中文排位表 ${races.length} 場（${isoDate} ${venue}）`,
        detail_en: `Fetched ${races.length} official HKJC ZH racecards (${isoDate} ${venue})`,
      },
      hkjc_graphql_odds: {
        status: oddsOk > 0 ? "Live" : "Unavailable",
        detail_zh: `HKJC GraphQL 即時彩池（WIN / PLA / QIN / QPL / FCT ＋ 3T/孖T/三寶賽程）：${oddsOk}/${races.length} 場連線成功`,
        detail_en: `HKJC GraphQL live pools (WIN/PLA/QIN/QPL/FCT + TT/DT/TBL schedule): ${oddsOk}/${races.length} races live`,
      },
      betfair_exchange: {
        status: betfairConfigured ? "Live API" : "Not Configured",
        detail_zh: betfairConfigured
          ? "已設定 BETFAIR_APP_KEY 實盤交易所"
          : "未設定 BETFAIR_APP_KEY（誠實保留空值，僅以香港本地彩池與時間序列運作）",
        detail_en: betfairConfigured
          ? "BETFAIR_APP_KEY configured"
          : "BETFAIR_APP_KEY not set (using HK local pool velocity)",
      },
      hko_weather: {
        status: weather.ok ? "Live" : "Unavailable",
        detail_zh: weather.weather_zh,
        detail_en: weather.weather,
      },
    },
    races,
  };
}

export async function refreshMeetingOddsOnly(rawMeeting: RawMeeting): Promise<{
  meeting: RawMeeting;
  racesRefreshed: number;
  oddsChanged: number;
  capturedAt: string;
}> {
  const capturedAt = formatHktTime();
  const [oddsResults, weather] = await Promise.all([
    Promise.allSettled(
      rawMeeting.races.map((r) => fetchRaceOddsGql(rawMeeting.meeting_date, rawMeeting.venue, r.race_no)),
    ),
    fetchHkoWeather(rawMeeting.venue === "HV" ? "HV" : "ST"),
  ]);

  let racesRefreshed = 0;
  let oddsChanged = 0;
  for (let i = 0; i < rawMeeting.races.length; i++) {
    const res = oddsResults[i];
    if (res.status !== "fulfilled" || Object.keys(res.value.win).length === 0) continue;
    const od = res.value;
    const race = rawMeeting.races[i];
    for (const r of race.runners) {
      const w = od.win[r.horse_no];
      if (w !== undefined) {
        if (w !== r.tote_odds) oddsChanged++;
        r.tote_odds = w;
      }
      if (od.pla[r.horse_no] !== undefined) r.place_odds = od.pla[r.horse_no];
    }
    if (Object.keys(od.qin).length > 0) race.real_qin_odds = od.qin;
    if (Object.keys(od.qpl).length > 0) race.real_qpl_odds = od.qpl;
    if (Object.keys(od.fct).length > 0) race.real_fct_odds = od.fct;
    if (od.lastUpdate) race.odds_last_update = od.lastUpdate;
    racesRefreshed++;
  }

  if (weather.ok) {
    rawMeeting.telemetry.temperature_c = weather.temperature_c;
    rawMeeting.telemetry.rainfall_mm = weather.rainfall_mm;
    rawMeeting.telemetry.humidity_pct = weather.humidity_pct;
    rawMeeting.telemetry.weather = weather.weather;
    rawMeeting.telemetry.weather_zh = weather.weather_zh;
    rawMeeting.telemetry.wind_label = weather.wind_label;
    rawMeeting.telemetry.wind_zh = weather.wind_zh;
    rawMeeting.telemetry.wind_dir_zh = weather.wind_dir_zh;
    rawMeeting.telemetry.wind_kph = weather.wind_kph;
    rawMeeting.telemetry.wind_gust_kph = weather.wind_gust_kph;
    rawMeeting.telemetry.wind_regime = weather.wind_regime;
    rawMeeting.telemetry.wind_regime_zh = weather.wind_regime_zh;
    rawMeeting.telemetry.hko_update_time = weather.update_time;
    if (rawMeeting.source_status.hko_weather) {
      rawMeeting.source_status.hko_weather.status = "Live";
      rawMeeting.source_status.hko_weather.detail_zh = weather.weather_zh;
      rawMeeting.source_status.hko_weather.detail_en = weather.weather;
    }
  }
  rawMeeting.last_synced_at = new Date().toISOString();
  if (rawMeeting.source_status.hkjc_graphql_odds) {
    rawMeeting.source_status.hkjc_graphql_odds.status = racesRefreshed > 0 ? "Live" : "Unavailable";
    rawMeeting.source_status.hkjc_graphql_odds.detail_zh = `HKJC GraphQL 即時彩池：${racesRefreshed}/${rawMeeting.races.length} 場已更新（${capturedAt}）`;
    rawMeeting.source_status.hkjc_graphql_odds.detail_en = `HKJC GraphQL live pools: ${racesRefreshed}/${rawMeeting.races.length} races refreshed (${capturedAt})`;
  }
  return { meeting: rawMeeting, racesRefreshed, oddsChanged, capturedAt };
}

export function buildFallbackMeeting(reason: string): RawMeeting {
  // Compact honest fallback so UI never crashes if HKJC blocks an edge IP
  const races: RawRace[] = [
    {
      race_no: 1,
      race_name: "SAILING 1400M HANDICAP (FALLBACK)",
      race_name_zh: "帆船1400米讓賽（離線備援）",
      post_time_hkt: "12:30",
      venue: "ST",
      class: "Class 4 (Restricted)",
      class_zh: "第四班（條件限制）",
      rating_band: "60-40",
      distance: 1400,
      surface: "Turf",
      surface_zh: "草地",
      rail_config: "C+3",
      going: "GOOD",
      going_zh: "好地",
      penetrometer: 2.7,
      penetrometer_official: null,
      clegg_hammer: null,
      wind_kph: 10,
      pace_regime: "Moderate",
      pace_regime_zh: "中等步速",
      straight_m: 430,
      track_width_m: 18.3,
      runners: [
        ["精算無雙", "SECRET HEDGE", "L438", 14, "蔡明紹", "M Chadwick", "蔡約翰", "J Size", 135, 59, 6.2, 2.5, "1", 4.5],
        ["星系之錶", "SAINT JOSE PATCH", "L509", 5, "麥文堅", "D B McMonagle", "文家良", "K L Man", 129, 53, 5.4, 1.8, "2/5/2", 4.2],
        ["逍遙", "I WIN I WIN", "L388", 2, "潘頓", "Z Purton", "游達榮", "D Eustace", 128, 52, 2.5, 1.3, "3", 2.2],
        ["億寶貝高", "PEACOCK BEAU", "L411", 1, "黎應揚", "R Ryan", "甘敏斯", "J Cummings", 128, 52, 9.0, 2.8, "-", 0.0],
        ["量子猴王", "QUANTUM WUKONG", "L419", 9, "田泰安", "K Teetan", "沈集成", "C S Shum", 124, 48, 9.5, 3.0, "4/3/6", 1.1],
        ["禪勝閃亮", "CHANCHENG SPARKLE", "L425", 6, "巴度", "A Badel", "呂健威", "K W Lui", 123, 47, 13.0, 3.6, "5/4/4", 0.5],
      ].map(([zh, en, code, draw, jz, je, tz, te, wt, rtg, win, pla, last6, bf], idx) => ({
        horse_no: idx + 1,
        horse_name: String(en),
        horse_name_zh: String(zh),
        brand_code: String(code),
        draw: Number(draw),
        jockey: String(je),
        jockey_zh: String(jz),
        trainer: String(te),
        trainer_zh: String(tz),
        wt: Number(wt),
        claim_lbs: 0,
        age: 4,
        hk_starts: last6 === "-" ? 0 : 3,
        days_since_last_run: last6 === "-" ? 0 : 28,
        horse_weight: 1120,
        body_weight_delta: 0,
        official_rating: Number(rtg),
        rating_delta: 0,
        season_stakes: "0",
        gear: "—",
        import_type: "PPG",
        best_time: "—",
        running_style: idx % 2 === 0 ? "OP" : "EP",
        has_prior_speed_figure: last6 !== "-",
        speed_figure_s2_peak3: last6 === "-" ? null : Number(bf),
        base_form_vs_par: Number(bf),
        lifecycle_base: 0.2,
        discrete_triggers_pts: 0,
        v1_trigger_flags: [],
        resid_dist: 0,
        resid_surface: 0,
        going_affinity: 0.2,
        soft_ground_beta: 0,
        drafting_incident_adj: 0,
        connection_surface_delta: 0.4,
        ce_logit: 0.01,
        tote_odds: Number(win),
        place_odds: Number(pla),
        t30_odds: Number(win),
        open_odds: Number(win),
        aus_odds: null,
        last_200m_split: 0,
        last_200m_fatigue: 0,
        hkdn_ability_rating: "—",
        hkdn_trackwork_rating: "—",
        hkdn_notes_en: "Offline fallback mode (HKJC temporarily unreachable)",
        hkdn_notes_zh: `離線備援模式（HKJC 暫時無法連線：${reason}）`,
        spatial_incident_note: "Fallback",
        spatial_incident_note_zh: "離線備援",
        stewards_extract_en: `Form: ${last6}`,
        stewards_extract_zh: `近績：${last6}`,
        vet_summary: { n_prior_vet_events: 0, ihr_within_180d: false, epistaxis_prior: false },
        snapshots: [{ time: formatHktTime(), hk_odds: Number(win), pla_odds: Number(pla), aus_odds: null }],
        last_6_runs: String(last6),
      })),
    },
  ];
  return {
    data_mode: "OFFLINE_SEED",
    meeting_date: "2026-12-20",
    venue: "ST",
    venue_zh: "沙田",
    rail_summary: "C+3",
    pool_schedule: derivePoolSchedule(races.map((r) => r.race_no)),
    last_synced_at: new Date().toISOString(),
    telemetry: {
      going: "GOOD",
      going_zh: "好地",
      penetrometer: null,
      clegg_hammer: null,
      temperature_c: null,
      rainfall_mm: null,
      humidity_pct: null,
      weather: "Offline Fallback",
      weather_zh: "離線備援模式",
      wind_label: "—",
      wind_zh: "—",
      hko_update_time: null,
    },
    source_status: {
      hkjc_racecard: {
        status: "Fallback",
        detail_zh: `暫時無法連線 HKJC（${reason}），顯示備援樣本`,
        detail_en: `HKJC unreachable (${reason}); showing fallback sample`,
      },
    },
    races,
  };
}
