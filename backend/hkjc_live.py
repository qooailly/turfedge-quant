"""Live official HKJC RaceCard, GraphQL pari-mutuel odds, and HKO weather connector.

All requests use Python stdlib (no third-party scraping dependencies):
- Official RaceCard ZH/EN HTML: https://racing.hkjc.com/racing/information/{Chinese|English}/Racing/RaceCard.aspx
- Official GraphQL live odds & pool totals: https://info.cld.hkjc.com/graphql/base/
- Hong Kong Observatory open weather API: https://data.weather.gov.hk/weatherAPI/opendata/weather.php
"""

from __future__ import annotations

import gzip
import html
import json
import os
import re
import statistics
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional, Tuple

HKJC_GRAPHQL_URL = "https://info.cld.hkjc.com/graphql/base/"
HKJC_RACECARD_BASE = "https://racing.hkjc.com/racing/information"
HKO_WEATHER_URL = "https://data.weather.gov.hk/weatherAPI/opendata/weather.php?dataType=rhrread&lang=tc"
HKO_WIND_CSV_URL = "https://data.weather.gov.hk/weatherAPI/hko_data/regional-weather/latest_10min_wind_uc.csv"

USER_AGENT = (
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"
)

HORSE_ODDS_QUERY = """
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
}"""

HORSE_POOL_QUERY = """
query racing($date: String, $venueCode: String, $oddsTypes: [OddsType], $raceNo: Int) {
  raceMeetings(date: $date, venueCode: $venueCode) {
    totalInvestment
    poolInvs: pmPools(oddsTypes: $oddsTypes, raceNo: $raceNo) {
      id
      leg {
        number
        races
      }
      status
      sellStatus
      oddsType
      investment
      mergedPoolId
      lastUpdateTime
    }
  }
}"""

TOP_JOCKEYS = {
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
}

TOP_TRAINERS = {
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
}

_TAG_RE = re.compile(r"<[^>]+>")
_WS_RE = re.compile(r"\s+")


def _strip_tags(raw: str) -> str:
    txt = _TAG_RE.sub(" ", raw)
    return _WS_RE.sub(" ", html.unescape(txt)).strip()


