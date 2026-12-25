"""FastAPI backend for TurfEdge Quant local runnable prototype.

Features:
- GZip compression + strong ETag / HTTP 304 caching on full-card /api/meeting
- Server-Sent Events (/api/stream/odds) for single-flight incremental live odds ticks
- Admin-protected write/sync endpoints (X-Admin-Token + rate limiter)
- SQLite persistence for 240-race walk-forward backtest & T-2m Audit Ledger
- Serves compiled Vite SPA (frontend/dist) on the same port with SPA fallback
"""

from __future__ import annotations

import asyncio
import csv
import hashlib
import hmac
import io
import json
import os
import random
import time
from collections import defaultdict
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional

from fastapi import Depends, FastAPI, File, Header, HTTPException, Query, Request, Response, UploadFile
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import FileResponse, JSONResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from .hkjc_advanced import attach_advanced_profiles, sync_advanced_batch
from .hkjc_live import fetch_live_hkjc_meeting, refresh_live_hkjc_odds
from .hkjc_results import apply_frozen_odds_to_race, compute_minutes_to_post, run_lifecycle_tick
from .quant_engine import evaluate_meeting
from .seed_data import build_seed_meeting
from .storage import Storage

FRONTEND_DIST = Path(__file__).resolve().parent.parent / "frontend" / "dist"
LIVE_POLL_INTERVAL_S = float(os.getenv("TURFEDGE_LIVE_POLL_SECONDS", "30"))


def _get_admin_token() -> str:
    return os.getenv("ADMIN_TOKEN", "").strip()


class SettleRequest(BaseModel):
    top4: Optional[List[int]] = Field(default=None, description="Finishing top-4 horse numbers; random weighted draw if omitted")


class LockRequest(BaseModel):
    mode: Optional[str] = "T-2m Lock"
    bankroll: Optional[float] = 10000.0
    daily_cap: Optional[float] = 2500.0
    kelly: Optional[float] = 0.25
    rebate: Optional[bool] = False
    min_ev: Optional[float] = 1.06
    turf_rail: Optional[float] = 0.0
    turf_pace: Optional[float] = 0.0
    awt_rail: Optional[float] = 0.0
    awt_pace: Optional[float] = 0.0
    exclude_pc: Optional[bool] = False


