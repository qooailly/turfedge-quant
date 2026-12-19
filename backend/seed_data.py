"""Deterministic Sha Tin 10-race meeting & 240-race walk-forward history generator."""

from __future__ import annotations

import math
import os
import random
from typing import Any, Dict, List, Tuple

JOCKEYS = [
    ("Z Purton", "潘頓"),
    ("H Bowman", "布文"),
    ("K Teetan", "田泰安"),
    ("C Y Ho", "何澤堯"),
    ("A Atzeni", "艾兆禮"),
    ("L Ferraris", "霍宏聲"),
    ("M Chadwick", "蔡明紹"),
    ("A Badel", "巴度"),
    ("B Avdulla", "艾道拿"),
    ("H Bentley", "班德禮"),
    ("K C Leung", "梁家俊"),
    ("M F Poon", "潘明輝"),
    ("C L Chau", "周俊樂"),
    ("Y L Chung", "鍾易禮"),
]

TRAINERS = [
    ("J Size", "蔡約翰"),
    ("F C Lor", "羅富全"),
    ("D A Hayes", "大衛希斯"),
    ("C S Shum", "沈集成"),
    ("P C Ng", "伍鵬志"),
    ("C Fownes", "方嘉柏"),
    ("A S Cruz", "告東尼"),
    ("K W Lui", "呂健威"),
    ("M Newnham", "廖康銘"),
    ("J Richards", "黎昭陞"),
    ("W K Mo", "巫偉傑"),
    ("D Eustace", "游達榮"),
]

HORSE_POOL: List[Tuple[str, str]] = [
    ("VICTORY STRIDE", "勝利步履"), ("HARBOUR PULSE", "海港脈搏"), ("GOLDEN MERIDIAN", "金子午線"),
    ("SILVER VELOCITY", "銀速先鋒"), ("SHATIN COMET", "沙田彗星"), ("IRON SOVEREIGN", "鐵甲君王"),
    ("JADE TEMPEST", "翡翠風暴"), ("SWIFT HORIZON", "疾風地平"), ("APEX FALCON", "峰頂隼影"),
    ("CRIMSON ARROW", "赤焰箭影"), ("PACIFIC RIDGE", "太平洋嶺"), ("EMERALD CIRCUIT", "翠綠賽道"),
    ("THUNDER VALE", "雷鳴谷地"), ("ROYAL COMPASS", "皇家羅盤"), ("NORTHERN SPARK", "北極星火"),
    ("METRO KNIGHT", "都會騎士"), ("SUNRISE EXPRESS", "朝陽快車"), ("LUCKY VECTOR", "幸運向量"),
    ("OCEAN BAROMETER", "海洋氣壓"), ("STARLIGHT PRISM", "星輝稜鏡"), ("DYNAMIC CREST", "動力浪峰"),
    ("AURORA RUNNER", "極光駿影"), ("TURBO DYNASTY", "渦輪王朝"), ("PRIME MOMENTUM", "核心動能"),
    ("QUANTUM DASH", "量子奔馳"), ("VELVET THUNDER", "絲絨驚雷"), ("NOBLE SECTOR", "尊貴領域"),
    ("DRAGON CHRONO", "飛龍時光"), ("BREEZE NAVIGATOR", "清風領航"), ("PHOENIX STRATA", "鳳凰層峰"),
    ("PEAK SENTINEL", "高峰衛士"), ("TITAN GLIDE", "泰坦滑翔"), ("COSMIC MARGIN", "宇宙優勢"),
    ("GRANITE SPIRIT", "花崗英魂"), ("AMBER TACTIC", "琥珀戰術"), ("SOLAR CADENCE", "日光節奏"),
    ("BRIGHT MONARCH", "耀眼君主"), ("FALCON SYNERGY", "獵鷹協同"), ("AZURE CURRENT", "蔚藍激流"),
    ("VERDANT ECHO", "翠谷迴聲"), ("STEEL HARMONY", "鋼鐵和鳴"), ("FROST RAPIER", "霜鋒利劍"),
    ("CITADEL GLORY", "堡壘榮耀"), ("NEBULA SPRINT", "星雲短途"), ("CALM PRECISION", "靜謐精準"),
    ("SUMMIT TRIUMPH", "巔峰凱旋"), ("RAPID LATTICE", "迅捷晶格"), ("CRISP PARAGON", "銳意典範"),
    ("STRIDE MATRIX", "步幅矩陣"), ("HARBOUR ZENITH", "維港天頂"), ("GLACIER EDGE", "冰川銳鋒"),
    ("BEACON RUNNER", "燈塔飛駒"), ("COPPER HAWK", "赤銅蒼鷹"), ("MISTY VANGUARD", "霧嵐先驅"),
    ("DELTA PHOENIX", "三角鳳凰"), ("OPAL STRIKER", "蛋白石鋒"), ("QUARTZ MIRAGE", "石英幻影"),
    ("VECTOR HERO", "向量英雄"), ("NIMBLE CHARTER", "靈動憲章"), ("SABLE KNIGHT", "玄甲騎士"),
]

