"""HKJC official results parser, T-5m~T-3m pre-race lock & permanent feedback loop.

Mirrors worker/src/hkjcResults.ts for full local Python parity.
"""

from __future__ import annotations

import json
import math
import re
import urllib.request
from datetime import datetime, timedelta, timezone
from html import unescape
from typing import Any, Dict, List, Optional, Tuple

from .hkjc_advanced import _recompute_sectionals, parse_sectional_time_html
from .hkjc_live import fetch_race_live_odds
from .quant_engine import evaluate_meeting

HKJC_RESULTS_URL = "https://racing.hkjc.com/zh-hk/local/information/localresults"
HKJC_SECTIONAL_URL = "https://racing.hkjc.com/zh-hk/local/information/displaysectionaltime"
USER_AGENT = (
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"
)

POOL_NAME_MAP: List[Tuple[str, str]] = [
    ("四重彩", "QTT"),
    ("四連環", "FF"),
    ("三重彩", "TCE"),
    ("位置Q", "QPL"),
    ("二重彩", "FCT"),
    ("單T", "TRI"),
    ("連贏", "QIN"),
    ("獨贏", "WIN"),
    ("位置", "PLA"),
]


def _strip_tags(raw: str) -> str:
    return re.sub(r"\s+", " ", unescape(re.sub(r"<[^>]+>", " ", raw))).strip()


def _parse_num(raw: str) -> Optional[float]:
    s = (raw or "").replace(",", "").replace("$", "").strip()
    if not s or s in ("-", "---", "N/A"):
        return None
    try:
        return float(s)
    except ValueError:
        return None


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


def _map_pool_code(label: str) -> Optional[str]:
    clean = re.sub(r"\s+", "", label)
    for zh, code in POOL_NAME_MAP:
        if clean == zh or clean.startswith(zh):
            return code
    return None


def get_hkt_now(now_utc: Optional[datetime] = None) -> Tuple[str, float, str]:
    dt = (now_utc or datetime.now(timezone.utc)).astimezone(timezone(timedelta(hours=8)))
    return dt.strftime("%Y-%m-%d"), dt.hour * 60 + dt.minute + dt.second / 60.0, dt.strftime("%H:%M")


def parse_post_time_minutes(post_time_hkt: Optional[str]) -> Optional[int]:
    if not post_time_hkt:
        return None
    m = re.search(r"(\d{1,2}):(\d{2})", post_time_hkt)
    if not m:
        return None
    hh, mm = int(m.group(1)), int(m.group(2))
    if not (0 <= hh <= 23 and 0 <= mm <= 59):
        return None
    return hh * 60 + mm


def compute_minutes_to_post(
    meeting_date: str,
    post_time_hkt: Optional[str],
    now_utc: Optional[datetime] = None,
) -> Optional[float]:
    post_min = parse_post_time_minutes(post_time_hkt)
    if post_min is None:
        return None
    hkt_date, now_min, _ = get_hkt_now(now_utc)
    if meeting_date > hkt_date:
        return 1440.0
    if meeting_date < hkt_date:
        return -1440.0
    return round(post_min - now_min, 1)