class AppState:
    def __init__(self) -> None:
        self.storage = Storage()
        self.data_mode: str = "OFFLINE_SEED"
        self.startup_note: str = ""
        if os.getenv("TURFEDGE_FORCE_SEED", "").lower() in ("1", "true", "yes"):
            self.raw_meeting = build_seed_meeting()
            self.raw_meeting["data_mode"] = "OFFLINE_SEED"
            self.startup_note = "Forced offline seed mode"
        else:
            try:
                self.raw_meeting = fetch_live_hkjc_meeting(self.storage)
                self.data_mode = "HKJC_LIVE"
                self.startup_note = f"Loaded live HKJC {self.raw_meeting['meeting_date']} {self.raw_meeting['venue']} ({len(self.raw_meeting['races'])} races)"
                print(f"[TurfEdge] {self.startup_note}")
            except Exception as exc:
                self.raw_meeting = build_seed_meeting()
                self.raw_meeting["data_mode"] = "OFFLINE_SEED"
                self.startup_note = f"Live HKJC fetch failed, fell back to seed: {exc}"
                print(f"[TurfEdge] {self.startup_note}")

        self.version: int = 1
        self.last_sync_at: str = datetime.now(timezone.utc).astimezone().isoformat(timespec="seconds")
        self.last_live_poll_mono: float = time.monotonic()
        self.cache: Dict[str, tuple[str, bytes]] = {}
        self.cache_hits: int = 0
        self.cache_misses: int = 0
        self.rate_buckets: Dict[str, List[float]] = defaultdict(list)
        self.tick_seq: int = 0

    def bump_version(self) -> None:
        self.version += 1
        self.last_sync_at = datetime.now(timezone.utc).astimezone().isoformat(timespec="seconds")
        self.cache.clear()

    def reload_full_meeting(self) -> Dict[str, Any]:
        try:
            self.raw_meeting = fetch_live_hkjc_meeting(self.storage)
            self.data_mode = "HKJC_LIVE"
            self.startup_note = f"Reloaded live HKJC {self.raw_meeting['meeting_date']} {self.raw_meeting['venue']}"
        except Exception as exc:
            self.raw_meeting = build_seed_meeting()
            self.raw_meeting["data_mode"] = "OFFLINE_SEED"
            self.data_mode = "OFFLINE_SEED"
            self.startup_note = f"Reload fell back to seed: {exc}"
        self.last_live_poll_mono = time.monotonic()
        self.storage.clear_overlays()
        self.bump_version()
        return {"data_mode": self.data_mode, "note": self.startup_note, "version": self.version}

    def apply_live_odds_tick(self, seed: Optional[int] = None, force: bool = False) -> Dict[str, Any]:
        if self.data_mode == "HKJC_LIVE":
            now_mono = time.monotonic()
            if not force and (now_mono - self.last_live_poll_mono) < LIVE_POLL_INTERVAL_S:
                return {
                    "seq": self.tick_seq,
                    "version": self.version,
                    "timestamp": self.last_sync_at,
                    "data_mode": self.data_mode,
                    "skipped": True,
                }
            self.last_live_poll_mono = now_mono
            self.tick_seq += 1
            info = refresh_live_hkjc_odds(self.raw_meeting, self.storage)
            self.bump_version()
            return {
                "seq": self.tick_seq,
                "version": self.version,
                "timestamp": self.last_sync_at,
                "data_mode": self.data_mode,
                **info,
            }

        # Fallback simulated tick when offline
        rng = random.Random(seed) if seed is not None else random.Random()
        self.tick_seq += 1
        updates = []
        sample_races = rng.sample(self.raw_meeting["races"], k=min(3, len(self.raw_meeting["races"])))
        for race in sample_races:
            runners = race["runners"]
            picked = rng.sample(runners, k=min(3, len(runners)))
            for r in picked:
                hk_delta = rng.uniform(0.95, 1.05)
                aus_delta = rng.uniform(0.96, 1.04)
                old_hk = float(r["tote_odds"])
                new_hk = round(max(1.3, min(85.0, old_hk * hk_delta)), 1)
                r["tote_odds"] = new_hk
                if r.get("aus_odds") is not None:
                    r["aus_odds"] = round(max(1.3, min(85.0, float(r["aus_odds"]) * aus_delta)), 1)
                if r.get("snapshots"):
                    r["snapshots"][-1]["hk_odds"] = new_hk
                    r["snapshots"][-1]["aus_odds"] = r.get("aus_odds")
                updates.append({
                    "race_no": race["race_no"],
                    "horse_no": r["horse_no"],
                    "old_hk": old_hk,
                    "new_hk": new_hk,
                })
        self.bump_version()
        return {
            "seq": self.tick_seq,
            "version": self.version,
            "timestamp": self.last_sync_at,
            "data_mode": self.data_mode,
            "updates": updates,
        }


state = AppState()

app = FastAPI(
    title="TurfEdge Quant API",
    version="4.0.0",
    description="Hong Kong racing quantitative analytics engine with live HKJC RaceCard & GraphQL odds",
)
app.add_middleware(GZipMiddleware, minimum_size=500)


def _enforce_rate_limit(client_ip: str, limit: int = 30, window_s: float = 60.0) -> None:
    now = time.monotonic()
    bucket = [ts for ts in state.rate_buckets[client_ip] if now - ts < window_s]
    if len(bucket) >= limit:
        raise HTTPException(status_code=429, detail="Rate limit exceeded — please wait before retrying.")
    bucket.append(now)
    state.rate_buckets[client_ip] = bucket


def require_admin(
    request: Request,
    x_admin_token: Optional[str] = Header(default=None, alias="X-Admin-Token"),
) -> str:
    client_ip = request.client.host if request.client else "local"
    _enforce_rate_limit(client_ip)
    expected = _get_admin_token()
    if not expected:
        raise HTTPException(
            status_code=500,
            detail="ADMIN_TOKEN secret is not configured on this server.",
        )
    if not x_admin_token or not hmac.compare_digest(x_admin_token, expected):
        raise HTTPException(
            status_code=401,
            detail="Admin token required (X-Admin-Token). Read endpoints remain public.",
        )
    return x_admin_token


def _build_meeting_config(
    mode: str,
    bankroll: float,
    daily_cap: float,
    kelly: float,
    rebate: bool,
    min_ev: float,
    turf_rail: float,
    turf_pace: float,
    awt_rail: float,
    awt_pace: float,
    exclude_pc: bool = False,
) -> Dict[str, Any]:
    return {
        "mode": mode,
        "bankroll_hkd": max(1000.0, min(1_000_000.0, bankroll)),
        "daily_cap_hkd": max(100.0, min(500_000.0, daily_cap)),
        "kelly_fraction_mult": max(0.05, min(1.0, kelly)),
        "rebate_active": rebate,
        "min_ev": max(1.00, min(1.35, min_ev)),
        "exclude_purton_chadwick": bool(exclude_pc),
        "intraday_bias": {
            "Turf": {"theta_rail": round(max(-1.0, min(1.0, turf_rail)), 2), "theta_pace": round(max(-1.0, min(1.0, turf_pace)), 2)},
            "AWT": {"theta_rail": round(max(-1.0, min(1.0, awt_rail)), 2), "theta_pace": round(max(-1.0, min(1.0, awt_pace)), 2)},
        },
    }