RACE_DEFS = [
    {
        "race_no": 1, "race_name": "KOWLOON TONG HANDICAP", "race_name_zh": "九龍塘讓賽",
        "post_time_hkt": "13:00", "class": "Class 5", "class_zh": "第五班", "rating_band": "40-0",
        "distance": 1400, "surface": "Turf", "surface_zh": "草地", "rail_config": "C+3",
        "pace_regime": "Honest Par", "pace_regime_zh": "正常偏快步速", "field_size": 12,
        "debut_ratio": 0.0, "scenario": "fade_fav",
    },
    {
        "race_no": 2, "race_name": "SAILING 1200M RESTRICTED", "race_name_zh": "帆船1200米新馬條件限制賽",
        "post_time_hkt": "13:30", "class": "Class 4 (Restricted)", "class_zh": "第四班（條件限制）", "rating_band": "60-40",
        "distance": 1200, "surface": "Turf", "surface_zh": "草地", "rail_config": "C+3",
        "pace_regime": "Moderate", "pace_regime_zh": "中等步速", "field_size": 12,
        "debut_ratio": 0.58, "scenario": "efficient_pass",
    },
    {
        "race_no": 3, "race_name": "TOLO HARBOUR MILE", "race_name_zh": "吐露港一哩讓賽",
        "post_time_hkt": "14:00", "class": "Class 4", "class_zh": "第四班", "rating_band": "60-40",
        "distance": 1600, "surface": "Turf", "surface_zh": "草地", "rail_config": "C+3",
        "pace_regime": "Slow Tactical", "pace_regime_zh": "偏慢戰術步速", "field_size": 12,
        "debut_ratio": 0.08, "scenario": "steam_fade",
    },
    {
        "race_no": 4, "race_name": "SHING MUN RIVER AWT", "race_name_zh": "城門河泥地讓賽",
        "post_time_hkt": "14:35", "class": "Class 4", "class_zh": "第四班", "rating_band": "60-40",
        "distance": 1200, "surface": "AWT", "surface_zh": "全天候泥地", "rail_config": "AWT",
        "pace_regime": "Fast Dirt Burn", "pace_regime_zh": "偏快泥地消耗戰", "field_size": 12,
        "debut_ratio": 0.0, "scenario": "awt_value",
    },
    {
        "race_no": 5, "race_name": "FO TAN ALL-WEATHER 1650M", "race_name_zh": "火炭全天候1650米讓賽",
        "post_time_hkt": "15:05", "class": "Class 3", "class_zh": "第三班", "rating_band": "80-60",
        "distance": 1650, "surface": "AWT", "surface_zh": "全天候泥地", "rail_config": "AWT",
        "pace_regime": "Sustained Even", "pace_regime_zh": "均速耐力型", "field_size": 12,
        "debut_ratio": 0.0, "scenario": "steam_value",
    },
    {
        "race_no": 6, "race_name": "SHA TIN VASE PREP", "race_name_zh": "沙田銀瓶預賽",
        "post_time_hkt": "15:40", "class": "Class 3", "class_zh": "第三班", "rating_band": "80-60",
        "distance": 1400, "surface": "Turf", "surface_zh": "草地", "rail_config": "C+3",
        "pace_regime": "Honest Par", "pace_regime_zh": "正常步速", "field_size": 12,
        "debut_ratio": 0.08, "scenario": "fade_fav",
    },
    {
        "race_no": 7, "race_name": "PENFOLD PARK 1000M", "race_name_zh": "彭福公園直路1000米",
        "post_time_hkt": "16:10", "class": "Class 4", "class_zh": "第四班", "rating_band": "60-40",
        "distance": 1000, "surface": "Turf", "surface_zh": "草地", "rail_config": "C+3",
        "pace_regime": "High Straight Speed", "pace_regime_zh": "高速直路衝刺", "field_size": 12,
        "debut_ratio": 0.16, "scenario": "efficient_pass",
    },
    {
        "race_no": 8, "race_name": "VICTORIA CUP", "race_name_zh": "維多利亞盃",
        "post_time_hkt": "16:45", "class": "Class 2", "class_zh": "第二班", "rating_band": "100-80",
        "distance": 1600, "surface": "Turf", "surface_zh": "草地", "rail_config": "C+3",
        "pace_regime": "True Championship", "pace_regime_zh": "高強度真實步速", "field_size": 10,
        "debut_ratio": 0.0, "scenario": "steam_fade",
    },
    {
        "race_no": 9, "race_name": "LION ROCK CHALLENGE", "race_name_zh": "獅子山挑戰賽",
        "post_time_hkt": "17:15", "class": "Class 3", "class_zh": "第三班", "rating_band": "80-60",
        "distance": 1200, "surface": "Turf", "surface_zh": "草地", "rail_config": "C+3",
        "pace_regime": "Honest Par", "pace_regime_zh": "標準偏快步速", "field_size": 12,
        "debut_ratio": 0.0, "scenario": "fade_fav",
    },
    {
        "race_no": 10, "race_name": "GRAND FINALE 1800M", "race_name_zh": "壓軸1800米讓賽",
        "post_time_hkt": "17:50", "class": "Class 2", "class_zh": "第二班", "rating_band": "100-80",
        "distance": 1800, "surface": "Turf", "surface_zh": "草地", "rail_config": "C+3",
        "pace_regime": "Moderate Building", "pace_regime_zh": "先慢後快推進", "field_size": 10,
        "debut_ratio": 0.0, "scenario": "awt_value",
    },
]