def parse_local_results_html(html: str) -> Dict[str, Any]:
    tables = re.findall(r"<table[^>]*>[\s\S]*?</table>", html, re.I)

    result_table = ""
    for tb in tables:
        if "名次" in tb and ("頭馬" in tb or "沿途" in tb):
            result_table = tb
            break

    finishers: List[Dict[str, Any]] = []
    if result_table:
        for rw in re.findall(r"<tr[^>]*>[\s\S]*?</tr>", result_table, re.I):
            cells = [_strip_tags(c) for c in re.findall(r"<td[^>]*>([\s\S]*?)</td>", rw, re.I)]
            if len(cells) < 10:
                continue
            pos_label = cells[0] or ""
            m_pos = re.match(r"^(\d+)", pos_label)
            pos = int(m_pos.group(1)) if m_pos else None
            m_hno = re.search(r"(\d+)", cells[1] or "")
            if not m_hno:
                continue
            horse_no = int(m_hno.group(1))
            raw_name = cells[2] or ""
            bm = re.search(r"\(([A-Z]\d{3})\)", raw_name)
            brand_code = bm.group(1) if bm else ""
            horse_name_zh = re.sub(r"\s*\([A-Z]\d{3}\)\s*", "", raw_name).strip()
            wt = _parse_num(cells[5])
            hw = _parse_num(cells[6])
            dr = _parse_num(cells[7])
            rp_raw = (cells[9] or "").strip()
            rp_nums = [int(n) for n in re.findall(r"\d+", rp_raw) if 1 <= int(n) <= 16]
            win_odds = _parse_num(cells[11]) if len(cells) > 11 else None
            finishers.append({
                "pos": pos,
                "pos_label": pos_label,
                "horse_no": horse_no,
                "horse_name_zh": horse_name_zh,
                "brand_code": brand_code,
                "jockey_zh": cells[3] or "",
                "trainer_zh": cells[4] or "",
                "wt": int(round(wt)) if wt is not None else None,
                "horse_weight": int(round(hw)) if hw is not None else None,
                "draw": int(round(dr)) if dr is not None else None,
                "margin": cells[8] or "",
                "running_pos": "-".join(str(x) for x in rp_nums) if rp_nums else rp_raw,
                "running_pos_nums": rp_nums,
                "finish_time": cells[10] or "",
                "win_odds": win_odds,
            })

    div_table = ""
    for tb in tables:
        if tb == result_table:
            continue
        if "派彩" in tb and "獨贏" in tb and ("勝出組合" in tb or "彩池" in tb):
            div_table = tb
            break
    if not div_table:
        for tb in tables:
            if tb == result_table:
                continue
            if "派彩" in tb and "獨贏" in tb:
                div_table = tb
                break

    dividends: Dict[str, List[Dict[str, Any]]] = {}
    if div_table:
        current_pool: Optional[str] = None
        for rw in re.findall(r"<tr[^>]*>[\s\S]*?</tr>", div_table, re.I):
            cells = [_strip_tags(c) for c in re.findall(r"<td[^>]*>([\s\S]*?)</td>", rw, re.I)]
            if len(cells) == 3:
                mapped = _map_pool_code(cells[0])
                if not mapped:
                    current_pool = None
                    continue
                current_pool = mapped
                comb = re.sub(r"\s+", "", cells[1])
                div = _parse_num(cells[2])
            elif len(cells) == 2 and current_pool:
                comb = re.sub(r"\s+", "", cells[0])
                div = _parse_num(cells[1])
            else:
                continue
            if current_pool and comb and "/" not in comb and div is not None and div > 0:
                nums = [int(n) for n in re.findall(r"\d+", comb)]
                if nums:
                    dividends.setdefault(current_pool, []).append({
                        "comb": comb,
                        "nums": nums,
                        "dividend": round(div, 2),
                    })

    ranked = sorted([f for f in finishers if f["pos"] is not None and f["pos"] >= 1], key=lambda x: x["pos"])
    top4 = [f["horse_no"] for f in ranked[:4]]
    field_size = sum(1 for f in finishers if f["draw"] is not None and f["draw"] >= 1) or len(finishers)
    denom = max(field_size - 1, 1)

    winner = ranked[0] if ranked else None
    winner_draw = winner["draw"] if winner else None
    winner_early = winner["running_pos_nums"][0] if (winner and winner["running_pos_nums"]) else None

    top3 = ranked[:3]
    draw_pcts = [(f["draw"] - 1) / denom for f in top3 if f["draw"] is not None and f["draw"] >= 1]
    early_pcts = [(f["running_pos_nums"][0] - 1) / denom for f in top3 if f["running_pos_nums"]]

    return {
        "isOfficial": len(top4) >= 4 and bool(dividends.get("WIN")),
        "top4": top4,
        "finishers": finishers,
        "dividends": dividends,
        "fieldSize": field_size,
        "winnerDraw": winner_draw,
        "winnerEarlyPos": winner_early,
        "top3AvgDrawPct": round(sum(draw_pcts) / len(draw_pcts), 3) if draw_pcts else None,
        "top3AvgEarlyPct": round(sum(early_pcts) / len(early_pcts), 3) if early_pcts else None,
    }