def _compute_meeting_cached(config: Dict[str, Any]) -> tuple[str, bytes, bool]:
    cache_key = json.dumps({"v": state.version, "cfg": config}, sort_keys=True)
    if cache_key in state.cache:
        etag, body = state.cache[cache_key]
        state.cache_hits += 1
        return etag, body, True

    m = state.raw_meeting
    m_date = m["meeting_date"]
    venue = m["venue"]
    overlays = state.storage.get_overlays()
    adv_map = state.storage.get_advanced_profiles()
    arch = state.storage.get_meeting_card_archive(m_date, venue)
    locks_map = state.storage.get_pre_race_locks_for_meeting(m_date, venue)
    res_map = state.storage.get_official_results_for_meeting(m_date, venue)
    perf_map = state.storage.get_performance_for_meeting(m_date, venue)
    emp_bias = state.storage.get_empirical_track_bias_stats(m_date, venue)

    # Restore missing races from archive
    by_no = {r["race_no"]: r for r in m.get("races", [])}
    for rno, ar in arch.items():
        if rno not in by_no or not by_no[rno].get("runners"):
            by_no[rno] = {**ar, "restored_from_archive": True}
    m["races"] = [by_no[k] for k in sorted(by_no)]

    finished_cnt = locked_cnt = 0
    for race in m["races"]:
        rno = race["race_no"]
        mtp = compute_minutes_to_post(m_date, race.get("post_time_hkt"))
        race["minutes_to_post"] = mtp
        lock = locks_map.get(rno)
        res = res_map.get(rno)
        perf = perf_map.get(rno)
        race["pre_race_lock"] = lock
        race["official_result"] = res
        race["result_evaluation"] = perf
        if lock:
            apply_frozen_odds_to_race(race, lock)
            locked_cnt += 1
        if res:
            race["race_status"] = "FINISHED"
            finished_cnt += 1
        elif lock:
            race["race_status"] = "LOCKED_PRE_RACE"
        elif mtp is not None and -4 <= mtp <= 5.5:
            race["race_status"] = "LOCKING_SOON"
        else:
            race["race_status"] = "UPCOMING"

    m["empirical_bias"] = emp_bias
    m.setdefault("source_status", {})["hkjc_official_results"] = {
        "status": "Live" if finished_cnt > 0 else ("Partial" if locked_cnt > 0 else "Pending"),
        "detail_zh": f"完場賽果 {finished_cnt}/{len(m['races'])} 場 · 臨場作實 {locked_cnt} 場 · 歷史歸檔 {emp_bias['total_hist_archived']} 場",
        "detail_en": f"Official results {finished_cnt}/{len(m['races'])} · Pre-race locked {locked_cnt} · Archived {emp_bias['total_hist_archived']}",
    }

    attach_advanced_profiles(m, adv_map)
    payload = evaluate_meeting(
        m,
        config,
        custom_overlays=overlays,
        empirical_bias=emp_bias,
        finished_results=sorted(res_map.values(), key=lambda x: x.get("race_no", 0)),
    )
    payload["meta"] = {
        "state_version": state.version,
        "last_synced_at": state.last_sync_at,
        "cache_hits": state.cache_hits,
        "cache_misses": state.cache_misses + 1,
        "custom_overlays_count": len(overlays),
        "betfair_mode": "live" if os.getenv("BETFAIR_APP_KEY") else "simulated",
    }
    raw_bytes = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    etag = f'"{hashlib.sha256(raw_bytes).hexdigest()[:20]}"'
    # Bound in-memory cache size cleanly
    if len(state.cache) > 64:
        state.cache.clear()
    state.cache[cache_key] = (etag, raw_bytes)
    state.cache_misses += 1
    return etag, raw_bytes, False


# -----------------
# Public Read APIs
# -----------------

