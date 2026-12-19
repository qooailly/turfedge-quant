"""HKJC advanced data ingestion: real running positions, 400m/200m sectionals & barrier trials.

Mirrors worker/src/hkjcAdvanced.ts for full local Python parity.
"""

from __future__ import annotations

import json
import re
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from html import unescape
from typing import Any, Dict, List, Optional, Set, Tuple

HKJC_HORSE_URL = "https://racing.hkjc.com/zh-hk/local/information/horse?horseno="
HKJC_SECTIONAL_URL = "https://racing.hkjc.com/zh-hk/local/information/displaysectionaltime"
HKJC_BT_URL = "https://racing.hkjc.com/zh-hk/local/information/btresult"
USER_AGENT = (
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"
)

HORSE_TTL_S = 36 * 3600
BT_TTL_S = 18 * 3600


def _strip_tags(raw: str) -> str:
    return re.sub(r"\s+", " ", unescape(re.sub(r"<[^>]+>", " ", raw))).strip()


def _median(nums: List[float]) -> Optional[float]:
    if not nums:
        return None
    s = sorted(nums)
    mid = len(s) // 2
    val = (s[mid - 1] + s[mid]) / 2.0 if len(s) % 2 == 0 else s[mid]
    return round(val, 3)


def _avg(nums: List[float]) -> Optional[float]:
    if not nums:
        return None
    return round(sum(nums) / len(nums), 3)