def _find_pair_div(entries: List[Dict[str, Any]], a: int, b: int) -> float:
    target = sorted([a, b])
    for e in entries or []:
        if len(e.get("nums", [])) == 2 and sorted(e["nums"]) == target:
            return float(e["dividend"])
    return 0.0


def _find_set_div(entries: List[Dict[str, Any]], target_nums: List[int]) -> float:
    target = sorted(target_nums)
    for e in entries or []:
        if len(e.get("nums", [])) == len(target) and sorted(e["nums"]) == target:
            return float(e["dividend"])
    return 0.0


def evaluate_race_performance(source: Dict[str, Any], official: Dict[str, Any]) -> Dict[str, Any]:
    top4 = official.get("top4") or []
    dividends = official.get("dividends") or {}
    winner_no = top4[0] if len(top4) >= 1 else None
    second_no = top4[1] if len(top4) >= 2 else None
    top3 = top4[:3]
    banker_no = source.get("banker_no")
    legs = list(source.get("legs") or [])
    leg_set = set(legs)

    win_div = next((d["dividend"] for d in dividends.get("WIN", []) if d.get("nums") == [winner_no]), None)
    banker_won = banker_no is not None and winner_no is not None and banker_no == winner_no
    banker_placed = banker_no is not None and banker_no in top3

    qin_hit = False
    qin_ret = 0.0
    if banker_no is not None and winner_no is not None and second_no is not None:
        if (banker_no == winner_no and second_no in leg_set) or (banker_no == second_no and winner_no in leg_set):
            qin_hit = True
            qin_ret = _find_pair_div(dividends.get("QIN", []), winner_no, second_no)

    qpl_hits = 0
    qpl_ret = 0.0
    if banker_no is not None and banker_no in top3:
        for lg in legs:
            if lg == banker_no or lg not in top3:
                continue
            d = _find_pair_div(dividends.get("QPL", []), banker_no, lg)
            if d > 0:
                qpl_hits += 1
                qpl_ret += d

    tri_hit = False
    tri_ret = 0.0
    if banker_no is not None and len(top3) == 3 and banker_no in top3:
        others = [n for n in top3 if n != banker_no]
        if len(others) == 2 and all(n in leg_set for n in others):
            tri_hit = True
            tri_ret = _find_set_div(dividends.get("TRI", []), top3)

    m_ll = p_ll = f_ll = f_br = p_br = None
    runners_eval = source.get("runners_eval") or []
    if winner_no is not None and runners_eval:
        w = next((r for r in runners_eval if int(r["horse_no"]) == winner_no), None)
        if w:
            m_ll = round(-math.log(max(float(w["p_model"]), 0.005)), 4)
            p_ll = round(-math.log(max(float(w["p_public"]), 0.005)), 4)
            f_ll = round(-math.log(max(float(w["p_final"]), 0.005)), 4)
        f_br = round(sum((float(r["p_final"]) - (1.0 if int(r["horse_no"]) == winner_no else 0.0)) ** 2 for r in runners_eval), 4)
        p_br = round(sum((float(r["p_public"]) - (1.0 if int(r["horse_no"]) == winner_no else 0.0)) ** 2 for r in runners_eval), 4)

    return {
        "has_pre_race_lock": bool(source.get("has_pre_race_lock")),
        "banker_no": banker_no,
        "legs": legs,
        "top4": top4,
        "winner_no": winner_no,
        "winner_win_div": win_div,
        "banker_won": banker_won,
        "banker_placed": banker_placed,
        "qin_1b4l_hit": qin_hit,
        "qin_1b4l_return": round(qin_ret, 1),
        "qpl_1b4l_hits": qpl_hits,
        "qpl_1b4l_return": round(qpl_ret, 1),
        "tri_1b4l_hit": tri_hit,
        "tri_1b4l_return": round(tri_ret, 1),
        "model_logloss": m_ll,
        "pub_logloss": p_ll,
        "final_logloss": f_ll,
        "final_brier": f_br,
        "pub_brier": p_br,
    }