@app.get("/api/health")
def health() -> Dict[str, Any]:
    return {
        "status": "ok",
        "version": "4.0.0",
        "data_mode": state.data_mode,
        "startup_note": state.startup_note,
        "state_version": state.version,
        "last_synced_at": state.last_sync_at,
        "betfair_adapter": "Live API" if os.getenv("BETFAIR_APP_KEY") else "Not Configured",
        "cache": {
            "entries": len(state.cache),
            "hits": state.cache_hits,
            "misses": state.cache_misses,
        },
    }


def _build_race_export_payload(meeting_eval: Dict[str, Any], race: Dict[str, Any]) -> Dict[str, Any]:
    def _runner_signals(r: Dict[str, Any]) -> List[str]:
        sigs: List[str] = []
        win_od = float(r.get("tote_odds") or 0)
        pla_od = r.get("place_odds")
        if win_od >= 6.0 and pla_od is not None and 0 < float(pla_od) <= 2.0:
            sigs.append("ABNORMAL_PLACE_FLOW")
        sd = r.get("six_d") or {}
        if sd.get("dual_resonance"):
            sigs.append("DUAL_RESONANCE")
        if r.get("steam_tag") == "STEAM":
            sigs.append("STEAM")
        if r.get("late_drifter_haircut") or sd.get("late_drift_5pct"):
            sigs.append("DRIFT")
        adv = r.get("advanced_profile") or {}
        if adv.get("avg_final_400m_vs_field") is not None and float(adv["avg_final_400m_vs_field"]) >= 0.15:
            sigs.append("FAST_FINISH_SECTIONAL")
        if r.get("rating_delta") is not None and int(r["rating_delta"]) <= -2:
            sigs.append(f"RATING_DROP_{abs(int(r['rating_delta']))}")
        if r.get("role") == "FADED_FAV":
            sigs.append("FADED_FAV")
        return sigs

    return {
        "meeting_date": meeting_eval.get("meeting_date"),
        "venue": meeting_eval.get("venue"),
        "venue_zh": meeting_eval.get("venue_zh"),
        "data_mode": meeting_eval.get("data_mode"),
        "race_no": race.get("race_no"),
        "race_name": race.get("race_name"),
        "race_name_zh": race.get("race_name_zh"),
        "post_time_hkt": race.get("post_time_hkt"),
        "class_zh": race.get("class_zh"),
        "rating_band": race.get("rating_band"),
        "distance": race.get("distance"),
        "surface": race.get("surface"),
        "rail_config": race.get("rail_config"),
        "going_zh": race.get("going_zh"),
        "pace_regime_zh": race.get("pace_regime_zh"),
        "race_status": race.get("race_status"),
        "weights": race.get("weights"),
        "telemetry": meeting_eval.get("telemetry"),
        "official_result": race.get("official_result"),
        "runners": [
            {
                "horse_no": r.get("horse_no"),
                "horse_name_zh": r.get("horse_name_zh"),
                "horse_name": r.get("horse_name"),
                "brand_code": r.get("brand_code"),
                "draw": r.get("draw"),
                "jockey_zh": r.get("jockey_zh"),
                "trainer_zh": r.get("trainer_zh"),
                "wt": r.get("wt"),
                "official_rating": r.get("official_rating"),
                "running_style": r.get("running_style"),
                "ih_index_v1": r.get("ih_index_v1"),
                "p_model": r.get("p_model"),
                "p_public": r.get("p_public"),
                "p_final": r.get("p_final"),
                "p_place": r.get("p_place"),
                "tote_odds": r.get("tote_odds"),
                "place_odds": r.get("place_odds"),
                "expected_value": r.get("expected_value"),
                "place_ev": r.get("place_ev"),
                "abnormal_place_flow": bool(
                    float(r.get("tote_odds") or 0) >= 6.0
                    and r.get("place_odds") is not None
                    and 0 < float(r["place_odds"]) <= 2.0
                ),
                "signals": _runner_signals(r),
                "six_d_total_12": (r.get("six_d") or {}).get("total_12"),
                "six_d_role": (r.get("six_d") or {}).get("six_d_role"),
                "last_6_runs": r.get("last_6_runs"),
            }
            for r in race.get("runners", [])
        ],
    }