HKDN_GRADES = ["A+", "A", "B+", "B", "B-", "C"]
TIME_LABELS = ["T-60m", "T-45m", "T-30m", "T-15m", "T-5m", "T-2m"]

STEWARDS_SNIPPETS = [
    ("3W no cover from 900m, stuck on well in the straight.", "九百米起全程三疊望空，末段仍奮力保持走勢。"),
    ("Checked near the 300m when tightened for room.", "三百米處受擠迫勒避，嚴重影響衝刺節奏。"),
    ("Slow to begin and crowded shortly after the start.", "出閘稍慢，起步後隨即受擠迫失地。"),
    ("Smooth rail run throughout, weakened marginally final 100m.", "全程貼欄順跑，最後一百米略見力弱。"),
    ("Held up for clear running between 400m and 250m.", "四百至二百五十米間受困未能望空。"),
]


def _make_snapshots(open_odds: float, t30_odds: float, live_odds: float, aus_odds: float, seed: int) -> List[Dict[str, Any]]:
    rng = random.Random(seed)
    pts: List[Dict[str, Any]] = []
    hk_path = [
        open_odds,
        round((open_odds * 0.6 + t30_odds * 0.4), 1),
        t30_odds,
        round((t30_odds * 0.55 + live_odds * 0.45) * rng.uniform(0.97, 1.03), 1),
        round((t30_odds * 0.2 + live_odds * 0.8) * rng.uniform(0.98, 1.02), 1),
        live_odds,
    ]
    aus_open = round(max(1.3, aus_odds * rng.uniform(1.04, 1.16)), 1)
    aus_path = [
        aus_open,
        round(aus_open * 0.94 + aus_odds * 0.06, 1),
        round(aus_open * 0.62 + aus_odds * 0.38, 1),
        round(aus_open * 0.32 + aus_odds * 0.68, 1),
        round(aus_open * 0.12 + aus_odds * 0.88, 1),
        aus_odds,
    ]
    for label, hk, au in zip(TIME_LABELS, hk_path, aus_path):
        pts.append({
            "time": label,
            "hk_odds": round(max(1.2, hk), 1),
            "aus_odds": round(max(1.2, au), 1),
        })
    return pts