def apply_frozen_odds_to_race(race: Dict[str, Any], lock: Dict[str, Any]) -> None:
    fo = lock.get("final_odds") or {}
    win_map = fo.get("win") or {}
    pla_map = fo.get("pla") or {}
    for r in race.get("runners", []):
        k = str(r["horse_no"])
        if k in win_map and win_map[k] > 0:
            r["tote_odds"] = win_map[k]
        if k in pla_map and pla_map[k] > 0:
            r["place_odds"] = pla_map[k]
    if fo.get("qin"):
        race["real_qin_odds"] = fo["qin"]
    if fo.get("qpl"):
        race["real_qpl_odds"] = fo["qpl"]
    if fo.get("fct"):
        race["real_fct_odds"] = fo["fct"]


def run_lifecycle_tick(
    storage: Any,
    meeting: Dict[str, Any],
    max_result_fetches: int = 4,
) -> Dict[str, Any]:
    meeting_date = meeting["meeting_date"]
    venue = meeting["venue"]
    _, _, hhmm = get_hkt_now()
    now_iso = datetime.now(timezone.utc).isoformat()

    locks = storage.get_pre_race_locks_for_meeting(meeting_date, venue)
    results = storage.get_official_results_for_meeting(meeting_date, venue)
    adv_map = storage.get_advanced_profiles()
    emp_bias = storage.get_empirical_track_bias_stats(meeting_date, venue)

    locked_set = set(locks.keys())
    finished_set = set(results.keys())

    if meeting.get("data_mode") == "HKJC_LIVE":
        storage.upsert_meeting_card_archive_batch(meeting_date, venue, meeting.get("races", []), locked_set, finished_set)

    locked_races: List[int] = []
    results_captured: List[int] = []
    sectionals_synced: List[int] = []
    ledger_settled = 0

    # Phase A: T-5m to T-3m auto-lock
    lock_candidates = [
        r for r in meeting.get("races", [])
        if r["race_no"] not in locked_set
        and r["race_no"] not in finished_set
        and (compute_minutes_to_post(meeting_date, r.get("post_time_hkt")) is not None)
        and (-1.5 <= float(compute_minutes_to_post(meeting_date, r.get("post_time_hkt"))) <= 5.5)
    ]

    if meeting.get("data_mode") == "HKJC_LIVE":
        for race in lock_candidates[:2]:
            mtp = compute_minutes_to_post(meeting_date, race.get("post_time_hkt"))
            try:
                od = fetch_race_live_odds(meeting_date, venue, race["race_no"])
                if od.get("win"):
                    for u in race["runners"]:
                        if u["horse_no"] in od["win"]:
                            u["tote_odds"] = od["win"][u["horse_no"]]
                        if u["horse_no"] in od.get("pla", {}):
                            u["place_odds"] = od["pla"][u["horse_no"]]
                    if od.get("qin"):
                        race["real_qin_odds"] = od["qin"]
                    if od.get("qpl"):
                        race["real_qpl_odds"] = od["qpl"]
                    if od.get("fct"):
                        race["real_fct_odds"] = od["fct"]
                    storage.record_odds_snapshot(
                        meeting_date,
                        race["race_no"],
                        [(u["horse_no"], u.get("tote_odds"), u.get("place_odds"), u.get("aus_odds")) for u in race["runners"]],
                        hhmm,
                    )
            except Exception:
                pass

            frozen_odds = {
                "win": {str(u["horse_no"]): u["tote_odds"] for u in race["runners"]},
                "pla": {str(u["horse_no"]): u["place_odds"] for u in race["runners"] if u.get("place_odds")},
                "qin": race.get("real_qin_odds"),
                "qpl": race.get("real_qpl_odds"),
                "fct": race.get("real_fct_odds"),
            }
            cfg = {
                "mode": "T-2m Lock",
                "bankroll_hkd": 10000.0,
                "daily_cap_hkd": 2500.0,
                "kelly_fraction_mult": 0.25,
                "rebate_active": False,
                "min_ev": 1.06,
                "intraday_bias": {"Turf": {"theta_rail": 0.0, "theta_pace": 0.0}, "AWT": {"theta_rail": 0.0, "theta_pace": 0.0}},
            }
            evaled = evaluate_meeting(meeting, cfg, empirical_bias=emp_bias)
            ev_race = next((x for x in evaled["races"] if x["race_no"] == race["race_no"]), None)
            if not ev_race or not ev_race["runners"]:
                continue
            sorted_r = sorted(ev_race["runners"], key=lambda x: x["p_final"], reverse=True)
            b_no = (ev_race["strategy"].get("value_anchor") or {}).get("horse_no") or sorted_r[0]["horse_no"]
            banker = next((u for u in ev_race["runners"] if u["horse_no"] == b_no), sorted_r[0])
            legs = [
                {
                    "horse_no": u["horse_no"],
                    "horse_name": u["horse_name"],
                    "horse_name_zh": u["horse_name_zh"],
                    "odds": u["tote_odds"],
                    "p_final": u["p_final"],
                    "draw": u.get("draw"),
                }
                for u in sorted_r
                if u["horse_no"] != banker["horse_no"]
            ][:4]
            lock_obj = {
                "meeting_date": meeting_date,
                "venue": venue,
                "race_no": race["race_no"],
                "post_time_hkt": race.get("post_time_hkt"),
                "locked_at": now_iso,
                "minutes_before_post": mtp,
                "lock_source": "AUTO_T3M",
                "banker_no": banker["horse_no"],
                "banker_name_zh": banker["horse_name_zh"],
                "banker_odds": banker["tote_odds"],
                "banker_p_final": banker["p_final"],
                "legs": legs,
                "final_odds": frozen_odds,
                "runners_eval": [
                    {"horse_no": u["horse_no"], "p_model": u["p_model"], "p_public": u["p_public"], "p_final": u["p_final"], "tote_odds": u["tote_odds"]}
                    for u in ev_race["runners"]
                ],
                "alpha_used": ev_race["weights"]["alpha"],
                "strategy_json": json.dumps(ev_race["strategy"], ensure_ascii=False),
            }
            if storage.upsert_pre_race_lock(lock_obj):
                locks[race["race_no"]] = lock_obj
                locked_set.add(race["race_no"])
                locked_races.append(race["race_no"])

    # Phase B: Post-race official results
    result_candidates = [
        r for r in meeting.get("races", [])
        if r["race_no"] not in finished_set
        and (compute_minutes_to_post(meeting_date, r.get("post_time_hkt")) is not None)
        and float(compute_minutes_to_post(meeting_date, r.get("post_time_hkt"))) <= -4.0
    ]

    if meeting.get("data_mode") == "HKJC_LIVE":
        slash_date = meeting_date.replace("-", "/")
        y, mo, d = meeting_date.split("-")
        dmy_date = f"{d}/{mo}/{y}"
        for race in result_candidates[:max_result_fetches]:
            try:
                html = _fetch_text(f"{HKJC_RESULTS_URL}?racedate={slash_date}&Racecourse={venue}&RaceNo={race['race_no']}")
                parsed = parse_local_results_html(html)
                if not parsed["isOfficial"]:
                    continue
                official = {
                    "meeting_date": meeting_date,
                    "venue": venue,
                    "race_no": race["race_no"],
                    "race_name_zh": race.get("race_name_zh") or "",
                    "surface": race.get("surface") or "Turf",
                    "rail_config": race.get("rail_config") or "A",
                    "distance": race.get("distance") or 1400,
                    "going_zh": race.get("going_zh") or "好地",
                    "race_class_zh": race.get("class_zh") or "",
                    "field_size": parsed["fieldSize"],
                    "top4": parsed["top4"],
                    "finishers": parsed["finishers"],
                    "dividends": parsed["dividends"],
                    "winner_draw": parsed["winnerDraw"],
                    "winner_early_pos": parsed["winnerEarlyPos"],
                    "top3_avg_draw_pct": parsed["top3AvgDrawPct"],
                    "top3_avg_early_pct": parsed["top3AvgEarlyPct"],
                    "sectional_synced": False,
                    "fetched_at": now_iso,
                }
                storage.upsert_official_result(official)
                results_captured.append(race["race_no"])
                results[race["race_no"]] = official
                finished_set.add(race["race_no"])

                lock = locks.get(race["race_no"])
                if lock:
                    eval_src = {
                        "has_pre_race_lock": True,
                        "banker_no": lock["banker_no"],
                        "legs": [l["horse_no"] for l in lock["legs"]],
                        "runners_eval": lock.get("runners_eval") or [],
                    }
                else:
                    fin_map = {f["horse_no"]: f.get("win_odds") for f in parsed["finishers"]}
                    tmp_race = {
                        **race,
                        "runners": [
                            {**u, "tote_odds": fin_map[u["horse_no"]] or u["tote_odds"]} if fin_map.get(u["horse_no"]) else dict(u)
                            for u in race["runners"]
                        ],
                    }
                    tmp_eval = evaluate_meeting(
                        {**meeting, "races": [tmp_race]},
                        {
                            "mode": "T-2m Lock",
                            "bankroll_hkd": 10000.0,
                            "daily_cap_hkd": 2500.0,
                            "kelly_fraction_mult": 0.25,
                            "rebate_active": False,
                            "min_ev": 1.06,
                            "intraday_bias": {"Turf": {"theta_rail": 0.0, "theta_pace": 0.0}, "AWT": {"theta_rail": 0.0, "theta_pace": 0.0}},
                        },
                        empirical_bias=emp_bias,
                    )
                    ev_r = tmp_eval["races"][0]
                    sr = sorted(ev_r["runners"], key=lambda x: x["p_final"], reverse=True)
                    b_no = (ev_r["strategy"].get("value_anchor") or {}).get("horse_no") or (sr[0]["horse_no"] if sr else None)
                    eval_src = {
                        "has_pre_race_lock": False,
                        "banker_no": b_no,
                        "legs": [u["horse_no"] for u in sr if u["horse_no"] != b_no][:4],
                        "runners_eval": [
                            {"horse_no": u["horse_no"], "p_model": u["p_model"], "p_public": u["p_public"], "p_final": u["p_final"]}
                            for u in ev_r["runners"]
                        ],
                    }
                perf = evaluate_race_performance(eval_src, official)
                storage.upsert_historical_performance(
                    {
                        "meeting_date": meeting_date,
                        "venue": venue,
                        "race_no": race["race_no"],
                        "surface": race.get("surface") or "Turf",
                        "rail_config": race.get("rail_config") or "A",
                        "distance": race.get("distance") or 1400,
                    },
                    perf,
                )
                ledger_settled += storage.auto_settle_ledger_by_race(meeting_date, race["race_no"], parsed["top4"], parsed["dividends"])

                # Feedback: append running positions into horse_advanced_profiles
                race_key = f"{meeting_date}:R{race['race_no']}"
                prof_updates = []
                for f in parsed["finishers"]:
                    bc = f.get("brand_code") or ""
                    if not re.match(r"^[A-Z]\d{3}$", bc) or len(f.get("running_pos_nums") or []) < 2:
                        continue
                    prev = adv_map.get(bc) or {}
                    try:
                        prev_races = json.loads(prev.get("recent_races_json") or "[]")
                    except Exception:
                        prev_races = []
                    if any(f"{x.get('date')}:R{x.get('race_no')}" == race_key for x in prev_races):
                        continue
                    next_races = [{"date": meeting_date, "race_no": race["race_no"], "dist": race.get("distance") or 1400}] + prev_races
                    next_races = next_races[:5]
                    prev_pos_list = (prev.get("recent_running_positions") or "").split(" | ") if prev.get("recent_running_positions") else []
                    next_pos = " | ".join([p for p in ([f["running_pos"]] + prev_pos_list) if p][:3])
                    denom = max(parsed["fieldSize"] - 1, 1)
                    rp = f["running_pos_nums"]
                    e_pct = round((rp[0] - 1) / denom, 3)
                    m_pct = round((rp[(len(rp) - 1) // 2] - 1) / denom, 3)
                    gain = float(rp[0] - rp[-1])
                    pn = min(int(prev.get("runs_parsed") or 0), 4)
                    avg_e = round((float(prev["avg_early_pos_pct"]) * pn + e_pct) / (pn + 1), 3) if prev.get("avg_early_pos_pct") is not None else e_pct
                    avg_m = round((float(prev["avg_mid_pos_pct"]) * pn + m_pct) / (pn + 1), 3) if prev.get("avg_mid_pos_pct") is not None else m_pct
                    avg_g = round((float(prev["avg_finish_gain"]) * pn + gain) / (pn + 1), 2) if prev.get("avg_finish_gain") is not None else gain
                    style = "SPD" if avg_e <= 0.16 else "OP" if avg_e <= 0.30 else "EP" if avg_e <= 0.45 else "PCK" if avg_e <= 0.62 else "LP" if avg_e <= 0.80 else "C"
                    prof_updates.append({
                        "brand_code": bc,
                        "horse_name_zh": f.get("horse_name_zh"),
                        "runs_parsed": int(prev.get("runs_parsed") or 0) + 1,
                        "true_running_style": style,
                        "avg_early_pos_pct": avg_e,
                        "avg_mid_pos_pct": avg_m,
                        "avg_finish_gain": avg_g,
                        "recent_running_positions": next_pos,
                        "recent_races_json": json.dumps(next_races),
                        "updated_at": now_iso,
                    })
                if prof_updates:
                    storage.upsert_horse_profiles_batch(prof_updates)

                # Feedback: try sectionals immediately
                try:
                    sec_html = _fetch_text(f"{HKJC_SECTIONAL_URL}?racedate={dmy_date}&RaceNo={race['race_no']}")
                    sec = parse_sectional_time_html(sec_html)
                    if sec.get("hasData"):
                        storage.upsert_sectional_cache_batch([{
                            "race_key": race_key,
                            "race_date": meeting_date,
                            "race_no": race["race_no"],
                            "distance": sec.get("distance") or race.get("distance"),
                            "median_first_sec": sec.get("median_first_sec"),
                            "median_final_400m": sec.get("median_final_400m"),
                            "median_last_200m": sec.get("median_last_200m"),
                            "entries_json": json.dumps(sec["entries"]),
                            "fetched_at": now_iso,
                        }])
                        storage.mark_result_sectional_synced(meeting_date, venue, race["race_no"])
                        sectionals_synced.append(race["race_no"])
                except Exception:
                    pass
            except Exception:
                pass

    if sectionals_synced:
        refreshed_adv = storage.get_advanced_profiles()
        active_brands = list({
            u["brand_code"]
            for rc in meeting.get("races", [])
            for u in rc.get("runners", [])
            if re.match(r"^[A-Z]\d{3}$", str(u.get("brand_code") or ""))
        })
        _recompute_sectionals(storage, active_brands, refreshed_adv)

    return {
        "meeting_date": meeting_date,
        "venue": venue,
        "locked_races": locked_races,
        "results_captured": results_captured,
        "sectionals_synced": sectionals_synced,
        "ledger_settled": ledger_settled,
        "empirical_bias": storage.get_empirical_track_bias_stats(meeting_date, venue),
    }