def _load_archived_meeting_eval(meeting_date: str, venue: str, config: Dict[str, Any]) -> Dict[str, Any]:
    norm_venue = "HV" if venue.upper() == "HV" else "ST"
    arch = state.storage.get_meeting_card_archive(meeting_date, norm_venue)
    if not arch:
        raise HTTPException(status_code=404, detail=f"No archived meeting found for {meeting_date} {norm_venue}")
    overlays = state.storage.get_overlays()
    adv_map = state.storage.get_advanced_profiles()
    locks_map = state.storage.get_pre_race_locks_for_meeting(meeting_date, norm_venue)
    res_map = state.storage.get_official_results_for_meeting(meeting_date, norm_venue)
    perf_map = state.storage.get_performance_for_meeting(meeting_date, norm_venue)
    emp_bias = state.storage.get_empirical_track_bias_stats(meeting_date, norm_venue)

    races = []
    for rno in sorted(arch):
        race = json.loads(json.dumps(arch[rno]))
        lock = locks_map.get(rno)
        res = res_map.get(rno)
        perf = perf_map.get(rno)
        race["pre_race_lock"] = lock
        race["official_result"] = res
        race["result_evaluation"] = perf
        race["restored_from_archive"] = True
        race["minutes_to_post"] = -1440
        if lock:
            apply_frozen_odds_to_race(race, lock)
        elif res and res.get("finishers"):
            sp_map = {int(f["horse_no"]): float(f["win_odds"]) for f in res["finishers"] if f.get("win_odds")}
            for u in race.get("runners", []):
                if int(u["horse_no"]) in sp_map:
                    u["tote_odds"] = sp_map[int(u["horse_no"])]
        race["race_status"] = "FINISHED" if res else ("LOCKED_PRE_RACE" if lock else "UPCOMING")
        races.append(race)

    venue_zh = "跑馬地" if norm_venue == "HV" else "沙田"
    venue_en = "Happy Valley" if norm_venue == "HV" else "Sha Tin"
    going = races[0].get("going", "GOOD") if races else "GOOD"
    going_zh = races[0].get("going_zh", "好地") if races else "好地"
    rails = sorted({r.get("rail_config", "A") for r in races})
    raw = {
        "data_mode": "HKJC_ARCHIVE",
        "is_historical": True,
        "meeting_date": meeting_date,
        "venue": norm_venue,
        "venue_zh": venue_zh,
        "rail_summary": " + ".join(rails),
        "last_synced_at": datetime.now(timezone.utc).isoformat(),
        "telemetry": {
            "going": going,
            "going_zh": going_zh,
            "penetrometer": None,
            "clegg_hammer": None,
            "temperature_c": None,
            "rainfall_mm": None,
            "humidity_pct": None,
            "weather": f"{venue_en} Archived Meeting ({going})",
            "weather_zh": f"{venue_zh} 歷史歸檔賽日（{going_zh}）",
            "wind_label": "Archived",
            "wind_zh": "歷史歸檔",
        },
        "source_status": {
            "hkjc_official_results": {
                "status": "Archived",
                "detail_zh": f"歷史歸檔：{len(res_map)}/{len(races)} 場已保存官方賽果",
                "detail_en": f"Archived: {len(res_map)}/{len(races)} official results saved",
            }
        },
        "empirical_bias": emp_bias,
        "races": races,
    }
    attach_advanced_profiles(raw, adv_map)
    payload = evaluate_meeting(
        raw,
        config,
        custom_overlays=overlays,
        empirical_bias=emp_bias,
        finished_results=sorted(res_map.values(), key=lambda x: x.get("race_no", 0)),
    )
    payload["data_mode"] = "HKJC_ARCHIVE"
    payload["is_historical"] = True
    payload["meta"] = {
        "state_version": state.version,
        "last_synced_at": raw["last_synced_at"],
        "custom_overlays_count": len(overlays),
        "betfair_mode": "none",
    }
    return payload


@app.get("/api/meetings/history")
def get_meetings_history() -> Dict[str, Any]:
    live_date = state.raw_meeting.get("meeting_date", "")
    live_venue = state.raw_meeting.get("venue", "ST")
    archived = state.storage.list_archived_meetings()
    items: List[Dict[str, Any]] = []
    seen = set()
    for a in archived:
        is_live = a["meeting_date"] == live_date and a["venue"] == live_venue
        seen.add((a["meeting_date"], a["venue"]))
        items.append({**a, "is_live": is_live})
    if live_date and (live_date, live_venue) not in seen:
        items.insert(0, {
            "meeting_date": live_date,
            "venue": live_venue,
            "venue_zh": "跑馬地" if live_venue == "HV" else "沙田",
            "total_races": len(state.raw_meeting.get("races", [])),
            "finished_races": 0,
            "locked_races": 0,
            "is_live": True,
        })
    items.sort(key=lambda x: (x["meeting_date"], 1 if x["is_live"] else 0, x["venue"]), reverse=True)
    return {"live_meeting_date": live_date, "live_venue": live_venue, "meetings": items}