def build_seed_meeting() -> Dict[str, Any]:
    """Generate the full 10-race Sha Tin fixture with live telemetry & Betfair feeds."""
    rng = random.Random(20261220)
    betfair_key_present = bool(os.getenv("BETFAIR_APP_KEY"))

    races: List[Dict[str, Any]] = []
    horse_cursor = 0

    for rd in RACE_DEFS:
        n = rd["field_size"]
        draws = list(range(1, n + 1))
        rng.shuffle(draws)
        scenario = rd["scenario"]
        debut_count = int(round(n * rd["debut_ratio"]))

        runners: List[Dict[str, Any]] = []
        # Create true fundamental strengths roughly ordered so races have compelling stories
        base_strengths = [rng.uniform(-4.5, 5.5) for _ in range(n)]
        base_strengths.sort(reverse=True)
        # Shuffle assignment slightly while keeping #1..#5 competitive
        horse_indices = list(range(n))
        rng.shuffle(horse_indices)

        # Pick special scenario horses
        fav_idx = horse_indices[0]       # Public favorite
        value_idx = horse_indices[1]     # Underbet value contender
        steam_idx = horse_indices[2]     # Overseas steam target

        for i in range(n):
            h_en, h_zh = HORSE_POOL[horse_cursor % len(HORSE_POOL)]
            horse_cursor += 1
            j_en, j_zh = JOCKEYS[(i + rd["race_no"] * 3) % len(JOCKEYS)]
            t_en, t_zh = TRAINERS[(i + rd["race_no"] * 5) % len(TRAINERS)]

            is_debut = i >= (n - debut_count)
            strength = base_strengths[i]

            if scenario in ("fade_fav", "steam_fade") and i == fav_idx:
                # Famous jockey on over-hyped favorite with weak underlying form
                j_en, j_zh = ("Z Purton", "潘頓")
                base_form = round(rng.uniform(-1.5, 1.2), 2)
                drafting_adj = -1.4
                spatial_note_zh = "公眾大熱但上仗耗力過多，今場預計外疊"
                spatial_note_en = "Heavily backed favorite; peak-regression risk"
            elif i == value_idx and scenario != "efficient_pass":
                base_form = round(rng.uniform(4.2, 7.6), 2)
                drafting_adj = 3.5
                spatial_note_zh = "上場三疊望空受阻，今場回檔具極佳補償"
                spatial_note_en = "3W-NoCover-Forgive(+3.5); strong rebound setup"
            elif i == steam_idx and scenario in ("steam_fade", "steam_value"):
                base_form = round(rng.uniform(3.2, 6.2), 2)
                drafting_adj = 2.0
                spatial_note_zh = "海外交易所早盤落飛明顯，晨操鋒芒畢露"
                spatial_note_en = "Strong Betfair/AU backing; sharp trial work"
            else:
                base_form = round(strength, 2)
                drafting_adj = round(rng.choice([0.0, 0.0, 0.0, 1.6, -1.2, 2.2]), 2)
                spatial_note_zh = "按步速正常跟跑" if drafting_adj == 0 else ("上仗受阻可寬恕" if drafting_adj > 0 else "預計走位稍蝕")
                spatial_note_en = "Clean projection" if drafting_adj == 0 else ("Prior trip excuse" if drafting_adj > 0 else "Wide projection")

            styles = ["SPD", "OP", "EP", "PCK", "LP", "C"]
            style = rng.choices(styles, weights=[1, 2, 3, 3, 2, 1])[0]

            triggers: List[str] = []
            trigger_pts = 0.0
            if rng.random() < 0.25 or (i == value_idx and scenario != "efficient_pass"):
                triggers.append("I_ClassDrop_Cliff(+3.2)")
                trigger_pts += 3.2
            if rng.random() < 0.22:
                triggers.append("I_CTC_Prep_Synergy(+2.4)")
                trigger_pts += 2.4
            if rng.random() < 0.20:
                triggers.append("Claim_Boost(+1.5)")
                trigger_pts += 1.5
            if rng.random() < 0.14:
                triggers.append("I_Rating_Whack(-2.8)")
                trigger_pts -= 2.8
            if rng.random() < 0.15:
                triggers.append("I_Gear_Removal(+0.8)")
                trigger_pts += 0.8

            # Vet summary
            has_ihr = rng.random() < 0.08
            has_epistaxis = rng.random() < 0.04
            vet_summary = {
                "n_prior_vet_events": int(has_ihr) + int(has_epistaxis) + rng.choice([0, 0, 1]),
                "ihr_within_180d": has_ihr,
                "epistaxis_prior": has_epistaxis,
            }

            # Construct realistic HK tote odds & Betfair/AU exchange odds
            if scenario == "efficient_pass":
                # Tightly matched market vs fundamental => should yield PASS cleanly
                raw_score = base_form + trigger_pts * 0.5 + drafting_adj * 0.5
                tote_odds = round(max(2.6, min(48.0, 12.0 * math.exp(-raw_score * 0.14) * rng.uniform(0.95, 1.05))), 1)
                aus_odds = round(max(2.4, tote_odds * rng.uniform(0.97, 1.03)), 1)
                t30_odds = round(tote_odds * rng.uniform(0.96, 1.04), 1)
            elif i == fav_idx and scenario in ("fade_fav", "steam_fade"):
                # Public massively overbets favorite (short tote odds!)
                tote_odds = round(rng.uniform(1.8, 2.5), 1)
                aus_odds = round(tote_odds * rng.uniform(1.38, 1.62), 1)
                t30_odds = round(tote_odds * rng.uniform(1.10, 1.24), 1)
            elif i == value_idx and scenario != "efficient_pass":
                # Underbet by HK public -> clear positive EV
                tote_odds = round(rng.uniform(5.8, 9.8), 1)
                aus_odds = round(tote_odds * rng.uniform(0.76, 0.86), 1)
                t30_odds = round(tote_odds * rng.uniform(1.06, 1.18), 1)
            elif i == steam_idx and scenario in ("steam_fade", "steam_value"):
                # Heavy smart-money steam on Betfair/AU & HK late shortening
                tote_odds = round(rng.uniform(4.8, 8.2), 1)
                aus_odds = round(tote_odds * rng.uniform(0.70, 0.80), 1)
                t30_odds = round(tote_odds * rng.uniform(1.18, 1.36), 1)
            else:
                tote_odds = round(max(3.6, min(65.0, 13.5 * math.exp(-base_form * 0.12) * rng.uniform(0.84, 1.22))), 1)
                aus_odds = round(max(3.1, tote_odds * rng.uniform(0.91, 1.14)), 1)
                # Occasional late drifter
                if rng.random() < 0.12:
                    t30_odds = round(max(2.0, tote_odds * 0.74), 1)
                else:
                    t30_odds = round(max(2.0, tote_odds * rng.uniform(0.93, 1.10)), 1)

            open_odds = round(max(1.5, t30_odds * rng.uniform(0.94, 1.12)), 1)
            stewards_en, stewards_zh = STEWARDS_SNIPPETS[(i + rd["race_no"]) % len(STEWARDS_SNIPPETS)]

            runner = {
                "horse_no": i + 1,
                "horse_name": h_en,
                "horse_name_zh": h_zh,
                "brand_code": f"H{rd['race_no']:02d}{i+1:02d}",
                "draw": draws[i],
                "jockey": j_en,
                "jockey_zh": j_zh,
                "trainer": t_en,
                "trainer_zh": t_zh,
                "wt": rng.randint(115, 134),
                "age": 3 if is_debut else rng.randint(3, 7),
                "hk_starts": 0 if is_debut else rng.randint(2, 24),
                "days_since_last_run": 0 if is_debut else rng.randint(14, 98),
                "body_weight_delta": rng.randint(-14, 18),
                "official_rating": int(rd["rating_band"].split("-")[0]) - rng.randint(0, 18),
                "running_style": style,
                "has_prior_speed_figure": not is_debut,
                "speed_figure_s2_peak3": None if is_debut else round(rng.uniform(0.8, 7.8), 2),
                "base_form_vs_par": base_form,
                "lifecycle_base": round(rng.uniform(-1.8, 1.6), 2),
                "discrete_triggers_pts": round(trigger_pts, 2),
                "v1_trigger_flags": triggers,
                "resid_dist": round(rng.uniform(-1.2, 1.6), 2) if not is_debut else 0.0,
                "resid_surface": round(rng.uniform(-1.1, 1.8), 2) if rd["surface"] == "AWT" else round(rng.uniform(-0.6, 0.9), 2),
                "going_affinity": round(rng.uniform(-1.4, 1.6), 2),
                "soft_ground_beta": round(rng.uniform(-0.8, 1.1), 2),
                "drafting_incident_adj": drafting_adj,
                "connection_surface_delta": round(rng.uniform(-0.9, 1.4), 2),
                "ce_logit": round(rng.uniform(-0.04, 0.06), 4),
                "tote_odds": tote_odds,
                "t30_odds": t30_odds,
                "open_odds": open_odds,
                "aus_odds": aus_odds,
                "last_200m_split": round(rng.uniform(11.15, 12.15), 2),
                "last_200m_fatigue": round(rng.uniform(-0.35, 0.65), 2),
                "hkdn_ability_rating": HKDN_GRADES[min(5, max(0, 2 - int(base_form // 2.5)))],
                "hkdn_trackwork_rating": HKDN_GRADES[rng.randint(0, 4)],
                "hkdn_notes_en": f"{'Impressive trial work' if i in (value_idx, steam_idx) else 'Steady trackwork'} ahead of {rd['distance']}m {rd['surface']}.",
                "hkdn_notes_zh": f"{'試閘及快跳表現出色，狀態處於高峰' if i in (value_idx, steam_idx) else '晨操表現平穩，具備一定狀態'}，適合今場 {rd['distance']}米。",
                "spatial_incident_note": spatial_note_en,
                "spatial_incident_note_zh": spatial_note_zh,
                "stewards_extract_en": stewards_en,
                "stewards_extract_zh": stewards_zh,
                "vet_summary": vet_summary,
                "snapshots": _make_snapshots(open_odds, t30_odds, tote_odds, aus_odds, seed=rd["race_no"] * 100 + i),
                "last_6_runs": "".join(str(rng.choice([1, 2, 3, 4, 5, 6, 7, 8, 9])) for _ in range(0 if is_debut else min(6, rng.randint(2, 6)))),
            }
            runners.append(runner)

        races.append({
            "race_no": rd["race_no"],
            "race_name": rd["race_name"],
            "race_name_zh": rd["race_name_zh"],
            "post_time_hkt": rd["post_time_hkt"],
            "venue": "ST",
            "class": rd["class"],
            "class_zh": rd["class_zh"],
            "rating_band": rd["rating_band"],
            "distance": rd["distance"],
            "surface": rd["surface"],
            "surface_zh": rd["surface_zh"],
            "rail_config": rd["rail_config"],
            "going": "GOOD",
            "going_zh": "好地",
            "penetrometer": 2.74 if rd["surface"] == "Turf" else 2.86,
            "clegg_hammer": 108 if rd["surface"] == "Turf" else 96,
            "wind_kph": 12.0,
            "pace_regime": rd["pace_regime"],
            "pace_regime_zh": rd["pace_regime_zh"],
            "straight_m": 430 if rd["surface"] == "Turf" else 365,
            "track_width_m": 18.3 if rd["surface"] == "Turf" else 22.0,
            "runners": runners,
        })

    return {
        "meeting_date": "2026-12-20",
        "venue": "ST",
        "venue_zh": "沙田",
        "rail_summary": "C+3 + AWT",
        "telemetry": {
            "going": "GOOD",
            "going_zh": "好地",
            "penetrometer": 2.74,
            "clegg_hammer": 108,
            "wind_label": "NE 12 km/h",
            "wind_zh": "東北風 12 km/h",
            "weather": "Fine / 21°C",
            "weather_zh": "天晴 / 21°C",
            "humidity_pct": 62,
        },
        "source_status": {
            "hkjc_pools": {
                "status": "Active",
                "detail_zh": "香港賽馬會彩池正常（含 T-60m → T-2m 序列快照）",
                "detail_en": "HKJC pools active with T-60m → T-2m snapshot history",
            },
            "hkdn_pdf": {
                "status": "Parsed",
                "detail_zh": "已提取晨操評級、能力評級及跑法預測",
                "detail_en": "Morning trackwork, ability grades & speed roles loaded",
            },
            "betfair_exchange": {
                "status": "Live API" if betfair_key_present else "Simulated Adapter",
                "detail_zh": (
                    "已連接 BETFAIR_APP_KEY 實盤交易所"
                    if betfair_key_present
                    else "本地原型模式：使用模擬 Betfair/AU 匯差源（設定 BETFAIR_APP_KEY 可無縫切換實盤）"
                ),
                "detail_en": (
                    "Connected to live Betfair Exchange API"
                    if betfair_key_present
                    else "Prototype mode: simulated Betfair/AU exchange feed (set BETFAIR_APP_KEY for live)"
                ),
            },
            "hko_weather": {
                "status": "Active",
                "detail_zh": "香港天文台沙田站：硬度計 2.74 · 東北風 12 km/h",
                "detail_en": "HKO Sha Tin telemetry: Pen 2.74 · NE 12 km/h",
            },
        },
        "races": races,
    }


def generate_backtest_races(count: int = 240) -> List[Dict[str, Any]]:
    """Generate 240 deterministic walk-forward out-of-sample historical races (2024-2026)."""
    rng = random.Random(42026)
    records: List[Dict[str, Any]] = []
    surfaces = ["Turf", "Turf", "Turf", "Turf", "AWT"]
    classes = ["Class 2", "Class 3", "Class 3", "Class 4", "Class 4", "Class 5"]
    venues = ["ST", "ST", "HV"]

    month_cursor = 0
    for idx in range(count):
        season = "2024/25" if idx < 110 else ("2025/26" if idx < 210 else "2026/27")
        year = 2024 if idx < 50 else (2025 if idx < 165 else 2026)
        month = ((idx // 12) % 10) + 1
        if month >= 7:
            month += 2  # Skip HK summer break (Jul/Aug)
        month = min(12, month)
        day = ((idx * 3) % 27) + 1
        race_date = f"{year:04d}-{month:02d}-{day:02d}"

        venue = venues[idx % len(venues)]
        surface = "Turf" if venue == "HV" else surfaces[idx % len(surfaces)]
        race_class = classes[idx % len(classes)]

        # Simulate realistic 10-bin calibration samples + probability losses
        # Market alone slightly overbets favorites & underbets mid-tier value
        pub_ll = round(rng.gauss(1.94, 0.22), 4)
        mod_ll = round(rng.gauss(2.01, 0.24), 4)
        # Blended final consistently shaves ~0.045 log-loss off pure public tote
        edge_gain = rng.gauss(0.046 if surface == "AWT" else 0.036, 0.028)
        final_ll = round(max(0.85, pub_ll - edge_gain), 4)

        pub_brier = round(max(0.04, rng.gauss(0.0748, 0.009)), 4)
        final_brier = round(max(0.04, pub_brier - rng.gauss(0.0029, 0.0018)), 4)

        # Betting outcomes:
        # TurfEdge passes ~26% of races when no EV exists (stake=0)
        fav_faded = 1 if rng.random() < 0.42 else 0
        passed = rng.random() < 0.26
        if passed:
            te_stake = 0.0
            te_return = 0.0
        else:
            te_stake = float(rng.choice([180, 220, 260, 320, 380, 440]))
            # Honest variance with slight positive expectation (~+10.5% ROI over 240 races)
            hit_prob = 0.27 if fav_faded else 0.31
            if rng.random() < hit_prob:
                te_return = round(te_stake * rng.uniform(3.1, 6.0), 1)
            else:
                te_return = 0.0

        # Traditional Public-Fav 1B+4L forces a 400 HKD bet every race, bleeding takeout (~-11% ROI)
        trad_stake = 400.0
        if rng.random() < 0.34:
            trad_return = round(trad_stake * rng.uniform(1.85, 3.35), 1)
        else:
            trad_return = 0.0

        # Bin observations for reliability diagram (10 predicted probability buckets)
        bin_obs = []
        for b in range(10):
            mid = (b + 0.5) * 0.05  # 0.025 .. 0.475
            # Public overbets high bins (favorites) and underestimates mid bins slightly
            pub_actual = max(0.005, min(0.65, mid - (0.032 if mid >= 0.27 else -0.008) + rng.gauss(0, 0.015)))
            fin_actual = max(0.005, min(0.65, mid + rng.gauss(0.002, 0.012)))
            bin_obs.append({"bin": b, "pred": round(mid, 3), "pub_hit": round(pub_actual, 4), "final_hit": round(fin_actual, 4)})

        records.append({
            "season": season,
            "race_date": race_date,
            "venue": venue,
            "surface": surface,
            "race_class": race_class,
            "pub_logloss": pub_ll,
            "model_logloss": mod_ll,
            "final_logloss": final_ll,
            "pub_brier": pub_brier,
            "final_brier": final_brier,
            "turfedge_stake": te_stake,
            "turfedge_return": te_return,
            "trad_stake": trad_stake,
            "trad_return": trad_return,
            "fav_faded": fav_faded,
            "passed": 1 if passed else 0,
            "prob_bins": bin_obs,
        })
        month_cursor += 1

    return records