def _fetch_text(url: str, timeout: int = 18) -> str:
    req = urllib.request.Request(
        url,
        headers={
            "User-Agent": USER_AGENT,
            "Accept": "text/html,application/xhtml+xml;q=0.9,*/*;q=0.8",
        },
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.read().decode("utf-8", "replace")


def parse_horse_history_html(brand_code: str, html: str) -> Dict[str, Any]:
    tables = re.findall(r"<table[^>]*>[\s\S]*?</table>", html, re.I)
    target = ""
    for tb in tables:
        if "沿途" in tb and "走位" in tb and "完成" in tb:
            target = tb
            break
    if not target:
        return {
            "brand_code": brand_code,
            "runs_parsed": 0,
            "true_running_style": None,
            "avg_early_pos_pct": None,
            "avg_mid_pos_pct": None,
            "avg_finish_gain": None,
            "recent_running_positions": "",
            "recent_races": [],
        }

    rows = re.findall(r"<tr[^>]*>[\s\S]*?</tr>", target, re.I)
    early_pcts: List[float] = []
    mid_pcts: List[float] = []
    gains: List[float] = []
    pos_strings: List[str] = []
    recent_races: List[Dict[str, Any]] = []
    seen_keys: Set[str] = set()
    runs_parsed = 0

    for row in rows:
        raw_cells = re.findall(r"<td[^>]*>[\s\S]*?</td>", row, re.I)
        if len(raw_cells) < 15:
            continue
        cells = [_strip_tags(c) for c in raw_cells]
        dist_m = re.search(r"\d+", cells[4].replace(",", ""))
        dist = int(dist_m.group(0)) if dist_m else 0
        pos_nums = [int(n) for n in re.findall(r"\d+", cells[14]) if 1 <= int(n) <= 16]

        link_m = re.search(
            r"localresults\?racedate=(\d{4})/(\d{2})/(\d{2})[^\"]*?RaceNo=(\d+)",
            raw_cells[0],
            re.I,
        )
        if link_m and len(recent_races) < 3:
            iso_date = f"{link_m.group(1)}-{link_m.group(2)}-{link_m.group(3)}"
            rno = int(link_m.group(4))
            key = f"{iso_date}:R{rno}"
            if key not in seen_keys and rno >= 1:
                seen_keys.add(key)
                recent_races.append({"date": iso_date, "race_no": rno, "dist": dist})

        if len(pos_nums) >= 2:
            runs_parsed += 1
            if runs_parsed <= 5:
                field_est = min(14, max(12, max(pos_nums)))
                denom = max(field_est - 1, 1)
                first = pos_nums[0]
                mid = pos_nums[(len(pos_nums) - 1) // 2]
                last = pos_nums[-1]
                early_pcts.append((first - 1) / denom)
                mid_pcts.append((mid - 1) / denom)
                gains.append(float(first - last))
            if len(pos_strings) < 3:
                pos_strings.append("-".join(str(x) for x in pos_nums))

        if runs_parsed >= 6 and len(recent_races) >= 3:
            break

    avg_early = _avg(early_pcts)
    style = None
    if avg_early is not None:
        if avg_early <= 0.16:
            style = "SPD"
        elif avg_early <= 0.30:
            style = "OP"
        elif avg_early <= 0.45:
            style = "EP"
        elif avg_early <= 0.62:
            style = "PCK"
        elif avg_early <= 0.80:
            style = "LP"
        else:
            style = "C"

    return {
        "brand_code": brand_code,
        "runs_parsed": runs_parsed,
        "true_running_style": style,
        "avg_early_pos_pct": avg_early,
        "avg_mid_pos_pct": _avg(mid_pcts),
        "avg_finish_gain": _avg(gains),
        "recent_running_positions": " | ".join(pos_strings),
        "recent_races": recent_races,
    }


def parse_sectional_time_html(html: str) -> Dict[str, Any]:
    tables = re.findall(r"<table[^>]*>[\s\S]*?</table>", html, re.I)
    target = ""
    for tb in tables:
        if "過終點" in tb:
            target = tb
            break
    if not target:
        return {
            "hasData": False,
            "distance": None,
            "median_first_sec": None,
            "median_final_400m": None,
            "median_last_200m": None,
            "entries": {},
        }

    dist_m = re.search(r"(\d{4})米", html)
    distance = int(dist_m.group(1)) if dist_m else None
    rows = re.findall(r"<tr[^>]*>[\s\S]*?</tr>", target, re.I)
    entries: Dict[str, Dict[str, Optional[float]]] = {}
    first_secs: List[float] = []
    final_400s: List[float] = []
    last_200s: List[float] = []

    for row in rows:
        raw_cells = re.findall(r"<td[^>]*>[\s\S]*?</td>", row, re.I)
        if len(raw_cells) < 6:
            continue
        cells = [_strip_tags(c) for c in raw_cells]
        bm = re.search(r"\(([A-Z]\d{3})\)", cells[2])
        if not bm:
            continue
        brand = bm.group(1)

        sec_cells = [c for c in cells[3:-1] if re.search(r"\d{2}\.\d{2}", c)]
        if not sec_cells:
            continue

        fm = re.findall(r"\d{2}\.\d{2}", sec_cells[0])
        first_sec = float(fm[0]) if fm else None
        lm = re.findall(r"\d{2}\.\d{2}", sec_cells[-1])
        final_400m: Optional[float] = None
        penult_200m: Optional[float] = None
        last_200m: Optional[float] = None
        fatigue_200m: Optional[float] = None
        if len(lm) >= 3:
            final_400m = float(lm[0])
            penult_200m = float(lm[1])
            last_200m = float(lm[2])
            fatigue_200m = round(last_200m - penult_200m, 3)
        elif len(lm) >= 1:
            final_400m = float(lm[0])

        if first_sec is not None and 10 <= first_sec <= 40:
            first_secs.append(first_sec)
        if final_400m is not None and 19 <= final_400m <= 30:
            final_400s.append(final_400m)
        if last_200m is not None and 9.5 <= last_200m <= 16:
            last_200s.append(last_200m)

        entries[brand] = {
            "first_sec": first_sec,
            "final_400m": final_400m,
            "penult_200m": penult_200m,
            "last_200m": last_200m,
            "fatigue_200m": fatigue_200m,
            "early_vs_field": None,
            "closing_400m_vs_field": None,
        }

    med_first = _median(first_secs)
    med_final = _median(final_400s)
    med_last200 = _median(last_200s)

    for e in entries.values():
        if med_first is not None and e["first_sec"] is not None and 10 <= e["first_sec"] <= 40:
            e["early_vs_field"] = round(med_first - e["first_sec"], 3)
        if med_final is not None and e["final_400m"] is not None and 19 <= e["final_400m"] <= 30:
            e["closing_400m_vs_field"] = round(med_final - e["final_400m"], 3)

    return {
        "hasData": bool(entries),
        "distance": distance,
        "median_first_sec": med_first,
        "median_final_400m": med_final,
        "median_last_200m": med_last200,
        "entries": entries,
    }


def parse_barrier_trials_html(html: str) -> Dict[str, Dict[str, Optional[str]]]:
    dm = re.search(r"(\d{2})/(\d{2})/(\d{4})", html)
    default_date = f"{dm.group(3)}-{dm.group(2)}-{dm.group(1)}" if dm else None
    out: Dict[str, Dict[str, Optional[str]]] = {}
    for tb in re.findall(r"<table[^>]*>[\s\S]*?</table>", html, re.I):
        if "沿途走勢評述" not in tb and not ("沿途" in tb and "走位" in tb):
            continue
        for row in re.findall(r"<tr[^>]*>[\s\S]*?</tr>", tb, re.I):
            raw_cells = re.findall(r"<td[^>]*>[\s\S]*?</td>", row, re.I)
            if len(raw_cells) < 9:
                continue
            cells = [_strip_tags(c) for c in raw_cells]
            bm = re.search(r"\(([A-Z]\d{3})\)", cells[0])
            if not bm:
                continue
            brand = bm.group(1)
            if brand in out:
                continue
            bt_pos = re.sub(r"\s+", "-", cells[6]).strip() or None
            bt_time = cells[7].strip() or None
            bt_comment = (cells[9] if len(cells) > 9 else cells[-1]).strip() or None
            out[brand] = {
                "brand_code": brand,
                "bt_date": default_date,
                "bt_pos": bt_pos,
                "bt_time": bt_time,
                "bt_comment_zh": bt_comment,
            }
    return out


def _compute_coverage(meeting: Dict[str, Any], adv_map: Dict[str, Dict[str, Any]]) -> Dict[str, int]:
    total = hist = sec = bt = 0
    for race in meeting.get("races", []):
        for r in race.get("runners", []):
            total += 1
            ap = adv_map.get(r.get("brand_code", ""))
            if not ap:
                continue
            if int(ap.get("runs_parsed") or 0) > 0:
                hist += 1
            if int(ap.get("sectional_runs_count") or 0) > 0:
                sec += 1
            if ap.get("bt_comment_zh") or ap.get("bt_time"):
                bt += 1
    return {
        "total_runners": total,
        "history_parsed": hist,
        "sectional_synced": sec,
        "barrier_trials_matched": bt,
    }


def attach_advanced_profiles(
    meeting: Dict[str, Any],
    adv_map: Dict[str, Dict[str, Any]],
) -> Dict[str, int]:
    cov = _compute_coverage(meeting, adv_map)
    for race in meeting.get("races", []):
        for r in race.get("runners", []):
            row = adv_map.get(r.get("brand_code", ""))
            if not row:
                r["style_source"] = "ESTIMATED"
                continue
            sec_runs = int(row.get("sectional_runs_count") or 0)
            runs_parsed = int(row.get("runs_parsed") or 0)
            ds = "HKJC_SECTIONAL" if sec_runs > 0 else ("HKJC_HISTORY" if runs_parsed > 0 else "ESTIMATED")
            ap = {
                "data_source": ds,
                "runs_parsed": runs_parsed,
                "sectional_runs": sec_runs,
                "avg_early_pos_pct": row.get("avg_early_pos_pct"),
                "avg_mid_pos_pct": row.get("avg_mid_pos_pct"),
                "avg_finish_gain": row.get("avg_finish_gain"),
                "recent_running_positions": row.get("recent_running_positions") or "",
                "avg_early_400m_vs_field": row.get("avg_early_400m_vs_field"),
                "avg_final_400m_s": row.get("avg_final_400m_s"),
                "avg_final_400m_vs_field": row.get("avg_final_400m_vs_field"),
                "avg_last_200m_s": row.get("avg_last_200m_s"),
                "avg_last_200m_fatigue": row.get("avg_last_200m_fatigue"),
                "bt_date": row.get("bt_date"),
                "bt_pos": row.get("bt_pos"),
                "bt_time": row.get("bt_time"),
                "bt_comment_zh": row.get("bt_comment_zh"),
            }
            r["advanced_profile"] = ap
            if runs_parsed > 0 and row.get("true_running_style"):
                r["running_style"] = row["true_running_style"]
                r["style_source"] = "HKJC_HISTORY"
            else:
                r["style_source"] = "ESTIMATED"
            if row.get("avg_last_200m_s"):
                r["last_200m_split"] = float(row["avg_last_200m_s"])
            if row.get("avg_last_200m_fatigue") is not None:
                r["last_200m_fatigue"] = float(row["avg_last_200m_fatigue"])
            parts_zh = []
            if ap["recent_running_positions"]:
                parts_zh.append(f"實測沿途走位: {ap['recent_running_positions']}")
            if ap["avg_final_400m_s"] is not None:
                vs = ap["avg_final_400m_vs_field"]
                vs_txt = f"（vs同場 {vs:+.2f}s）" if vs is not None else ""
                parts_zh.append(f"均末段400m {ap['avg_final_400m_s']:.2f}s{vs_txt}")
            if ap["bt_comment_zh"]:
                parts_zh.append(f"試閘({ap['bt_date'] or '近期'}): {ap['bt_comment_zh']}")
            if parts_zh:
                r["spatial_incident_note_zh"] = " · ".join(parts_zh)

    meeting["advanced_coverage"] = cov
    meeting.setdefault("source_status", {})["hkjc_advanced_sectionals"] = {
        "status": "Live" if cov["sectional_synced"] > 0 else ("Partial" if cov["history_parsed"] > 0 else "Pending"),
        "detail_zh": (
            f"實測走位 {cov['history_parsed']}/{cov['total_runners']} 匹 · "
            f"400m/200m 分段 {cov['sectional_synced']}/{cov['total_runners']} 匹 · "
            f"試閘匹配 {cov['barrier_trials_matched']} 匹"
            if cov["history_parsed"] > 0
            else "等待同步 HKJC 馬匹沿途走位、400m/200m 分段及試閘評述"
        ),
        "detail_en": (
            f"Running Pos {cov['history_parsed']}/{cov['total_runners']} · "
            f"400m/200m Sectionals {cov['sectional_synced']}/{cov['total_runners']} · "
            f"Barrier Trials {cov['barrier_trials_matched']}"
            if cov["history_parsed"] > 0
            else "Pending sync of HKJC running positions, sectionals & barrier trials"
        ),
    }
    return cov


def _recompute_sectionals(storage: Any, active_brands: List[str], adv_map: Dict[str, Dict[str, Any]]) -> None:
    needed_keys: Set[str] = set()
    races_by_brand: Dict[str, List[Dict[str, Any]]] = {}
    for bc in active_brands:
        row = adv_map.get(bc)
        if not row or not row.get("recent_races_json"):
            continue
        try:
            refs = json.loads(row["recent_races_json"])
        except Exception:
            continue
        races_by_brand[bc] = refs
        for rf in refs:
            needed_keys.add(f"{rf['date']}:R{rf['race_no']}")

    cache_map = storage.get_sectional_cache_entries(list(needed_keys))
    updates = []
    for bc in active_brands:
        early_vs, f400s, f400_vs, l200s, fats = [], [], [], [], []
        for rf in races_by_brand.get(bc, []):
            crow = cache_map.get(f"{rf['date']}:R{rf['race_no']}")
            if not crow:
                continue
            try:
                entries = json.loads(crow["entries_json"])
            except Exception:
                continue
            e = entries.get(bc)
            if not e:
                continue
            if e.get("early_vs_field") is not None:
                early_vs.append(float(e["early_vs_field"]))
            if e.get("final_400m") is not None:
                f400s.append(float(e["final_400m"]))
            if e.get("closing_400m_vs_field") is not None:
                f400_vs.append(float(e["closing_400m_vs_field"]))
            if e.get("last_200m") is not None:
                l200s.append(float(e["last_200m"]))
            if e.get("fatigue_200m") is not None:
                fats.append(float(e["fatigue_200m"]))
        if f400s or early_vs:
            updates.append({
                "brand_code": bc,
                "avg_early_400m_vs_field": _avg(early_vs),
                "avg_final_400m_s": _avg(f400s),
                "avg_final_400m_vs_field": _avg(f400_vs),
                "avg_last_200m_s": _avg(l200s),
                "avg_last_200m_fatigue": _avg(fats),
                "sectional_runs_count": max(len(f400s), len(early_vs)),
            })
    storage.update_horse_sectional_aggregates_batch(updates)


def sync_advanced_batch(storage: Any, meeting: Dict[str, Any], max_fetches: int = 16) -> Dict[str, Any]:
    brand_meta: Dict[str, str] = {}
    for race in meeting.get("races", []):
        for r in race.get("runners", []):
            bc = str(r.get("brand_code") or "").strip().upper()
            if re.match(r"^[A-Z]\d{3}$", bc) and bc not in brand_meta:
                brand_meta[bc] = r.get("horse_name_zh") or r.get("horse_name") or bc

    active_brands = list(brand_meta.keys())
    now = datetime.now(timezone.utc)
    now_iso = now.isoformat()
    adv_map = storage.get_advanced_profiles()
    cached_keys = storage.get_sectional_cache_keys()

    missing_horses = []
    for bc in active_brands:
        row = adv_map.get(bc)
        if not row:
            missing_horses.append(bc)
            continue
        try:
            age_s = (now - datetime.fromisoformat(row["updated_at"])).total_seconds()
            if age_s > HORSE_TTL_S:
                missing_horses.append(bc)
        except Exception:
            missing_horses.append(bc)

    if missing_horses:
        batch = missing_horses[:max_fetches]

        def _fetch_one_horse(bc: str) -> Dict[str, Any]:
            try:
                html = _fetch_text(f"{HKJC_HORSE_URL}{bc}")
                parsed = parse_horse_history_html(bc, html)
                return {
                    "brand_code": bc,
                    "horse_name_zh": brand_meta.get(bc),
                    "runs_parsed": parsed["runs_parsed"],
                    "true_running_style": parsed["true_running_style"],
                    "avg_early_pos_pct": parsed["avg_early_pos_pct"],
                    "avg_mid_pos_pct": parsed["avg_mid_pos_pct"],
                    "avg_finish_gain": parsed["avg_finish_gain"],
                    "recent_running_positions": parsed["recent_running_positions"],
                    "recent_races_json": json.dumps(parsed["recent_races"]),
                    "updated_at": now_iso,
                }
            except Exception:
                return {
                    "brand_code": bc,
                    "horse_name_zh": brand_meta.get(bc),
                    "runs_parsed": 0,
                    "true_running_style": None,
                    "avg_early_pos_pct": None,
                    "avg_mid_pos_pct": None,
                    "avg_finish_gain": None,
                    "recent_running_positions": "",
                    "recent_races_json": "[]",
                    "updated_at": now_iso,
                }

        with ThreadPoolExecutor(max_workers=4) as ex:
            rows = list(ex.map(_fetch_one_horse, batch))
        storage.upsert_horse_profiles_batch(rows)
        updated = storage.get_advanced_profiles()
        _recompute_sectionals(storage, active_brands, updated)
        return {
            "phase": "horses",
            "fetched": len(batch),
            "remaining": max(0, len(missing_horses) - len(batch)),
            "coverage": _compute_coverage(meeting, storage.get_advanced_profiles()),
        }

    missing_races: List[Tuple[str, Dict[str, Any]]] = []
    seen_miss: Set[str] = set()
    for tier in range(3):
        for bc in active_brands:
            row = adv_map.get(bc)
            if not row or not row.get("recent_races_json"):
                continue
            try:
                refs = json.loads(row["recent_races_json"])
            except Exception:
                continue
            if tier >= len(refs):
                continue
            rf = refs[tier]
            key = f"{rf['date']}:R{rf['race_no']}"
            if key not in cached_keys and key not in seen_miss:
                seen_miss.add(key)
                missing_races.append((key, rf))

    if missing_races:
        batch = missing_races[:max_fetches]

        def _fetch_one_sec(item: Tuple[str, Dict[str, Any]]) -> Dict[str, Any]:
            rkey, rf = item
            y, m, d = rf["date"].split("-")
            url = f"{HKJC_SECTIONAL_URL}?racedate={d}/{m}/{y}&RaceNo={rf['race_no']}"
            try:
                parsed = parse_sectional_time_html(_fetch_text(url))
                return {
                    "race_key": rkey,
                    "race_date": rf["date"],
                    "race_no": int(rf["race_no"]),
                    "distance": parsed["distance"] or rf.get("dist") or None,
                    "median_first_sec": parsed["median_first_sec"],
                    "median_final_400m": parsed["median_final_400m"],
                    "median_last_200m": parsed["median_last_200m"],
                    "entries_json": json.dumps(parsed["entries"]),
                    "fetched_at": now_iso,
                }
            except Exception:
                return {
                    "race_key": rkey,
                    "race_date": rf["date"],
                    "race_no": int(rf["race_no"]),
                    "distance": rf.get("dist") or None,
                    "median_first_sec": None,
                    "median_final_400m": None,
                    "median_last_200m": None,
                    "entries_json": "{}",
                    "fetched_at": now_iso,
                }

        with ThreadPoolExecutor(max_workers=4) as ex:
            srows = list(ex.map(_fetch_one_sec, batch))
        storage.upsert_sectional_cache_batch(srows)
        _recompute_sectionals(storage, active_brands, adv_map)
        return {
            "phase": "sectionals",
            "fetched": len(batch),
            "remaining": max(0, len(missing_races) - len(batch)),
            "coverage": _compute_coverage(meeting, storage.get_advanced_profiles()),
        }

    bt_last = storage.get_sync_meta("bt_last_sync")
    bt_stale = True
    if bt_last:
        try:
            bt_stale = (now - datetime.fromisoformat(bt_last)).total_seconds() > BT_TTL_S
        except Exception:
            bt_stale = True
    if bt_stale:
        try:
            bt_map = parse_barrier_trials_html(_fetch_text(HKJC_BT_URL))
            active_set = set(active_brands)
            matches = [v for k, v in bt_map.items() if k in active_set]
            storage.update_horse_barrier_trials_batch(matches)
            storage.set_sync_meta("bt_last_sync", now_iso)
            return {
                "phase": "barrier_trials",
                "fetched": len(matches),
                "remaining": 0,
                "coverage": _compute_coverage(meeting, storage.get_advanced_profiles()),
            }
        except Exception:
            storage.set_sync_meta("bt_last_sync", now_iso)

    _recompute_sectionals(storage, active_brands, adv_map)
    return {
        "phase": "complete",
        "fetched": 0,
        "remaining": 0,
        "coverage": _compute_coverage(meeting, storage.get_advanced_profiles()),
    }