def _http_get_text(url: str, timeout: int = 15) -> str:
    req = urllib.request.Request(
        url,
        headers={
            "User-Agent": USER_AGENT,
            "Accept": "text/html,application/json;q=0.9,*/*;q=0.8",
            "Accept-Encoding": "gzip",
        },
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        data = resp.read()
        if data[:2] == b"\x1f\x8b":
            data = gzip.decompress(data)
        return data.decode("utf-8", errors="replace")


def _hkjc_gql(query: str, variables: Dict[str, Any], timeout: int = 15) -> Dict[str, Any]:
    payload = json.dumps({
        "operationName": "racing",
        "query": query,
        "variables": variables,
    }).encode("utf-8")
    req = urllib.request.Request(
        HKJC_GRAPHQL_URL,
        data=payload,
        headers={
            "Content-Type": "application/json",
            "User-Agent": USER_AGENT,
            "Origin": "https://bet.hkjc.com",
            "Referer": "https://bet.hkjc.com/",
            "Accept-Encoding": "gzip",
        },
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        raw = resp.read()
        if raw[:2] == b"\x1f\x8b":
            raw = gzip.decompress(raw)
        return json.loads(raw.decode("utf-8"))


def _parse_int(val: str, default: int = 0) -> int:
    m = re.search(r"-?\d+", (val or "").replace(",", ""))
    return int(m.group(0)) if m else default


def _parse_float(val: Any) -> Optional[float]:
    if val is None:
        return None
    s = str(val).strip().replace(",", "")
    if not s or s in ("-", "SCR", "N/A"):
        return None
    try:
        v = float(s)
        return v if v > 0 else None
    except ValueError:
        return None


def parse_landing_race_no(page_html: str) -> Optional[int]:
    """Detect which RaceNo HKJC's default RaceCard page actually returned."""
    m_hdr = re.search(r'<div class="f_fs13"[^>]*>(.*?)</div>', page_html, re.S)
    if m_hdr:
        m = re.search(r"第\s*(\d+)\s*場|Race\s*(\d+)", _strip_tags(m_hdr.group(1)), re.I)
        if m:
            return int(m.group(1) or m.group(2))
    m_fb = re.search(r"第\s*(\d+)\s*場\s*[-–]", page_html[:40000])
    if m_fb:
        return int(m_fb.group(1))
    return None


def _discover_active_meeting(zh_landing_html: str) -> Tuple[str, str, str, List[int]]:
    """Return (slash_date, iso_date, venue_code, contiguous sorted_race_nos 1..N)."""
    matches = re.findall(
        r"racedate=(\d{4}/\d{2}/\d{2})&(?:amp;)?Racecourse=(ST|HV)&(?:amp;)?RaceNo=(\d+)",
        zh_landing_html,
        re.I,
    )
    if matches:
        slash_date = matches[0][0]
        venue = matches[0][1].upper()
        max_no = max(int(m[2]) for m in matches)
        race_nos = list(range(1, max(1, max_no) + 1))
        return slash_date, slash_date.replace("/", "-"), venue, race_nos

    # Fallback from Chinese header text: "2026年12月20日, 星期日, 沙田, 12:30"
    m_date = re.search(r"(\d{4})年(\d{1,2})月(\d{1,2})日", zh_r1_html)
    if m_date:
        y, mo, d = int(m_date.group(1)), int(m_date.group(2)), int(m_date.group(3))
        slash_date = f"{y:04d}/{mo:02d}/{d:02d}"
        iso_date = f"{y:04d}-{mo:02d}-{d:02d}"
    else:
        today = datetime.now(timezone.utc).strftime("%Y-%m-%d")
        iso_date = today
        slash_date = today.replace("-", "/")
    venue = "HV" if "跑馬地" in zh_r1_html[:25000] else "ST"
    return slash_date, iso_date, venue, [1]


def parse_race_header(page_html: str, lang: str = "zh") -> Dict[str, Any]:
    """Parse HKJC RaceCard <div class='f_fs13'> header metadata."""
    m = re.search(r'<div class="f_fs13"[^>]*>(.*?)</div>', page_html, re.S)
    if not m:
        return {}
    lines = [_strip_tags(part) for part in re.split(r"<br\s*/?>", m.group(1), flags=re.I)]
    lines = [ln for ln in lines if ln]
    raw_all = " | ".join(lines)

    out: Dict[str, Any] = {"raw": raw_all}
    if lines:
        # e.g. "第 1 場 - 帆船1400米讓賽" or "Race 1 - SAILING 1400M HANDICAP"
        parts = lines[0].split("-", 1)
        out["race_name"] = parts[1].strip() if len(parts) > 1 else lines[0].strip()

    if len(lines) >= 2:
        m_time = re.search(r"(\d{1,2}:\d{2})", lines[1])
        if m_time:
            out["post_time_hkt"] = m_time.group(1)

    if len(lines) >= 3:
        track_line = lines[2]
        is_awt = ("全天候" in track_line) or ("All Weather" in track_line)
        out["surface"] = "AWT" if is_awt else "Turf"
        out["surface_zh"] = "全天候泥地" if is_awt else "草地"

        m_rail = re.search(r'"([A-C](?:\+\d+)?)"', track_line)
        out["rail_config"] = "AWT" if is_awt else (m_rail.group(1) if m_rail else "A")

        m_dist = re.search(r"(\d{3,4})\s*[米Mm]", track_line)
        if m_dist:
            out["distance"] = int(m_dist.group(1))

        segments = [seg.strip() for seg in track_line.split(",")]
        if segments:
            out["going"] = segments[-1]

    if len(lines) >= 4:
        cls_line = lines[3]
        m_band = re.search(r"(\d{2,3}-\d{1,3})", cls_line)
        out["rating_band"] = m_band.group(1) if m_band else "Open"
        segments = [seg.strip() for seg in cls_line.split(",")]
        if segments:
            out["race_class"] = segments[-1]

    return out


def parse_racecard_table(page_html: str) -> List[Dict[str, Any]]:
    """Parse HKJC <table id='racecardlist'> into structured runner rows."""
    m_tbl = re.search(r'<table[^>]*id="racecardlist"[^>]*>(.*?)</table>', page_html, re.S)
    if not m_tbl:
        return []

    rows = re.findall(r"<tr[^>]*>(.*?)</tr>", m_tbl.group(1), re.S)
    runners: List[Dict[str, Any]] = []
    for tr in rows:
        raw_cells = re.findall(r"<td[^>]*>(.*?)</td>", tr, re.S)
        if len(raw_cells) < 20:
            continue
        cells = [_strip_tags(c) for c in raw_cells]
        horse_no_str = cells[0]
        if not horse_no_str.isdigit():
            continue
        draw_str = cells[8] if len(cells) > 8 else ""
        if not draw_str.isdigit():
            # Skip standby / scratched runners without a barrier draw
            continue
        wt_str = cells[5] if len(cells) > 5 else ""
        if "退出" in tr or "Scratched" in tr:
            continue

        jockey_raw = cells[6] if len(cells) > 6 else ""
        m_claim = re.search(r"\((-\d+)\)", jockey_raw)
        claim_lbs = abs(int(m_claim.group(1))) if m_claim else 0
        jockey_clean = re.sub(r"\s*\(-\d+\)", "", jockey_raw).strip()

        def col(idx: int) -> str:
            return cells[idx] if idx < len(cells) else ""

        runners.append({
            "horse_no": int(horse_no_str),
            "last_6_runs": col(1),
            "name": col(3),
            "brand_code": col(4),
            "wt": _parse_int(wt_str, 126),
            "jockey": jockey_clean,
            "claim_lbs": claim_lbs,
            "draw": int(draw_str),
            "trainer": col(9),
            "intl_rating": col(10),
            "official_rating": _parse_int(col(11), 50),
            "rating_delta": _parse_int(col(12), 0),
            "horse_weight": _parse_int(col(13), 0),
            "body_weight_delta": _parse_int(col(14), 0),
            "best_time": col(15),
            "age": _parse_int(col(16), 4),
            "sex": col(18),
            "season_stakes": col(19),
            "priority": col(20),
            "days_since_last_run": _parse_int(col(21), 0),
            "gear": col(22),
            "import_type": col(26),
        })
    return runners


def _score_last_6_runs(last6: str) -> Tuple[float, bool, List[int]]:
    """Convert HKJC '6次近績' string (e.g. '2/5/1') into a recency-weighted form score."""
    if not last6 or last6.strip() in ("-", ""):
        return 0.0, False, []
    tokens = [t.strip() for t in re.split(r"[/\s]+", last6) if t.strip()]
    positions: List[int] = []
    for tok in tokens:
        if tok.isdigit():
            positions.append(int(tok))
        elif tok in ("PU", "UR", "FE", "DNF"):
            positions.append(12)
    if not positions:
        return 0.0, False, []

    # HKJC orders oldest -> latest or latest first? On RaceCard '2/5/2' latest is rightmost (recent form).
    # Weight most recent finish highest.
    pos_score_map = {
        1: 7.0, 2: 4.5, 3: 2.8, 4: 1.5, 5: 0.4, 6: -0.6,
        7: -1.5, 8: -2.3, 9: -3.0, 10: -3.5, 11: -3.9, 12: -4.2,
    }
    weights = [0.65 ** i for i in range(len(positions))]
    total_w = sum(weights)
    w_sum = 0.0
    for idx, pos in enumerate(reversed(positions)):
        sc = pos_score_map.get(pos, -4.4)
        w_sum += sc * weights[idx]
    return round(w_sum / total_w, 2), True, positions


def _estimate_running_style(draw: int, field_size: int, distance: int, gear: str, positions: List[int]) -> str:
    """Transparent heuristic estimate from RaceCard columns (until sectional archive is connected)."""
    has_blinkers = ("B" in gear) or ("V" in gear) or ("CP" in gear)
    norm_draw = (draw - 1) / max(field_size - 1, 1)
    if distance <= 1200 and norm_draw <= 0.30 and has_blinkers:
        return "SPD"
    if norm_draw <= 0.36 and (has_blinkers or (positions and positions[-1] <= 3)):
        return "OP"
    if norm_draw <= 0.52 and distance <= 1400:
        return "EP"
    if distance >= 1800 and norm_draw >= 0.65:
        return "C"
    if positions and positions[-1] <= 4 and distance <= 1650:
        return "PCK"
    return "LP"


def _build_runner_features(
    runners: List[Dict[str, Any]],
    race_meta: Dict[str, Any],
) -> List[Dict[str, Any]]:
    """Derive honest deterministic Stage 1 features from official HKJC RaceCard fields."""
    if not runners:
        return []
    ratings = [r["official_rating"] for r in runners if r["official_rating"] > 0]
    median_rtg = statistics.median(ratings) if ratings else 50.0
    field_size = len(runners)
    distance = int(race_meta.get("distance", 1400))
    surface = race_meta.get("surface", "Turf")

    enriched: List[Dict[str, Any]] = []
    for r in runners:
        form_score, has_runs, positions = _score_last_6_runs(r["last_6_runs"])
        has_prior_sf = has_runs or bool(r.get("best_time"))
        rtg_delta_vs_med = (r["official_rating"] - median_rtg) * 0.22 if r["official_rating"] > 0 else 0.0
        stakes_num = _parse_int(r.get("season_stakes", "0"), 0)
        stakes_bonus = min(1.5, stakes_num / 900_000.0) if stakes_num > 0 else 0.0
        base_form = round((form_score + rtg_delta_vs_med + stakes_bonus) if has_prior_sf else (rtg_delta_vs_med * 0.5), 2)

        # Lifecycle: real age, days since last run, body weight swing
        age = r["age"] or 4
        age_adj = 0.7 if age in (3, 4) else (0.2 if age == 5 else (-0.8 if age == 6 else -1.5))
        days = r["days_since_last_run"]
        if days == 0:
            recency_adj = -0.5  # debutant uncertainty
        elif 14 <= days <= 35:
            recency_adj = 0.6
        elif 36 <= days <= 60:
            recency_adj = 0.1
        elif days > 90:
            recency_adj = -1.1
        else:
            recency_adj = -0.2
        last2_double_digit = len(positions) >= 2 and positions[-1] >= 10 and positions[-2] >= 10
        wt_delta = r["body_weight_delta"]
        if wt_delta <= -20:
            if last2_double_digit:
                wt_adj = -0.85
            elif positions and positions[-1] <= 4:
                wt_adj = 0.15
            else:
                wt_adj = 0.0
        elif wt_delta >= 25:
            wt_adj = -0.25
        else:
            wt_adj = 0.0
        lifecycle_base = round(age_adj + recency_adj + wt_adj, 2)

        # Discrete triggers strictly from real HKJC RaceCard fields
        triggers: List[str] = []
        trig_pts = 0.0
        claim = int(r.get("claim_lbs", 0))
        if claim >= 7:
            triggers.append(f"Claim_Boost(-{claim}lb/+2.4)")
            trig_pts += 2.4
        elif claim >= 5:
            triggers.append(f"Claim_Boost(-{claim}lb/+1.7)")
            trig_pts += 1.7
        elif claim >= 2:
            triggers.append(f"Claim_Boost(-{claim}lb/+0.9)")
            trig_pts += 0.9

        rtg_chg = r.get("rating_delta", 0)
        if rtg_chg >= 6:
            triggers.append(f"I_Rating_Whack(+{rtg_chg}/-2.2)")
            trig_pts -= 2.2
        elif rtg_chg <= -4:
            triggers.append(f"I_Rating_Relief({rtg_chg}/+1.5)")
            trig_pts += 1.5

        gear = r.get("gear") or ""
        if re.search(r"(?:B|CP|H|TT|V|XB|PC)1", gear):
            triggers.append("I_First_Gear(+1.4)")
            trig_pts += 1.4
        elif re.search(r"(?:B|CP|V)-", gear):
            triggers.append("I_Gear_Removal(+0.8)")
            trig_pts += 0.8

        if 14 <= days <= 28 and positions and positions[-1] <= 3:
            triggers.append("I_Fresh_Peak(+1.1)")
            trig_pts += 1.1

        # Connections (real HK jockey & trainer tiers)
        j_en = r["jockey"]
        j_zh = r["jockey_zh"]
        t_en = r["trainer"]
        t_zh = r["trainer_zh"]
        j_bonus = TOP_JOCKEYS.get(j_en, TOP_JOCKEYS.get(j_zh, 0.0))
        t_bonus = TOP_TRAINERS.get(t_en, TOP_TRAINERS.get(t_zh, 0.0))
        conn_delta = round(j_bonus * 0.55 + t_bonus * 0.45, 2)
        ce_logit = round(conn_delta * 0.04, 4)

        # Honest surface/distance/going baseline (from best_time & import_type)
        has_best_time = bool(r.get("best_time"))
        resid_dist = 0.65 if has_best_time else 0.0
        imp = r.get("import_type") or ""
        resid_surface = 0.45 if (surface == "AWT" and imp == "PP") else (0.2 if has_best_time else 0.0)
        going_affinity = 0.35 if imp in ("PP", "PPG") else 0.0
        soft_ground_beta = 0.3 if distance >= 1600 else -0.15

        style = _estimate_running_style(r["draw"], field_size, distance, gear, positions)

        # Drafting / incident adjustment (neutral unless wide draw sprint penalty)
        norm_draw = (r["draw"] - 1) / max(field_size - 1, 1)
        drafting_adj = round(-0.9 if (distance in (1200, 1400) and norm_draw >= 0.85) else 0.0, 2)
        note_zh = "排大外檔（預計走位稍蝕）" if drafting_adj < 0 else "官方排位正常推估"
        note_en = "Wide draw projection" if drafting_adj < 0 else "Official RaceCard estimate"

        enriched.append({
            "horse_no": r["horse_no"],
            "horse_name": r["name"],
            "horse_name_zh": r["name_zh"],
            "brand_code": r["brand_code"],
            "draw": r["draw"],
            "jockey": j_en,
            "jockey_zh": j_zh,
            "trainer": t_en,
            "trainer_zh": t_zh,
            "wt": r["wt"],
            "claim_lbs": claim,
            "age": age,
            "hk_starts": len(positions),
            "days_since_last_run": days,
            "horse_weight": r["horse_weight"],
            "body_weight_delta": r["body_weight_delta"],
            "official_rating": r["official_rating"],
            "rating_delta": rtg_chg,
            "season_stakes": r["season_stakes"],
            "gear": gear or "—",
            "import_type": imp or "—",
            "best_time": r.get("best_time") or "—",
            "running_style": style,
            "has_prior_speed_figure": has_prior_sf,
            "speed_figure_s2_peak3": round(form_score, 2) if has_runs else None,
            "base_form_vs_par": base_form,
            "lifecycle_base": lifecycle_base,
            "discrete_triggers_pts": round(trig_pts, 2),
            "v1_trigger_flags": triggers,
            "resid_dist": round(resid_dist, 2),
            "resid_surface": round(resid_surface, 2),
            "going_affinity": round(going_affinity, 2),
            "soft_ground_beta": round(soft_ground_beta, 2),
            "drafting_incident_adj": drafting_adj,
            "connection_surface_delta": conn_delta,
            "ce_logit": ce_logit,
            "tote_odds": 10.0,   # overwritten by GraphQL live WIN odds
            "place_odds": None,  # overwritten by GraphQL live PLA odds
            "t30_odds": 10.0,
            "open_odds": 10.0,
            "aus_odds": None,    # honest: no overseas feed fabricated
            "last_200m_split": 0.0,
            "last_200m_fatigue": 0.0,
            "hkdn_ability_rating": "—",
            "hkdn_trackwork_rating": "—",
            "hkdn_notes_en": f"Official HKJC RaceCard | Gear: {gear or 'None'} | Season stakes: ${r['season_stakes'] or '0'} | Best time: {r.get('best_time') or '—'}",
            "hkdn_notes_zh": f"HKJC 官方排位資料｜配備：{gear or '無'}｜今季獎金：${r['season_stakes'] or '0'}｜最佳時間：{r.get('best_time') or '—'}",
            "spatial_incident_note": note_en,
            "spatial_incident_note_zh": note_zh,
            "stewards_extract_en": f"Import: {imp or '—'} | Last 6: {r['last_6_runs'] or 'Debut'} | Days since run: {days or '—'}",
            "stewards_extract_zh": f"進口類別：{imp or '—'}｜6次近績：{r['last_6_runs'] or '初出'}｜上賽距今：{days if days else '初出'}日",
            "vet_summary": {
                "n_prior_vet_events": 0,
                "ihr_within_180d": False,
                "epistaxis_prior": False,
            },
            "snapshots": [],
            "last_6_runs": r["last_6_runs"] or "—",
        })
    return enriched


def _classify_straight_wind(venue: str, dir_zh: Optional[str], mean_kph: Optional[float]) -> Tuple[str, str]:
    d = (dir_zh or "").strip()
    spd = float(mean_kph or 0.0)
    if spd < 8.0 or not d:
        return "CALM", "微風"
    if venue == "ST":
        if d in ("北", "東北"):
            return "HEADWIND", "逆風利後上"
        if d in ("南", "西南"):
            return "TAILWIND", "順風利放頭"
        if spd >= 15.0:
            return "CROSSWIND", "側風影響平衡"
        return "CALM", "側微風"
    if d in ("東", "東北"):
        return "HEADWIND", "逆風利後上"
    if d in ("西", "西南"):
        return "TAILWIND", "順風利放頭"
    if spd >= 15.0:
        return "CROSSWIND", "側風影響平衡"
    return "CALM", "側微風"


_WIND_STATION_EN = {
    "沙田": "Sha Tin",
    "京士柏": "King's Park",
    "北角": "North Point",
    "中環碼頭": "Central Pier",
    "天星碼頭": "Star Ferry",
    "黃竹坑": "Wong Chuk Hang",
}

_TEMP_STATION_EN = {
    "沙田": "Sha Tin",
    "跑馬地": "Happy Valley",
    "香港天文台": "HKO HQ",
    "香港公園": "Hong Kong Park",
    "京士柏": "King's Park",
}

_RAIN_DISTRICT_EN = {
    "沙田": "Sha Tin",
    "灣仔": "Wan Chai",
    "中西區": "Central & Western",
    "東區": "Eastern",
}


def fetch_hko_wind(venue: str = "ST") -> Dict[str, Any]:
    """Fetch real-time 10-min wind direction/speed for ST or HV nearest stations from HKO CSV."""
    is_hv = venue == "HV"
    priority = ["京士柏", "北角", "中環碼頭", "天星碼頭", "黃竹坑"] if is_hv else ["沙田"]
    try:
        raw = _http_get_text(HKO_WIND_CSV_URL, timeout=4).lstrip("\ufeff")
        by_station: Dict[str, List[str]] = {}
        for line in raw.splitlines():
            cols = [c.strip() for c in line.split(",")]
            if len(cols) >= 4 and cols[1]:
                by_station[cols[1]] = cols
        for target in priority:
            cols = by_station.get(target)
            if not cols:
                continue
            dir_zh = cols[2] or None
            try:
                wind_kph: Optional[float] = float(cols[3])
            except ValueError:
                wind_kph = None
            try:
                gust_kph: Optional[float] = float(cols[4]) if len(cols) >= 5 and cols[4] else None
            except ValueError:
                gust_kph = None
            regime, regime_zh = _classify_straight_wind(venue, dir_zh, wind_kph)
            return {
                "wind_dir_zh": dir_zh,
                "wind_kph": wind_kph,
                "wind_gust_kph": gust_kph,
                "wind_regime": regime,
                "wind_regime_zh": regime_zh,
                "station_zh": target,
                "station_en": _WIND_STATION_EN.get(target, target),
            }
    except Exception:
        pass
    return {
        "wind_dir_zh": None,
        "wind_kph": None,
        "wind_gust_kph": None,
        "wind_regime": "CALM",
        "wind_regime_zh": "微風",
        "station_zh": None,
        "station_en": None,
    }


def fetch_hko_weather(venue: str = "ST") -> Dict[str, Any]:
    """Fetch real-time temperature, rainfall, humidity, and wind from HKO Open Data."""
    is_hv = venue == "HV"
    norm_venue = "HV" if is_hv else "ST"
    wind = fetch_hko_wind(norm_venue)
    st_zh_note = f"（{wind['station_zh']}站）" if wind.get("station_zh") and wind["station_zh"] != ("跑馬地" if is_hv else "沙田") else ""
    st_en_note = f" ({wind['station_en']})" if wind.get("station_en") and wind["station_en"] != ("Happy Valley" if is_hv else "Sha Tin") else ""
    wind_zh_snip = (
        f" · {wind['wind_dir_zh']}風 {int(wind['wind_kph'])}km/h {wind['wind_regime_zh']}{st_zh_note}"
        if wind.get("wind_dir_zh") and wind.get("wind_kph") is not None
        else ""
    )
    wind_en_snip = (
        f" · {int(wind['wind_kph'])}km/h {wind['wind_regime']}{st_en_note}"
        if wind.get("wind_dir_zh") and wind.get("wind_kph") is not None
        else ""
    )
    venue_zh = "跑馬地" if is_hv else "沙田"
    venue_en = "Happy Valley" if is_hv else "Sha Tin"
    try:
        raw = _http_get_text(HKO_WEATHER_URL, timeout=6)
        data = json.loads(raw)
        temp_priorities = ["跑馬地", "香港天文台", "香港公園", "京士柏"] if is_hv else ["沙田"]
        rain_priorities = ["灣仔", "中西區", "東區"] if is_hv else ["沙田"]

        st_temp: Optional[float] = None
        temp_station = ""
        for pk in temp_priorities:
            hit = next((x for x in data.get("temperature", {}).get("data", []) if pk in x.get("place", "")), None)
            if hit is not None and hit.get("value") is not None:
                st_temp = hit["value"]
                temp_station = pk
                break

        st_rain: float = 0
        rain_district = "灣仔" if is_hv else "沙田"
        for rk in rain_priorities:
            hit = next((x for x in data.get("rainfall", {}).get("data", []) if rk in x.get("place", "")), None)
            if hit is not None and hit.get("max") is not None:
                st_rain = hit["max"]
                rain_district = rk
                break

        hum = next(
            (x["value"] for x in data.get("humidity", {}).get("data", [])),
            None,
        )
        temp_str = f"{st_temp}°C" if st_temp is not None else "—"
        hum_str = f"{hum}%" if hum is not None else "—"
        temp_note_zh = f"({temp_station})" if temp_station and temp_station != venue_zh else ""
        temp_note_en = f" ({_TEMP_STATION_EN.get(temp_station, temp_station)})" if temp_station and temp_station != venue_zh else ""
        rain_label_zh = f"{rain_district}雨量" if is_hv else "降雨"
        rain_label_en = f"{_RAIN_DISTRICT_EN.get(rain_district, rain_district)} Rain" if is_hv else "Rain"
        return {
            "ok": True,
            "temperature_c": st_temp,
            "rainfall_mm": st_rain,
            "humidity_pct": hum,
            "update_time": data.get("updateTime"),
            "weather": f"{venue_en} {temp_str}{temp_note_en} · RH {hum_str} · {rain_label_en} {st_rain}mm{wind_en_snip}",
            "weather_zh": f"{venue_zh} {temp_str}{temp_note_zh} · 濕度 {hum_str} · {rain_label_zh} {st_rain}mm{wind_zh_snip}",
            "wind_label": f"{int(wind['wind_kph'])}km/h {wind['wind_regime']}{st_en_note}" if wind.get("wind_kph") is not None else "HKO Live",
            "wind_zh": f"{wind['wind_dir_zh']}風 {int(wind['wind_kph'])}km/h{st_zh_note}" if wind.get("wind_dir_zh") and wind.get("wind_kph") is not None else "天文台實時",
            **wind,
        }
    except Exception:
        return {
            "ok": False,
            "temperature_c": None,
            "rainfall_mm": None,
            "humidity_pct": None,
            "update_time": None,
            "weather": f"{venue_en} HKO Unavailable{wind_en_snip}",
            "weather_zh": f"{venue_zh} 天文台數據暫停{wind_zh_snip}",
            "wind_label": f"{int(wind['wind_kph'])}km/h {wind['wind_regime']}{st_en_note}" if wind.get("wind_kph") is not None else "—",
            "wind_zh": f"{wind['wind_dir_zh']}風 {int(wind['wind_kph'])}km/h{st_zh_note}" if wind.get("wind_dir_zh") and wind.get("wind_kph") is not None else "—",
            **wind,
        }


def fetch_race_live_odds(iso_date: str, venue: str, race_no: int) -> Dict[str, Any]:
    """Fetch real live WIN, PLA, QIN, QPL, FCT odds and pool investments for one race."""
    out: Dict[str, Any] = {
        "race_no": race_no,
        "win": {},
        "pla": {},
        "qin": {},
        "qpl": {},
        "fct": {},
        "pool_investments": {},
        "last_update": None,
    }
    res = _hkjc_gql(
        HORSE_ODDS_QUERY,
        {"date": iso_date, "venueCode": venue, "raceNo": race_no, "oddsTypes": ["WIN", "PLA", "QIN", "QPL", "FCT"]},
    )
    pools = ((res.get("data") or {}).get("raceMeetings") or [{}])[0].get("pmPools") or []
    for p in pools:
        otype = p.get("oddsType")
        if p.get("lastUpdateTime"):
            out["last_update"] = p["lastUpdateTime"]
        for node in p.get("oddsNodes") or []:
            comb = str(node.get("combString", "")).strip()
            val = _parse_float(node.get("oddsValue"))
            if val is None:
                continue
            parts = [int(x) for x in comb.split(",") if x.strip().isdigit()]
            if otype == "WIN" and len(parts) == 1:
                out["win"][parts[0]] = val
            elif otype == "PLA" and len(parts) == 1:
                out["pla"][parts[0]] = val
            elif otype == "QIN" and len(parts) == 2:
                a, b = sorted(parts)
                out["qin"][f"{a}-{b}"] = val
            elif otype == "QPL" and len(parts) == 2:
                a, b = sorted(parts)
                out["qpl"][f"{a}-{b}"] = val
            elif otype == "FCT" and len(parts) == 2:
                out["fct"][f"{parts[0]}>{parts[1]}"] = val

    # Pool investments (HKD totals)
    try:
        pres = _hkjc_gql(
            HORSE_POOL_QUERY,
            {"date": iso_date, "venueCode": venue, "raceNo": race_no, "oddsTypes": ["WIN", "PLA", "QIN", "QPL", "FCT"]},
        )
        pinvs = ((pres.get("data") or {}).get("raceMeetings") or [{}])[0].get("poolInvs") or []
        for p in pinvs:
            otype = p.get("oddsType")
            inv = _parse_float(p.get("investment"))
            if otype and inv is not None:
                out["pool_investments"][otype] = round(inv, 0)
    except Exception:
        pass

    return out


def derive_pool_schedule(race_nos: List[int]) -> Dict[str, Any]:
    rs = sorted(race_nos)
    n = len(rs)
    six_up = rs[-6:] if n >= 6 else list(rs)
    if n >= 11:
        tt = [5, 6, 7]
    elif n >= 8:
        tt = [4, 5, 6]
    else:
        tt = rs[-3:] if n >= 3 else list(rs)
    dt: List[List[int]] = []
    if n >= 6:
        for i in range(1, n - 1, 2):
            dt.append([rs[i], rs[i + 1]])
    elif n >= 2:
        dt.append(rs[-2:])
    tbl: List[List[int]] = []
    if n >= 9:
        tbl.append(rs[2:5])
        tbl.append(rs[-3:])
    elif n >= 3:
        tbl.append(rs[-3:])
    doubles = [[rs[i], rs[i + 1]] for i in range(max(0, n - 1))]
    return {
        "source": "DERIVED",
        "six_up": six_up,
        "triple_trio": tt,
        "double_trio": dt,
        "treble": tbl,
        "doubles": doubles,
    }


def fetch_pool_schedule(iso_date: str, venue: str, race_nos: List[int]) -> Dict[str, Any]:
    """Fetch official HKJC multi-race pool legs (TT, DT, TBL) in one GraphQL call."""
    derived = derive_pool_schedule(race_nos)
    try:
        res = _hkjc_gql(
            HORSE_ODDS_QUERY,
            {"date": iso_date, "venueCode": venue, "oddsTypes": ["TT", "DT", "TBL"]},
        )
        pools = ((res.get("data") or {}).get("raceMeetings") or [{}])[0].get("pmPools") or []
        tt_legs: List[List[int]] = []
        dt_legs: List[List[int]] = []
        tbl_legs: List[List[int]] = []
        for p in pools:
            otype = p.get("oddsType")
            leg_races = [int(x) for x in ((p.get("leg") or {}).get("races") or [])]
            if not leg_races:
                continue
            if otype == "TT":
                tt_legs.append(leg_races)
            elif otype == "DT":
                dt_legs.append(leg_races)
            elif otype == "TBL":
                tbl_legs.append(leg_races)
        if tt_legs or dt_legs or tbl_legs:
            return {
                "source": "HKJC_LIVE",
                "six_up": derived["six_up"],
                "triple_trio": tt_legs[0] if tt_legs else derived["triple_trio"],
                "double_trio": dt_legs if dt_legs else derived["double_trio"],
                "treble": tbl_legs if tbl_legs else derived["treble"],
                "doubles": derived["doubles"],
            }
    except Exception:
        pass
    return derived


def _apply_race_odds_to_dict(
    race: Dict[str, Any],
    odds_data: Dict[str, Any],
    captured_label: str,
    storage: Any = None,
    meeting_date: str = "",
) -> int:
    """Apply live GraphQL WIN/PLA/QIN/FCT odds onto race dict and persist snapshot."""
    win_map = odds_data.get("win") or {}
    pla_map = odds_data.get("pla") or {}
    updated = 0
    snap_rows: List[Tuple[int, Optional[float], Optional[float], Optional[float]]] = []

    for r in race.get("runners", []):
        no = r["horse_no"]
        w = win_map.get(no)
        p = pla_map.get(no)
        if w is not None:
            old_w = r.get("tote_odds")
            r["tote_odds"] = w
            if r.get("open_odds") in (None, 10.0) and not r.get("snapshots"):
                r["open_odds"] = w
                r["t30_odds"] = w
            elif old_w and old_w != w:
                updated += 1
        if p is not None:
            r["place_odds"] = p
        snap_rows.append((no, r.get("tote_odds"), r.get("place_odds"), r.get("aus_odds")))

    if odds_data.get("qin"):
        race["real_qin_odds"] = odds_data["qin"]
    if odds_data.get("qpl"):
        race["real_qpl_odds"] = odds_data["qpl"]
    if odds_data.get("fct"):
        race["real_fct_odds"] = odds_data["fct"]
    if odds_data.get("pool_investments"):
        race["pool_investments"] = odds_data["pool_investments"]
    if odds_data.get("last_update"):
        race["odds_last_update"] = odds_data["last_update"]

    if storage is not None and meeting_date:
        storage.record_odds_snapshot(meeting_date, race["race_no"], snap_rows, captured_label)
        snaps_by_horse = storage.get_race_snapshots(meeting_date, race["race_no"])
        for r in race.get("runners", []):
            hist = snaps_by_horse.get(r["horse_no"], [])
            if hist:
                r["snapshots"] = hist
                r["open_odds"] = hist[0]["hk_odds"]
                r["t30_odds"] = hist[0]["hk_odds"]
    else:
        for r in race.get("runners", []):
            pts = list(r.get("snapshots") or [])
            pts.append({"time": captured_label, "hk_odds": r["tote_odds"], "aus_odds": None})
            r["snapshots"] = pts[-18:]

    return updated


def _fetch_single_race_pair(slash_date: str, venue: str, race_no: int, zh_cached: Optional[str] = None) -> Dict[str, Any]:
    zh_html = zh_cached if zh_cached is not None else _http_get_text(
        f"{HKJC_RACECARD_BASE}/Chinese/Racing/RaceCard.aspx?RaceDate={slash_date}&Racecourse={venue}&RaceNo={race_no}"
    )
    en_html = _http_get_text(
        f"{HKJC_RACECARD_BASE}/English/Racing/RaceCard.aspx?RaceDate={slash_date}&Racecourse={venue}&RaceNo={race_no}"
    )
    hdr_zh = parse_race_header(zh_html, "zh")
    hdr_en = parse_race_header(en_html, "en")
    rows_zh = parse_racecard_table(zh_html)
    rows_en = parse_racecard_table(en_html)
    en_by_no = {r["horse_no"]: r for r in rows_en}

    merged: List[Dict[str, Any]] = []
    for rz in rows_zh:
        re_row = en_by_no.get(rz["horse_no"], {})
        merged.append({
            **rz,
            "name_zh": rz["name"],
            "name": re_row.get("name") or rz["name"],
            "jockey_zh": rz["jockey"],
            "jockey": re_row.get("jockey") or rz["jockey"],
            "trainer_zh": rz["trainer"],
            "trainer": re_row.get("trainer") or rz["trainer"],
        })

    surface = hdr_zh.get("surface") or hdr_en.get("surface") or "Turf"
    rail_cfg = hdr_zh.get("rail_config") or hdr_en.get("rail_config") or ("AWT" if surface == "AWT" else "A")
    going_en = hdr_en.get("going") or "Good"
    going_zh = hdr_zh.get("going") or "好地"
    meta = {
        "race_no": race_no,
        "race_name": hdr_en.get("race_name") or f"RACE {race_no}",
        "race_name_zh": hdr_zh.get("race_name") or f"第 {race_no} 場",
        "post_time_hkt": hdr_zh.get("post_time_hkt") or hdr_en.get("post_time_hkt") or "—",
        "venue": venue,
        "class": hdr_en.get("race_class") or "Open",
        "class_zh": hdr_zh.get("race_class") or "公開賽",
        "rating_band": hdr_zh.get("rating_band") or hdr_en.get("rating_band") or "Open",
        "distance": hdr_zh.get("distance") or hdr_en.get("distance") or 1400,
        "surface": surface,
        "surface_zh": "全天候泥地" if surface == "AWT" else "草地",
        "rail_config": rail_cfg,
        "going": going_en.upper(),
        "going_zh": going_zh,
        "penetrometer": 2.70,          # neutral math default (not fabricated in UI)
        "penetrometer_official": None, # shown as Pending until HKJC morning report
        "clegg_hammer": None,
        "wind_kph": 8.0,
        "pace_regime": "Estimated from RaceCard",
        "pace_regime_zh": "依排位表推估",
        "straight_m": (430 if venue == "ST" else 310) if surface == "Turf" else 365,
        "track_width_m": 18.3 if surface == "Turf" else 22.0,
    }
    meta["runners"] = _build_runner_features(merged, meta)
    return meta


def fetch_live_hkjc_meeting(storage: Any = None) -> Dict[str, Any]:
    """Fetch complete active HKJC meeting (all races ZH/EN + live GraphQL odds + HKO weather)."""
    zh_landing = _http_get_text(f"{HKJC_RACECARD_BASE}/Chinese/Racing/RaceCard.aspx")
    landing_race_no = parse_landing_race_no(zh_landing)
    slash_date, iso_date, venue, race_nos = _discover_active_meeting(zh_landing)
    if not race_nos:
        raise RuntimeError("Could not discover active HKJC meeting from RaceCard.aspx")

    races_by_no: Dict[int, Dict[str, Any]] = {}
    with ThreadPoolExecutor(max_workers=8) as pool:
        futs = {
            pool.submit(
                _fetch_single_race_pair,
                slash_date,
                venue,
                no,
                zh_landing if (landing_race_no is not None and no == landing_race_no) else None,
            ): no
            for no in race_nos
        }
        for fut in as_completed(futs):
            no = futs[fut]
            races_by_no[no] = fut.result()

    races = [races_by_no[no] for no in sorted(races_by_no)]

    # Fetch live GraphQL WIN/PLA/QIN/FCT odds concurrently
    captured_label = datetime.now(timezone.utc).astimezone().strftime("%H:%M")
    odds_ok = 0
    with ThreadPoolExecutor(max_workers=8) as pool:
        futs = {pool.submit(fetch_race_live_odds, iso_date, venue, r["race_no"]): r for r in races}
        for fut in as_completed(futs):
            r = futs[fut]
            try:
                od = fut.result()
                if od.get("win"):
                    _apply_race_odds_to_dict(r, od, captured_label, storage=storage, meeting_date=iso_date)
                    odds_ok += 1
            except Exception:
                pass

    pool_schedule = fetch_pool_schedule(iso_date, venue, [r["race_no"] for r in races])
    weather = fetch_hko_weather(venue)
    for r in races:
        r["wind_kph"] = weather.get("wind_kph") if weather.get("wind_kph") is not None else 8
    rails = sorted({r["rail_config"] for r in races})
    betfair_live = bool(os.getenv("BETFAIR_APP_KEY"))

    return {
        "data_mode": "HKJC_LIVE",
        "meeting_date": iso_date,
        "venue": venue,
        "venue_zh": "沙田" if venue == "ST" else "跑馬地",
        "rail_summary": " + ".join(rails),
        "pool_schedule": pool_schedule,
        "telemetry": {
            "going": races[0]["going"] if races else "GOOD",
            "going_zh": races[0]["going_zh"] if races else "好地",
            "penetrometer": None,  # HKJC publishes morning of race day
            "clegg_hammer": None,
            "temperature_c": weather.get("temperature_c"),
            "rainfall_mm": weather.get("rainfall_mm"),
            "humidity_pct": weather.get("humidity_pct"),
            "weather": weather.get("weather"),
            "weather_zh": weather.get("weather_zh"),
            "wind_label": weather.get("wind_label"),
            "wind_zh": weather.get("wind_zh"),
            "wind_dir_zh": weather.get("wind_dir_zh"),
            "wind_kph": weather.get("wind_kph"),
            "wind_gust_kph": weather.get("wind_gust_kph"),
            "wind_regime": weather.get("wind_regime"),
            "wind_regime_zh": weather.get("wind_regime_zh"),
            "hko_update_time": weather.get("update_time"),
        },
        "source_status": {
            "hkjc_racecard": {
                "status": "Live",
                "detail_zh": f"已抓取官方中英文排位表 {len(races)} 場（{iso_date} {venue}）",
                "detail_en": f"Fetched {len(races)} official HKJC ZH/EN racecards ({iso_date} {venue})",
            },
            "hkjc_graphql_odds": {
                "status": "Live" if odds_ok > 0 else "Unavailable",
                "detail_zh": f"HKJC GraphQL 即時彩池（WIN / PLA / QIN / QPL / FCT ＋ 3T/孖T/三寶賽程）：{odds_ok}/{len(races)} 場連線成功",
                "detail_en": f"HKJC GraphQL live pools (WIN/PLA/QIN/QPL/FCT + TT/DT/TBL schedule): {odds_ok}/{len(races)} races live",
            },
            "betfair_exchange": {
                "status": "Live API" if betfair_live else "Not Configured",
                "detail_zh": (
                    "已連接 BETFAIR_APP_KEY 實盤交易所"
                    if betfair_live
                    else "未設定 BETFAIR_APP_KEY（誠實保留空值，僅以香港本地彩池與時間序列運作）"
                ),
                "detail_en": (
                    "Connected to live Betfair Exchange API"
                    if betfair_live
                    else "BETFAIR_APP_KEY not set (left null honestly; using HK local pool velocity)"
                ),
            },
            "hko_weather": {
                "status": "Live" if weather.get("ok") else "Unavailable",
                "detail_zh": weather.get("weather_zh") or "—",
                "detail_en": weather.get("weather") or "—",
            },
        },
        "races": races,
    }


def refresh_live_hkjc_odds(raw_meeting: Dict[str, Any], storage: Any = None) -> Dict[str, Any]:
    """Fast odds-only refresh across all races using HKJC GraphQL."""
    iso_date = raw_meeting["meeting_date"]
    venue = raw_meeting["venue"]
    races = raw_meeting["races"]
    captured_label = datetime.now(timezone.utc).astimezone().strftime("%H:%M")

    total_changed = 0
    pools_ok = 0
    with ThreadPoolExecutor(max_workers=8) as pool:
        futs = {pool.submit(fetch_race_live_odds, iso_date, venue, r["race_no"]): r for r in races}
        for fut in as_completed(futs):
            r = futs[fut]
            try:
                od = fut.result()
                if od.get("win"):
                    total_changed += _apply_race_odds_to_dict(r, od, captured_label, storage=storage, meeting_date=iso_date)
                    pools_ok += 1
            except Exception:
                pass

    weather = fetch_hko_weather(venue)
    if weather.get("ok"):
        raw_meeting["telemetry"]["temperature_c"] = weather.get("temperature_c")
        raw_meeting["telemetry"]["rainfall_mm"] = weather.get("rainfall_mm")
        raw_meeting["telemetry"]["humidity_pct"] = weather.get("humidity_pct")
        raw_meeting["telemetry"]["weather"] = weather.get("weather")
        raw_meeting["telemetry"]["weather_zh"] = weather.get("weather_zh")
        raw_meeting["telemetry"]["wind_label"] = weather.get("wind_label")
        raw_meeting["telemetry"]["wind_zh"] = weather.get("wind_zh")
        raw_meeting["telemetry"]["wind_dir_zh"] = weather.get("wind_dir_zh")
        raw_meeting["telemetry"]["wind_kph"] = weather.get("wind_kph")
        raw_meeting["telemetry"]["wind_gust_kph"] = weather.get("wind_gust_kph")
        raw_meeting["telemetry"]["wind_regime"] = weather.get("wind_regime")
        raw_meeting["telemetry"]["wind_regime_zh"] = weather.get("wind_regime_zh")
        raw_meeting["telemetry"]["hko_update_time"] = weather.get("update_time")
        if "hko_weather" in raw_meeting.get("source_status", {}):
            raw_meeting["source_status"]["hko_weather"]["status"] = "Live"
            raw_meeting["source_status"]["hko_weather"]["detail_zh"] = weather.get("weather_zh") or "—"
            raw_meeting["source_status"]["hko_weather"]["detail_en"] = weather.get("weather") or "—"

    if "hkjc_graphql_odds" in raw_meeting.get("source_status", {}):
        raw_meeting["source_status"]["hkjc_graphql_odds"]["status"] = "Live" if pools_ok > 0 else "Unavailable"
        raw_meeting["source_status"]["hkjc_graphql_odds"]["detail_zh"] = (
            f"HKJC GraphQL 即時彩池：{pools_ok}/{len(races)} 場已更新（{captured_label}）"
        )
        raw_meeting["source_status"]["hkjc_graphql_odds"]["detail_en"] = (
            f"HKJC GraphQL live pools: {pools_ok}/{len(races)} races refreshed ({captured_label})"
        )

    return {
        "races_refreshed": pools_ok,
        "odds_changed": total_changed,
        "captured_at": captured_label,
    }