@app.get("/api/results-archive")
def get_results_archive() -> Dict[str, Any]:
    return state.storage.get_results_archive_summary(200)


@app.get("/api/meeting")
def get_meeting(
    request: Request,
    mode: str = Query(default="Mode B", pattern=r"^(Mode A|Mode B|T-2m Lock)$"),
    bankroll: float = Query(default=10000.0),
    daily_cap: float = Query(default=2500.0),
    kelly: float = Query(default=0.25),
    rebate: bool = Query(default=False),
    min_ev: float = Query(default=1.06),
    turf_rail: float = Query(default=0.0),
    turf_pace: float = Query(default=0.0),
    awt_rail: float = Query(default=0.0),
    awt_pace: float = Query(default=0.0),
    exclude_pc: bool = Query(default=False),
    meeting_date: Optional[str] = Query(default=None),
    venue: Optional[str] = Query(default=None),
) -> Response:
    config = _build_meeting_config(
        mode, bankroll, daily_cap, kelly, rebate, min_ev, turf_rail, turf_pace, awt_rail, awt_pace, exclude_pc
    )
    req_date = (meeting_date or "").strip()
    req_venue = (venue or "").strip().upper()
    if req_date and (req_date != state.raw_meeting.get("meeting_date") or (req_venue and req_venue != state.raw_meeting.get("venue"))):
        payload = _load_archived_meeting_eval(req_date, req_venue or "ST", config)
        raw_bytes = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        etag = f'"{hashlib.sha256(raw_bytes).hexdigest()[:20]}"'
        return Response(
            content=raw_bytes,
            media_type="application/json; charset=utf-8",
            headers={"ETag": etag, "Cache-Control": "public, max-age=60"},
        )
    etag, body, was_hit = _compute_meeting_cached(config)
    headers = {
        "ETag": etag,
        "Cache-Control": "public, max-age=5, must-revalidate",
        "X-Cache": "HIT" if was_hit else "MISS",
        "X-State-Version": str(state.version),
    }
    inm = request.headers.get("if-none-match")
    if inm and inm.strip() == etag:
        return Response(status_code=304, headers=headers)
    return Response(content=body, media_type="application/json; charset=utf-8", headers=headers)


@app.get("/api/race/{race_no}/export")
def export_single_race(
    race_no: int,
    mode: str = Query(default="Mode B", pattern=r"^(Mode A|Mode B|T-2m Lock)$"),
    bankroll: float = Query(default=10000.0),
    daily_cap: float = Query(default=2500.0),
    kelly: float = Query(default=0.25),
    rebate: bool = Query(default=False),
    min_ev: float = Query(default=1.06),
    turf_rail: float = Query(default=0.0),
    turf_pace: float = Query(default=0.0),
    awt_rail: float = Query(default=0.0),
    awt_pace: float = Query(default=0.0),
    exclude_pc: bool = Query(default=False),
    meeting_date: Optional[str] = Query(default=None),
    venue: Optional[str] = Query(default=None),
) -> Dict[str, Any]:
    config = _build_meeting_config(
        mode, bankroll, daily_cap, kelly, rebate, min_ev, turf_rail, turf_pace, awt_rail, awt_pace, exclude_pc
    )
    req_date = (meeting_date or "").strip()
    req_venue = (venue or "").strip().upper()
    if req_date and (req_date != state.raw_meeting.get("meeting_date") or (req_venue and req_venue != state.raw_meeting.get("venue"))):
        meeting_eval = _load_archived_meeting_eval(req_date, req_venue or "ST", config)
    else:
        _, raw_bytes, _ = _compute_meeting_cached(config)
        meeting_eval = json.loads(raw_bytes.decode("utf-8"))
    race = next((r for r in meeting_eval.get("races", []) if r["race_no"] == race_no), None)
    if not race:
        raise HTTPException(status_code=404, detail=f"Race {race_no} not found")
    return _build_race_export_payload(meeting_eval, race)


@app.get("/api/snapshots/{race_no}")
def get_snapshots(race_no: int) -> Dict[str, Any]:
    race = next((r for r in state.raw_meeting["races"] if r["race_no"] == race_no), None)
    if not race:
        raise HTTPException(status_code=404, detail=f"Race {race_no} not found")
    return {
        "race_no": race_no,
        "venue": race["venue"],
        "last_synced_at": state.last_sync_at,
        "runners": [
            {
                "horse_no": r["horse_no"],
                "horse_name": r["horse_name"],
                "horse_name_zh": r["horse_name_zh"],
                "snapshots": r["snapshots"],
            }
            for r in race["runners"]
        ],
    }


@app.get("/api/backtest")
def get_backtest() -> Dict[str, Any]:
    return state.storage.get_backtest_summary()


@app.get("/api/audit-ledger")
def get_audit_ledger() -> Dict[str, Any]:
    return state.storage.list_ledger()


@app.get("/api/stream/odds")
async def stream_odds(request: Request) -> StreamingResponse:
    """SSE stream delivering shared single-flight HKJC odds ticks + 10s heartbeats."""

    async def event_generator():
        initial = {
            "type": "connected",
            "data_mode": state.data_mode,
            "version": state.version,
            "timestamp": state.last_sync_at,
            "message": f"Connected ({state.data_mode})",
        }
        yield f"event: status\ndata: {json.dumps(initial)}\n\n"
        while True:
            if await request.is_disconnected():
                break
            await asyncio.sleep(10.0)
            if await request.is_disconnected():
                break
            if state.data_mode == "HKJC_LIVE":
                if (time.monotonic() - state.last_live_poll_mono) >= LIVE_POLL_INTERVAL_S:
                    tick = await asyncio.to_thread(state.apply_live_odds_tick, None, False)
                    if not tick.get("skipped"):
                        yield f"event: tick\ndata: {json.dumps(tick)}\n\n"
                        continue
                hb = {"version": state.version, "data_mode": state.data_mode, "ts": state.last_sync_at}
                yield f"event: status\ndata: {json.dumps(hb)}\n\n"
            else:
                tick = state.apply_live_odds_tick()
                yield f"event: tick\ndata: {json.dumps(tick)}\n\n"

    return StreamingResponse(
        event_generator(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


# -----------------
# Admin Write APIs
# -----------------

@app.post("/api/admin/sync/live")
def admin_sync_live(_: str = Depends(require_admin)) -> Dict[str, Any]:
    tick = state.apply_live_odds_tick(force=True)
    return {"ok": True, "action": "sync_live", **tick}


@app.post("/api/admin/sync/full")
def admin_sync_full(_: str = Depends(require_admin)) -> Dict[str, Any]:
    info = state.reload_full_meeting()
    return {
        "ok": True,
        "action": "sync_full",
        "timestamp": state.last_sync_at,
        **info,
    }


@app.post("/api/admin/sync/advanced")
def admin_sync_advanced(_: str = Depends(require_admin)) -> Dict[str, Any]:
    if state.data_mode != "HKJC_LIVE":
        raise HTTPException(status_code=503, detail="Live HKJC meeting unavailable for advanced sync")
    res = sync_advanced_batch(state.storage, state.raw_meeting, max_fetches=16)
    state.bump_version()
    return {
        "ok": True,
        "action": "sync_advanced",
        "meeting_date": state.raw_meeting.get("meeting_date"),
        **res,
        "timestamp": datetime.now(timezone.utc).isoformat(),
    }


@app.post("/api/admin/sync/lifecycle")
def admin_sync_lifecycle(_: str = Depends(require_admin)) -> Dict[str, Any]:
    if state.data_mode != "HKJC_LIVE":
        raise HTTPException(status_code=503, detail="Live HKJC meeting unavailable for lifecycle sync")
    res = run_lifecycle_tick(state.storage, state.raw_meeting, max_result_fetches=6)
    state.bump_version()
    return {
        "ok": True,
        "action": "sync_lifecycle",
        **res,
        "timestamp": datetime.now(timezone.utc).isoformat(),
    }


@app.post("/api/admin/lock-t2m/{race_no}")
def admin_lock_t2m(
    race_no: int,
    body: LockRequest,
    _: str = Depends(require_admin),
) -> Dict[str, Any]:
    cfg = _build_meeting_config(
        mode=body.mode or "T-2m Lock",
        bankroll=body.bankroll or 10000.0,
        daily_cap=body.daily_cap or 2500.0,
        kelly=body.kelly or 0.25,
        rebate=bool(body.rebate),
        min_ev=body.min_ev or 1.06,
        turf_rail=body.turf_rail or 0.0,
        turf_pace=body.turf_pace or 0.0,
        awt_rail=body.awt_rail or 0.0,
        awt_pace=body.awt_pace or 0.0,
        exclude_pc=bool(body.exclude_pc),
    )
    overlays = state.storage.get_overlays()
    evaluated = evaluate_meeting(state.raw_meeting, cfg, custom_overlays=overlays)
    race = next((r for r in evaluated["races"] if r["race_no"] == race_no), None)
    if not race:
        raise HTTPException(status_code=404, detail=f"Race {race_no} not found")

    strat = race["strategy"]
    tickets = strat["portfolio_tickets"]
    record = state.storage.insert_t2m_lock({
        "meeting_date": evaluated["meeting_date"],
        "race_no": race_no,
        "race_name_zh": race["race_name_zh"],
        "race_name_en": race["race_name"],
        "execution_mode": cfg["mode"],
        "alpha_used": race["weights"]["alpha"],
        "strategy_type": strat["strategy_type"],
        "tickets": tickets,
        "total_stake_hkd": strat["total_armed_stake_hkd"],
        "avg_ev": strat["comparison"]["turfedge_portfolio_avg_ev"],
    })
    return {"ok": True, "lock": record, "race_no": race_no, "tickets_locked": len(tickets)}


@app.post("/api/admin/settle/{lock_id}")
def admin_settle(
    lock_id: int,
    body: SettleRequest,
    _: str = Depends(require_admin),
) -> Dict[str, Any]:
    ledger = state.storage.list_ledger()
    entry = next((e for e in ledger["entries"] if e["id"] == lock_id), None)
    if not entry:
        raise HTTPException(status_code=404, detail=f"Ledger entry {lock_id} not found")

    top4 = body.top4
    if not top4 or len(top4) < 2:
        # Weighted realistic finish draw from the race's p_final vector
        race = next((r for r in state.raw_meeting["races"] if r["race_no"] == entry["race_no"]), None)
        if race:
            nos = [r["horse_no"] for r in race["runners"]]
            weights = [1.0 / max(float(r["tote_odds"]), 1.2) for r in race["runners"]]
            picked: List[int] = []
            pool_nos = list(nos)
            pool_w = list(weights)
            for _ in range(min(4, len(pool_nos))):
                chosen = random.choices(pool_nos, weights=pool_w, k=1)[0]
                idx = pool_nos.index(chosen)
                picked.append(chosen)
                pool_nos.pop(idx)
                pool_w.pop(idx)
            top4 = picked
        else:
            top4 = [1, 2, 3, 4]

    result = state.storage.settle_t2m_lock(lock_id, top4)
    if not result:
        raise HTTPException(status_code=404, detail=f"Ledger entry {lock_id} not found")
    return {"ok": True, "settlement": result}


@app.post("/api/admin/upload-csv")
async def admin_upload_csv(
    file: UploadFile = File(...),
    _: str = Depends(require_admin),
) -> Dict[str, Any]:
    raw_text = (await file.read()).decode("utf-8-sig", errors="replace")
    reader = csv.DictReader(io.StringIO(raw_text))
    parsed_rows: List[Dict[str, Any]] = []
    for row in reader:
        if not row.get("race_no") or not row.get("horse_no"):
            continue
        item: Dict[str, Any] = {
            "race_no": int(row["race_no"]),
            "horse_no": int(row["horse_no"]),
        }
        if row.get("tote_odds"):
            item["tote_odds"] = float(row["tote_odds"])
        if row.get("aus_odds"):
            item["aus_odds"] = float(row["aus_odds"])
        if row.get("base_form_vs_par"):
            item["base_form_vs_par"] = float(row["base_form_vs_par"])
        parsed_rows.append(item)

    if not parsed_rows:
        raise HTTPException(
            status_code=400,
            detail="CSV must include race_no,horse_no and at least one of tote_odds,aus_odds,base_form_vs_par",
        )

    applied = state.storage.upsert_overlays(parsed_rows)
    state.bump_version()
    return {"ok": True, "rows_applied": applied, "version": state.version}


# -----------------
# Static SPA Hosting
# -----------------

if (FRONTEND_DIST / "assets").exists():
    app.mount("/assets", StaticFiles(directory=str(FRONTEND_DIST / "assets")), name="assets")


@app.get("/{full_path:path}", include_in_schema=False)
def serve_spa(full_path: str) -> Response:
    if full_path.startswith("api/"):
        raise HTTPException(status_code=404, detail="API endpoint not found")
    if FRONTEND_DIST.exists():
        candidate = FRONTEND_DIST / full_path
        if full_path and candidate.is_file():
            return FileResponse(str(candidate))
        index_file = FRONTEND_DIST / "index.html"
        if index_file.exists():
            return FileResponse(str(index_file))
    return JSONResponse(
        {
            "message": "TurfEdge Quant API is running. Build frontend/dist to view the UI.",
            "health": "/api/health",
        }
    )
