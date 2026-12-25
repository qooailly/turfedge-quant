"""SQLite storage layer for TurfEdge Quant backtest history, T-2m audit ledger, and CSV overlays."""

from __future__ import annotations

import json
import sqlite3
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from .seed_data import generate_backtest_races

DEFAULT_DB_PATH = Path(__file__).resolve().parent / "data" / "turfedge.db"


class Storage:
    def __init__(self, db_path: Optional[Path] = None) -> None:
        self.db_path = Path(db_path) if db_path else DEFAULT_DB_PATH
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self._init_schema()
        self._seed_if_empty()

    def _connect(self) -> sqlite3.Connection:
        conn = sqlite3.connect(str(self.db_path), timeout=15.0)
        conn.row_factory = sqlite3.Row
        return conn

    def _init_schema(self) -> None:
        with self._connect() as conn:
            conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS backtest_races (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    season TEXT NOT NULL,
                    race_date TEXT NOT NULL,
                    venue TEXT NOT NULL,
                    surface TEXT NOT NULL,
                    race_class TEXT NOT NULL,
                    pub_logloss REAL NOT NULL,
                    model_logloss REAL NOT NULL,
                    final_logloss REAL NOT NULL,
                    pub_brier REAL NOT NULL,
                    final_brier REAL NOT NULL,
                    turfedge_stake REAL NOT NULL,
                    turfedge_return REAL NOT NULL,
                    trad_stake REAL NOT NULL,
                    trad_return REAL NOT NULL,
                    fav_faded INTEGER NOT NULL DEFAULT 0,
                    passed INTEGER NOT NULL DEFAULT 0,
                    prob_bins_json TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS t2m_audit_ledger (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    meeting_date TEXT NOT NULL,
                    race_no INTEGER NOT NULL,
                    race_name_zh TEXT NOT NULL,
                    race_name_en TEXT NOT NULL,
                    locked_at TEXT NOT NULL,
                    execution_mode TEXT NOT NULL,
                    alpha_used REAL NOT NULL,
                    strategy_type TEXT NOT NULL,
                    tickets_json TEXT NOT NULL,
                    total_stake_hkd REAL NOT NULL,
                    avg_ev REAL NOT NULL,
                    status TEXT NOT NULL DEFAULT 'LOCKED',
                    result_top4_json TEXT,
                    payout_hkd REAL,
                    pnl_hkd REAL,
                    settled_at TEXT
                );

                CREATE TABLE IF NOT EXISTS custom_overlays (
                    race_no INTEGER NOT NULL,
                    horse_no INTEGER NOT NULL,
                    tote_odds REAL,
                    aus_odds REAL,
                    base_form_vs_par REAL,
                    updated_at TEXT NOT NULL,
                    PRIMARY KEY (race_no, horse_no)
                );

                CREATE TABLE IF NOT EXISTS odds_snapshots (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    meeting_date TEXT NOT NULL,
                    race_no INTEGER NOT NULL,
                    horse_no INTEGER NOT NULL,
                    captured_at TEXT NOT NULL,
                    hk_odds REAL,
                    pla_odds REAL,
                    aus_odds REAL
                );

                CREATE INDEX IF NOT EXISTS idx_odds_snapshots_lookup
                ON odds_snapshots (meeting_date, race_no, horse_no, id DESC);

                CREATE TABLE IF NOT EXISTS horse_advanced_profiles (
                    brand_code TEXT PRIMARY KEY,
                    horse_name_zh TEXT,
                    runs_parsed INTEGER NOT NULL DEFAULT 0,
                    true_running_style TEXT,
                    avg_early_pos_pct REAL,
                    avg_mid_pos_pct REAL,
                    avg_finish_gain REAL,
                    recent_running_positions TEXT,
                    avg_early_400m_vs_field REAL,
                    avg_final_400m_s REAL,
                    avg_final_400m_vs_field REAL,
                    avg_last_200m_s REAL,
                    avg_last_200m_fatigue REAL,
                    sectional_runs_count INTEGER NOT NULL DEFAULT 0,
                    bt_date TEXT,
                    bt_pos TEXT,
                    bt_time TEXT,
                    bt_comment_zh TEXT,
                    recent_races_json TEXT,
                    updated_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS race_sectional_cache (
                    race_key TEXT PRIMARY KEY,
                    race_date TEXT NOT NULL,
                    race_no INTEGER NOT NULL,
                    distance INTEGER,
                    median_first_sec REAL,
                    median_final_400m REAL,
                    median_last_200m REAL,
                    entries_json TEXT NOT NULL,
                    fetched_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS advanced_sync_meta (
                    key TEXT PRIMARY KEY,
                    value TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS meeting_card_archive (
                    meeting_date TEXT NOT NULL,
                    venue TEXT NOT NULL,
                    race_no INTEGER NOT NULL,
                    race_name_zh TEXT NOT NULL,
                    post_time_hkt TEXT,
                    surface TEXT,
                    rail_config TEXT,
                    distance INTEGER,
                    raw_race_json TEXT NOT NULL,
                    captured_at TEXT NOT NULL,
                    PRIMARY KEY (meeting_date, venue, race_no)
                );

                CREATE TABLE IF NOT EXISTS race_pre_race_locks (
                    meeting_date TEXT NOT NULL,
                    venue TEXT NOT NULL,
                    race_no INTEGER NOT NULL,
                    post_time_hkt TEXT,
                    locked_at TEXT NOT NULL,
                    minutes_before_post REAL,
                    lock_source TEXT NOT NULL,
                    banker_no INTEGER,
                    banker_name_zh TEXT,
                    banker_odds REAL,
                    banker_p_final REAL,
                    legs_json TEXT NOT NULL,
                    final_odds_json TEXT NOT NULL,
                    runners_eval_json TEXT NOT NULL,
                    strategy_json TEXT NOT NULL,
                    alpha_used REAL,
                    PRIMARY KEY (meeting_date, venue, race_no)
                );

                CREATE TABLE IF NOT EXISTS race_official_results (
                    meeting_date TEXT NOT NULL,
                    venue TEXT NOT NULL,
                    race_no INTEGER NOT NULL,
                    race_name_zh TEXT,
                    surface TEXT,
                    rail_config TEXT,
                    distance INTEGER,
                    going_zh TEXT,
                    race_class_zh TEXT,
                    field_size INTEGER,
                    top4_json TEXT NOT NULL,
                    finishers_json TEXT NOT NULL,
                    dividends_json TEXT NOT NULL,
                    winner_draw INTEGER,
                    winner_early_pos REAL,
                    top3_avg_draw_pct REAL,
                    top3_avg_early_pct REAL,
                    sectional_synced INTEGER NOT NULL DEFAULT 0,
                    fetched_at TEXT NOT NULL,
                    PRIMARY KEY (meeting_date, venue, race_no)
                );

                CREATE TABLE IF NOT EXISTS historical_race_performance (
                    meeting_date TEXT NOT NULL,
                    venue TEXT NOT NULL,
                    race_no INTEGER NOT NULL,
                    surface TEXT,
                    rail_config TEXT,
                    distance INTEGER,
                    has_pre_race_lock INTEGER NOT NULL DEFAULT 0,
                    banker_no INTEGER,
                    legs_json TEXT NOT NULL,
                    top4_json TEXT NOT NULL,
                    winner_no INTEGER,
                    winner_win_div REAL,
                    banker_won INTEGER NOT NULL DEFAULT 0,
                    banker_placed INTEGER NOT NULL DEFAULT 0,
                    qin_1b4l_hit INTEGER NOT NULL DEFAULT 0,
                    qin_1b4l_return REAL NOT NULL DEFAULT 0,
                    qpl_1b4l_hits INTEGER NOT NULL DEFAULT 0,
                    qpl_1b4l_return REAL NOT NULL DEFAULT 0,
                    tri_1b4l_hit INTEGER NOT NULL DEFAULT 0,
                    tri_1b4l_return REAL NOT NULL DEFAULT 0,
                    model_logloss REAL,
                    pub_logloss REAL,
                    final_logloss REAL,
                    final_brier REAL,
                    pub_brier REAL,
                    evaluated_at TEXT NOT NULL,
                    PRIMARY KEY (meeting_date, venue, race_no)
                );
                """
            )

    def _seed_if_empty(self) -> None:
        with self._connect() as conn:
            count = conn.execute("SELECT COUNT(*) FROM backtest_races").fetchone()[0]
            if count == 0:
                rows = generate_backtest_races(240)
                conn.executemany(
                    """
                    INSERT INTO backtest_races (
                        season, race_date, venue, surface, race_class,
                        pub_logloss, model_logloss, final_logloss,
                        pub_brier, final_brier,
                        turfedge_stake, turfedge_return,
                        trad_stake, trad_return,
                        fav_faded, passed, prob_bins_json
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    [
                        (
                            r["season"], r["race_date"], r["venue"], r["surface"], r["race_class"],
                            r["pub_logloss"], r["model_logloss"], r["final_logloss"],
                            r["pub_brier"], r["final_brier"],
                            r["turfedge_stake"], r["turfedge_return"],
                            r["trad_stake"], r["trad_return"],
                            r["fav_faded"], r["passed"], json.dumps(r["prob_bins"]),
                        )
                        for r in rows
                    ],
                )

            # Do NOT seed fake 2026-12-16 demo ledger records; real live results populate unified ledger automatically.

    def get_backtest_summary(self) -> Dict[str, Any]:
        with self._connect() as conn:
            rows = conn.execute("SELECT * FROM backtest_races ORDER BY id ASC").fetchall()

        n = len(rows)
        if n == 0:
            return {"total_races": 0}

        pub_ll = sum(r["pub_logloss"] for r in rows) / n
        mod_ll = sum(r["model_logloss"] for r in rows) / n
        fin_ll = sum(r["final_logloss"] for r in rows) / n
        pub_brier = sum(r["pub_brier"] for r in rows) / n
        fin_brier = sum(r["final_brier"] for r in rows) / n

        te_stake_tot = 0.0
        te_ret_tot = 0.0
        tr_stake_tot = 0.0
        tr_ret_tot = 0.0

        te_peak = 0.0
        te_dd = 0.0
        tr_peak = 0.0
        tr_dd = 0.0

        equity_curve = []
        bin_acc = [{"pred": (b + 0.5) * 0.05, "pub_sum": 0.0, "fin_sum": 0.0, "cnt": 0} for b in range(10)]
        by_surface: Dict[str, Dict[str, float]] = {}

        fade_races = 0
        fade_profit = 0.0
        fade_stake = 0.0
        passed_races = 0

        for idx, r in enumerate(rows):
            te_stake_tot += r["turfedge_stake"]
            te_ret_tot += r["turfedge_return"]
            tr_stake_tot += r["trad_stake"]
            tr_ret_tot += r["trad_return"]

            te_pnl = te_ret_tot - te_stake_tot
            tr_pnl = tr_ret_tot - tr_stake_tot
            te_peak = max(te_peak, te_pnl)
            tr_peak = max(tr_peak, tr_pnl)
            te_dd = max(te_dd, te_peak - te_pnl)
            tr_dd = max(tr_dd, tr_peak - tr_pnl)

            if r["passed"]:
                passed_races += 1
            if r["fav_faded"]:
                fade_races += 1
                fade_stake += r["turfedge_stake"]
                fade_profit += r["turfedge_return"] - r["turfedge_stake"]

            surf = r["surface"]
            sb = by_surface.setdefault(surf, {"races": 0, "te_stake": 0.0, "te_ret": 0.0, "tr_stake": 0.0, "tr_ret": 0.0, "pub_ll": 0.0, "fin_ll": 0.0})
            sb["races"] += 1
            sb["te_stake"] += r["turfedge_stake"]
            sb["te_ret"] += r["turfedge_return"]
            sb["tr_stake"] += r["trad_stake"]
            sb["tr_ret"] += r["trad_return"]
            sb["pub_ll"] += r["pub_logloss"]
            sb["fin_ll"] += r["final_logloss"]

            bins = json.loads(r["prob_bins_json"])
            for bo in bins:
                b = bo["bin"]
                bin_acc[b]["pub_sum"] += bo["pub_hit"]
                bin_acc[b]["fin_sum"] += bo["final_hit"]
                bin_acc[b]["cnt"] += 1

            # Sample equity curve every 4 races + final
            if idx % 4 == 0 or idx == n - 1:
                equity_curve.append({
                    "race_idx": idx + 1,
                    "race_date": r["race_date"],
                    "turfedge_pnl": round(te_pnl, 0),
                    "turfedge_roi_pct": round((te_pnl / te_stake_tot * 100.0) if te_stake_tot > 0 else 0.0, 2),
                    "trad_pnl": round(tr_pnl, 0),
                    "trad_roi_pct": round((tr_pnl / tr_stake_tot * 100.0) if tr_stake_tot > 0 else 0.0, 2),
                })

        calibration = [
            {
                "pred": round(b["pred"], 3),
                "pub_actual": round(b["pub_sum"] / max(b["cnt"], 1), 4),
                "final_actual": round(b["fin_sum"] / max(b["cnt"], 1), 4),
            }
            for b in bin_acc
        ]

        surface_breakdown = []
        for surf, sb in by_surface.items():
            cnt = max(sb["races"], 1)
            surface_breakdown.append({
                "surface": surf,
                "races": int(sb["races"]),
                "pub_logloss": round(sb["pub_ll"] / cnt, 4),
                "final_logloss": round(sb["fin_ll"] / cnt, 4),
                "turfedge_roi_pct": round(((sb["te_ret"] - sb["te_stake"]) / max(sb["te_stake"], 1.0)) * 100.0, 2),
                "trad_roi_pct": round(((sb["tr_ret"] - sb["tr_stake"]) / max(sb["tr_stake"], 1.0)) * 100.0, 2),
            })

        return {
            "total_races": n,
            "seasons": "2024/25 – 2026/27 (Walk-Forward OOS)",
            "kpis": {
                "pub_logloss": round(pub_ll, 4),
                "model_logloss": round(mod_ll, 4),
                "final_logloss": round(fin_ll, 4),
                "logloss_delta": round(fin_ll - pub_ll, 4),
                "pub_brier": round(pub_brier, 4),
                "final_brier": round(fin_brier, 4),
                "turfedge_stake_hkd": round(te_stake_tot, 0),
                "turfedge_pnl_hkd": round(te_ret_tot - te_stake_tot, 0),
                "turfedge_roi_pct": round(((te_ret_tot - te_stake_tot) / max(te_stake_tot, 1.0)) * 100.0, 2),
                "turfedge_max_drawdown_hkd": round(te_dd, 0),
                "trad_stake_hkd": round(tr_stake_tot, 0),
                "trad_pnl_hkd": round(tr_ret_tot - tr_stake_tot, 0),
                "trad_roi_pct": round(((tr_ret_tot - tr_stake_tot) / max(tr_stake_tot, 1.0)) * 100.0, 2),
                "trad_max_drawdown_hkd": round(tr_dd, 0),
                "passed_races": passed_races,
                "passed_pct": round(passed_races / n * 100.0, 1),
                "fade_fav_races": fade_races,
                "fade_fav_roi_pct": round((fade_profit / max(fade_stake, 1.0)) * 100.0, 2),
            },
            "calibration_curve": calibration,
            "equity_curve": equity_curve,
            "surface_breakdown": surface_breakdown,
        }

    def list_ledger(self) -> Dict[str, Any]:
        archive = self.get_results_archive_summary(200)
        with self._connect() as conn:
            rows = conn.execute("SELECT * FROM t2m_audit_ledger ORDER BY id DESC").fetchall()
            pending_locks = conn.execute(
                """
                SELECT l.meeting_date, l.venue, l.race_no, l.locked_at,
                       l.banker_no, l.banker_name_zh, l.banker_odds, l.legs_json, l.alpha_used
                FROM race_pre_race_locks l
                LEFT JOIN race_official_results r
                  ON l.meeting_date = r.meeting_date AND l.venue = r.venue AND l.race_no = r.race_no
                WHERE r.race_no IS NULL
                ORDER BY l.meeting_date DESC, l.race_no DESC
                """
            ).fetchall()
            card_rows = conn.execute(
                "SELECT meeting_date, venue, race_no, race_name_zh FROM meeting_card_archive"
            ).fetchall()

        card_meta = {(c["meeting_date"], int(c["race_no"])): (c["venue"], c["race_name_zh"] or "") for c in card_rows}
        meetings = set()
        settled_stake = 0.0
        settled_pnl = 0.0
        locked_stake = 0.0

        def _build_1b4l_tickets(banker_no: Optional[int], legs: List[int], stake_each: float = 10.0) -> List[Dict[str, Any]]:
            if banker_no is None or not legs:
                return []
            return [
                {
                    "pool": "QIN",
                    "selection": f"{min(banker_no, lg)}-{max(banker_no, lg)}",
                    "horse_nos": [banker_no, lg],
                    "label": f"連贏 #{banker_no}+#{lg}",
                    "label_en": f"QIN #{banker_no}+#{lg}",
                    "prob": 0,
                    "odds": 0,
                    "ev": 0,
                    "kelly_fraction": 0,
                    "preview_stake_hkd": stake_each,
                    "stake_hkd": stake_each,
                    "status": "SETTLED",
                    "uses_faded_fav": False,
                }
                for lg in legs
            ]

        manual_entries = []
        for r in rows:
            tickets = json.loads(r["tickets_json"] or "[]")
            top4 = json.loads(r["result_top4_json"]) if r["result_top4_json"] else None
            meta = card_meta.get((r["meeting_date"], int(r["race_no"])))
            venue = meta[0] if meta else ""
            meetings.add((r["meeting_date"], venue or ""))
            if r["status"] == "SETTLED":
                settled_stake += float(r["total_stake_hkd"])
                settled_pnl += float(r["pnl_hkd"] or 0.0)
            else:
                locked_stake += float(r["total_stake_hkd"])
            manual_entries.append({
                "id": r["id"],
                "meeting_date": r["meeting_date"],
                "venue": venue,
                "race_no": r["race_no"],
                "race_name_zh": r["race_name_zh"],
                "race_name_en": r["race_name_en"],
                "locked_at": r["locked_at"],
                "execution_mode": r["execution_mode"],
                "alpha_used": r["alpha_used"],
                "strategy_type": r["strategy_type"],
                "tickets": tickets,
                "total_stake_hkd": r["total_stake_hkd"],
                "avg_ev": r["avg_ev"],
                "status": r["status"],
                "result_top4": top4,
                "payout_hkd": r["payout_hkd"],
                "pnl_hkd": r["pnl_hkd"],
                "settled_at": r["settled_at"],
                "record_source": "MANUAL_T2M",
                "can_manual_settle": r["status"] == "LOCKED",
                "archive_detail": None,
            })

        synth_id = -1
        archive_entries = []
        for rc in archive["races"]:
            meetings.add((rc["meeting_date"], rc["venue"]))
            tickets = _build_1b4l_tickets(rc["banker_no"], rc["legs"], 10.0)
            stake = 40.0
            payout = round(float(rc["qin_1b4l_return"] or 0.0), 1)
            pnl = round(payout - stake, 1)
            settled_stake += stake
            settled_pnl += pnl
            archive_entries.append({
                "id": synth_id,
                "meeting_date": rc["meeting_date"],
                "venue": rc["venue"],
                "race_no": rc["race_no"],
                "race_name_zh": rc["race_name_zh"],
                "race_name_en": f"{rc['venue']} R{rc['race_no']}",
                "locked_at": rc["locked_at"] or f"{rc['meeting_date']}T00:00:00Z",
                "execution_mode": "T-3m Auto Lock" if rc["has_pre_race_lock"] else "Official Archive",
                "alpha_used": 0.0,
                "strategy_type": "VALUE_ANCHOR",
                "tickets": tickets,
                "total_stake_hkd": stake,
                "avg_ev": 0.0,
                "status": "SETTLED",
                "result_top4": rc["top4"],
                "payout_hkd": payout,
                "pnl_hkd": pnl,
                "settled_at": rc["locked_at"] or f"{rc['meeting_date']}T00:00:00Z",
                "record_source": "AUTO_PRE_RACE_LOCK" if rc["has_pre_race_lock"] else "OFFICIAL_ARCHIVE",
                "can_manual_settle": False,
                "archive_detail": {
                    "banker_no": rc["banker_no"],
                    "banker_name_zh": rc["banker_name_zh"],
                    "banker_odds": rc["banker_odds"],
                    "legs": rc["legs"],
                    "banker_won": rc["banker_won"],
                    "banker_placed": rc["banker_placed"],
                    "qin_1b4l_hit": rc["qin_1b4l_hit"],
                    "qin_1b4l_return": rc["qin_1b4l_return"],
                    "qpl_1b4l_hits": rc["qpl_1b4l_hits"],
                    "qpl_1b4l_return": rc["qpl_1b4l_return"],
                    "tri_1b4l_hit": rc["tri_1b4l_hit"],
                    "tri_1b4l_return": rc["tri_1b4l_return"],
                    "win_div": rc["win_div"],
                    "qin_div": rc["qin_div"],
                    "tri_div": rc["tri_div"],
                    "winner_draw": rc["winner_draw"],
                    "surface": rc["surface"],
                    "distance": rc["distance"],
                    "rail_config": rc["rail_config"],
                    "has_pre_race_lock": rc["has_pre_race_lock"],
                },
            })
            synth_id -= 1

        pending_entries = []
        for lk in pending_locks:
            legs_raw = json.loads(lk["legs_json"] or "[]")
            leg_nos = [int(x["horse_no"]) for x in legs_raw if x.get("horse_no")]
            tickets = _build_1b4l_tickets(lk["banker_no"], leg_nos, 10.0)
            stake = len(tickets) * 10.0
            meta = card_meta.get((lk["meeting_date"], int(lk["race_no"])))
            meetings.add((lk["meeting_date"], lk["venue"]))
            locked_stake += stake
            pending_entries.append({
                "id": synth_id,
                "meeting_date": lk["meeting_date"],
                "venue": lk["venue"],
                "race_no": int(lk["race_no"]),
                "race_name_zh": meta[1] if meta and meta[1] else f"{lk['venue']} 第 {lk['race_no']} 場",
                "race_name_en": f"{lk['venue']} R{lk['race_no']}",
                "locked_at": lk["locked_at"],
                "execution_mode": "T-3m Auto Lock",
                "alpha_used": lk["alpha_used"] or 0.0,
                "strategy_type": "VALUE_ANCHOR",
                "tickets": tickets,
                "total_stake_hkd": stake,
                "avg_ev": 0.0,
                "status": "LOCKED",
                "result_top4": None,
                "payout_hkd": None,
                "pnl_hkd": None,
                "settled_at": None,
                "record_source": "AUTO_PRE_RACE_LOCK",
                "can_manual_settle": False,
                "archive_detail": {
                    "banker_no": lk["banker_no"],
                    "banker_name_zh": lk["banker_name_zh"] or "",
                    "banker_odds": lk["banker_odds"],
                    "legs": leg_nos,
                    "banker_won": False,
                    "banker_placed": False,
                    "qin_1b4l_hit": False,
                    "qin_1b4l_return": 0.0,
                    "qpl_1b4l_hits": 0,
                    "qpl_1b4l_return": 0.0,
                    "tri_1b4l_hit": False,
                    "tri_1b4l_return": 0.0,
                    "win_div": None,
                    "qin_div": None,
                    "tri_div": None,
                    "winner_draw": None,
                    "surface": "",
                    "distance": 0,
                    "rail_config": "",
                    "has_pre_race_lock": True,
                },
            })
            synth_id -= 1

        entries = manual_entries + pending_entries + archive_entries
        entries.sort(key=lambda e: (e["meeting_date"], e["race_no"], e["id"]), reverse=True)

        return {
            "summary": {
                "total_entries": len(entries),
                "locked_count": sum(1 for e in entries if e["status"] == "LOCKED"),
                "settled_count": sum(1 for e in entries if e["status"] == "SETTLED"),
                "locked_stake_hkd": round(locked_stake, 0),
                "settled_stake_hkd": round(settled_stake, 0),
                "settled_pnl_hkd": round(settled_pnl, 0),
                "settled_roi_pct": round((settled_pnl / settled_stake * 100.0) if settled_stake > 0 else 0.0, 2),
                "manual_entries_count": len(manual_entries),
                "live_archive_count": len(archive_entries) + len(pending_entries),
                "meetings_count": len(meetings),
                "archive_kpis": archive["kpis"],
            },
            "entries": entries,
        }

    def insert_t2m_lock(self, payload: Dict[str, Any]) -> Dict[str, Any]:
        now = datetime.now(timezone.utc).astimezone().isoformat(timespec="seconds")
        with self._connect() as conn:
            cur = conn.execute(
                """
                INSERT INTO t2m_audit_ledger (
                    meeting_date, race_no, race_name_zh, race_name_en,
                    locked_at, execution_mode, alpha_used, strategy_type,
                    tickets_json, total_stake_hkd, avg_ev, status
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'LOCKED')
                """,
                (
                    payload["meeting_date"],
                    payload["race_no"],
                    payload["race_name_zh"],
                    payload["race_name_en"],
                    now,
                    payload["execution_mode"],
                    payload["alpha_used"],
                    payload["strategy_type"],
                    json.dumps(payload["tickets"], ensure_ascii=False),
                    payload["total_stake_hkd"],
                    payload["avg_ev"],
                ),
            )
            lock_id = cur.lastrowid
        return {"id": lock_id, "locked_at": now, "status": "LOCKED"}

    def settle_t2m_lock(self, lock_id: int, top4: List[int]) -> Optional[Dict[str, Any]]:
        now = datetime.now(timezone.utc).astimezone().isoformat(timespec="seconds")
        with self._connect() as conn:
            row = conn.execute("SELECT * FROM t2m_audit_ledger WHERE id = ?", (lock_id,)).fetchone()
            if not row:
                return None

            tickets = json.loads(row["tickets_json"])
            total_stake = float(row["total_stake_hkd"])
            payout = 0.0
            first, second = top4[0], top4[1]

            for t in tickets:
                stake = float(t.get("stake_hkd") or t.get("preview_stake_hkd") or 0.0)
                if stake <= 0:
                    continue
                pool = t.get("pool")
                nos = t.get("horse_nos") or []
                odds = float(t.get("odds", 0.0))
                if pool == "WIN" and len(nos) == 1 and nos[0] == first:
                    payout += stake * odds
                elif pool == "QIN" and len(nos) == 2 and set(nos) == {first, second}:
                    payout += stake * odds
                elif pool == "FCT" and len(nos) == 2 and nos[0] == first and nos[1] == second:
                    payout += stake * odds

            payout = round(payout, 1)
            pnl = round(payout - total_stake, 1)

            conn.execute(
                """
                UPDATE t2m_audit_ledger
                SET status = 'SETTLED', result_top4_json = ?, payout_hkd = ?, pnl_hkd = ?, settled_at = ?
                WHERE id = ?
                """,
                (json.dumps(top4), payout, pnl, now, lock_id),
            )

        return {
            "id": lock_id,
            "status": "SETTLED",
            "result_top4": top4,
            "payout_hkd": payout,
            "pnl_hkd": pnl,
            "settled_at": now,
        }

    def upsert_overlays(self, rows: List[Dict[str, Any]]) -> int:
        now = datetime.now(timezone.utc).isoformat(timespec="seconds")
        applied = 0
        with self._connect() as conn:
            for r in rows:
                conn.execute(
                    """
                    INSERT INTO custom_overlays (race_no, horse_no, tote_odds, aus_odds, base_form_vs_par, updated_at)
                    VALUES (?, ?, ?, ?, ?, ?)
                    ON CONFLICT(race_no, horse_no) DO UPDATE SET
                        tote_odds = COALESCE(excluded.tote_odds, custom_overlays.tote_odds),
                        aus_odds = COALESCE(excluded.aus_odds, custom_overlays.aus_odds),
                        base_form_vs_par = COALESCE(excluded.base_form_vs_par, custom_overlays.base_form_vs_par),
                        updated_at = excluded.updated_at
                    """,
                    (
                        int(r["race_no"]),
                        int(r["horse_no"]),
                        r.get("tote_odds"),
                        r.get("aus_odds"),
                        r.get("base_form_vs_par"),
                        now,
                    ),
                )
                applied += 1
        return applied

    def get_overlays(self) -> Dict[Tuple[int, int], Dict[str, float]]:
        with self._connect() as conn:
            rows = conn.execute("SELECT * FROM custom_overlays").fetchall()
        out: Dict[Tuple[int, int], Dict[str, float]] = {}
        for r in rows:
            ov: Dict[str, float] = {}
            if r["tote_odds"] is not None:
                ov["tote_odds"] = float(r["tote_odds"])
            if r["aus_odds"] is not None:
                ov["aus_odds"] = float(r["aus_odds"])
            if r["base_form_vs_par"] is not None:
                ov["base_form_vs_par"] = float(r["base_form_vs_par"])
            if ov:
                out[(int(r["race_no"]), int(r["horse_no"]))] = ov
        return out

    def clear_overlays(self) -> None:
        with self._connect() as conn:
            conn.execute("DELETE FROM custom_overlays")

    def record_odds_snapshot(
        self,
        meeting_date: str,
        race_no: int,
        rows: List[Tuple[int, Optional[float], Optional[float], Optional[float]]],
        captured_at: str,
    ) -> None:
        if not rows:
            return
        with self._connect() as conn:
            conn.executemany(
                """
                INSERT INTO odds_snapshots (meeting_date, race_no, horse_no, captured_at, hk_odds, pla_odds, aus_odds)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                [
                    (meeting_date, int(race_no), int(hn), captured_at, hk, pla, aus)
                    for hn, hk, pla, aus in rows
                ],
            )
            # Keep latest 18 points per horse to bound DB size cleanly
            for hn, _, _, _ in rows:
                conn.execute(
                    """
                    DELETE FROM odds_snapshots
                    WHERE meeting_date = ? AND race_no = ? AND horse_no = ?
                      AND id NOT IN (
                        SELECT id FROM odds_snapshots
                        WHERE meeting_date = ? AND race_no = ? AND horse_no = ?
                        ORDER BY id DESC LIMIT 18
                      )
                    """,
                    (meeting_date, int(race_no), int(hn), meeting_date, int(race_no), int(hn)),
                )

    def get_race_snapshots(self, meeting_date: str, race_no: int) -> Dict[int, List[Dict[str, Any]]]:
        with self._connect() as conn:
            rows = conn.execute(
                """
                SELECT horse_no, captured_at, hk_odds, pla_odds, aus_odds
                FROM odds_snapshots
                WHERE meeting_date = ? AND race_no = ?
                ORDER BY id ASC
                """,
                (meeting_date, int(race_no)),
            ).fetchall()
        grouped: Dict[int, List[Dict[str, Any]]] = {}
        for r in rows:
            grouped.setdefault(int(r["horse_no"]), []).append({
                "time": r["captured_at"],
                "hk_odds": r["hk_odds"],
                "pla_odds": r["pla_odds"],
                "aus_odds": r["aus_odds"],
            })
        return grouped

    # --------------------------
    # Advanced HKJC Profiles
    # --------------------------
    def get_advanced_profiles(self) -> Dict[str, Dict[str, Any]]:
        with self._connect() as conn:
            rows = conn.execute(
                "SELECT * FROM horse_advanced_profiles ORDER BY updated_at DESC LIMIT 500"
            ).fetchall()
        return {r["brand_code"]: dict(r) for r in rows}

    def upsert_horse_profiles_batch(self, rows: List[Dict[str, Any]]) -> None:
        if not rows:
            return
        with self._connect() as conn:
            conn.executemany(
                """
                INSERT INTO horse_advanced_profiles (
                    brand_code, horse_name_zh, runs_parsed, true_running_style,
                    avg_early_pos_pct, avg_mid_pos_pct, avg_finish_gain,
                    recent_running_positions, recent_races_json, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(brand_code) DO UPDATE SET
                    horse_name_zh = COALESCE(excluded.horse_name_zh, horse_advanced_profiles.horse_name_zh),
                    runs_parsed = excluded.runs_parsed,
                    true_running_style = COALESCE(excluded.true_running_style, horse_advanced_profiles.true_running_style),
                    avg_early_pos_pct = excluded.avg_early_pos_pct,
                    avg_mid_pos_pct = excluded.avg_mid_pos_pct,
                    avg_finish_gain = excluded.avg_finish_gain,
                    recent_running_positions = excluded.recent_running_positions,
                    recent_races_json = excluded.recent_races_json,
                    updated_at = excluded.updated_at
                """,
                [
                    (
                        r["brand_code"], r.get("horse_name_zh"), int(r.get("runs_parsed") or 0),
                        r.get("true_running_style"), r.get("avg_early_pos_pct"),
                        r.get("avg_mid_pos_pct"), r.get("avg_finish_gain"),
                        r.get("recent_running_positions") or "", r.get("recent_races_json") or "[]",
                        r["updated_at"],
                    )
                    for r in rows
                ],
            )

    def get_sectional_cache_keys(self) -> set:
        with self._connect() as conn:
            rows = conn.execute("SELECT race_key FROM race_sectional_cache").fetchall()
        return {r["race_key"] for r in rows}

    def get_sectional_cache_entries(self, keys: List[str]) -> Dict[str, Dict[str, Any]]:
        out: Dict[str, Dict[str, Any]] = {}
        if not keys:
            return out
        with self._connect() as conn:
            for i in range(0, len(keys), 50):
                chunk = keys[i : i + 50]
                ph = ",".join("?" for _ in chunk)
                rows = conn.execute(
                    f"SELECT * FROM race_sectional_cache WHERE race_key IN ({ph})", chunk
                ).fetchall()
                for r in rows:
                    out[r["race_key"]] = dict(r)
        return out

    def upsert_sectional_cache_batch(self, rows: List[Dict[str, Any]]) -> None:
        if not rows:
            return
        with self._connect() as conn:
            conn.executemany(
                """
                INSERT OR REPLACE INTO race_sectional_cache (
                    race_key, race_date, race_no, distance,
                    median_first_sec, median_final_400m, median_last_200m,
                    entries_json, fetched_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                [
                    (
                        r["race_key"], r["race_date"], int(r["race_no"]), r.get("distance"),
                        r.get("median_first_sec"), r.get("median_final_400m"), r.get("median_last_200m"),
                        r.get("entries_json") or "{}", r["fetched_at"],
                    )
                    for r in rows
                ],
            )

    def update_horse_sectional_aggregates_batch(self, rows: List[Dict[str, Any]]) -> None:
        if not rows:
            return
        with self._connect() as conn:
            conn.executemany(
                """
                UPDATE horse_advanced_profiles
                SET avg_early_400m_vs_field = ?,
                    avg_final_400m_s = ?,
                    avg_final_400m_vs_field = ?,
                    avg_last_200m_s = ?,
                    avg_last_200m_fatigue = ?,
                    sectional_runs_count = ?
                WHERE brand_code = ?
                """,
                [
                    (
                        r.get("avg_early_400m_vs_field"), r.get("avg_final_400m_s"),
                        r.get("avg_final_400m_vs_field"), r.get("avg_last_200m_s"),
                        r.get("avg_last_200m_fatigue"), int(r.get("sectional_runs_count") or 0),
                        r["brand_code"],
                    )
                    for r in rows
                ],
            )

    def update_horse_barrier_trials_batch(self, rows: List[Dict[str, Any]]) -> None:
        if not rows:
            return
        with self._connect() as conn:
            conn.executemany(
                """
                UPDATE horse_advanced_profiles
                SET bt_date = ?, bt_pos = ?, bt_time = ?, bt_comment_zh = ?
                WHERE brand_code = ?
                """,
                [
                    (r.get("bt_date"), r.get("bt_pos"), r.get("bt_time"), r.get("bt_comment_zh"), r["brand_code"])
                    for r in rows
                ],
            )

    def get_sync_meta(self, key: str) -> Optional[str]:
        with self._connect() as conn:
            row = conn.execute("SELECT value FROM advanced_sync_meta WHERE key = ?", (key,)).fetchone()
        return row["value"] if row else None

    def set_sync_meta(self, key: str, value: str) -> None:
        now = datetime.now(timezone.utc).isoformat()
        with self._connect() as conn:
            conn.execute(
                """
                INSERT INTO advanced_sync_meta (key, value, updated_at)
                VALUES (?, ?, ?)
                ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
                """,
                (key, value, now),
            )

    # ------------------------------------------------------------
    # v4.0 Permanent Archive: Racecards, Pre-Race Locks,
    # Official Results, Performance Tracking & Empirical Bias
    # ------------------------------------------------------------
    def upsert_meeting_card_archive_batch(
        self,
        meeting_date: str,
        venue: str,
        races: List[Dict[str, Any]],
        locked_race_nos: Optional[set] = None,
        finished_race_nos: Optional[set] = None,
    ) -> None:
        locked = locked_race_nos or set()
        finished = finished_race_nos or set()
        writable = [
            r for r in races
            if r.get("runners")
            and int(r["race_no"]) not in locked
            and int(r["race_no"]) not in finished
            and not r.get("restored_from_archive")
        ]
        if not writable:
            return
        now = datetime.now(timezone.utc).isoformat()
        strip_keys = ("pre_race_lock", "official_result", "result_evaluation", "race_status", "minutes_to_post", "restored_from_archive")
        with self._connect() as conn:
            conn.executemany(
                """
                INSERT INTO meeting_card_archive (
                    meeting_date, venue, race_no, race_name_zh, post_time_hkt,
                    surface, rail_config, distance, raw_race_json, captured_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(meeting_date, venue, race_no) DO UPDATE SET
                    race_name_zh = excluded.race_name_zh,
                    post_time_hkt = excluded.post_time_hkt,
                    surface = excluded.surface,
                    rail_config = excluded.rail_config,
                    distance = excluded.distance,
                    raw_race_json = excluded.raw_race_json,
                    captured_at = excluded.captured_at
                """,
                [
                    (
                        meeting_date, venue, int(r["race_no"]), r.get("race_name_zh") or "",
                        r.get("post_time_hkt"), r.get("surface"), r.get("rail_config"),
                        r.get("distance"),
                        json.dumps({k: v for k, v in r.items() if k not in strip_keys}, ensure_ascii=False),
                        now,
                    )
                    for r in writable
                ],
            )

    def get_meeting_card_archive(self, meeting_date: str, venue: str) -> Dict[int, Dict[str, Any]]:
        with self._connect() as conn:
            rows = conn.execute(
                "SELECT race_no, raw_race_json FROM meeting_card_archive WHERE meeting_date = ? AND venue = ? ORDER BY race_no ASC",
                (meeting_date, venue),
            ).fetchall()
        out: Dict[int, Dict[str, Any]] = {}
        for r in rows:
            try:
                out[int(r["race_no"])] = json.loads(r["raw_race_json"])
            except Exception:
                pass
        return out

    def get_pre_race_locks_for_meeting(self, meeting_date: str, venue: str) -> Dict[int, Dict[str, Any]]:
        with self._connect() as conn:
            rows = conn.execute(
                "SELECT * FROM race_pre_race_locks WHERE meeting_date = ? AND venue = ? ORDER BY race_no ASC",
                (meeting_date, venue),
            ).fetchall()
        out: Dict[int, Dict[str, Any]] = {}
        for r in rows:
            out[int(r["race_no"])] = {
                "meeting_date": r["meeting_date"],
                "venue": r["venue"],
                "race_no": int(r["race_no"]),
                "post_time_hkt": r["post_time_hkt"] or "—",
                "locked_at": r["locked_at"],
                "minutes_before_post": r["minutes_before_post"],
                "lock_source": r["lock_source"],
                "banker_no": r["banker_no"],
                "banker_name_zh": r["banker_name_zh"] or "",
                "banker_odds": r["banker_odds"],
                "banker_p_final": r["banker_p_final"],
                "legs": json.loads(r["legs_json"] or "[]"),
                "final_odds": json.loads(r["final_odds_json"] or '{"win":{},"pla":{}}'),
                "runners_eval": json.loads(r["runners_eval_json"] or "[]"),
                "alpha_used": r["alpha_used"],
            }
        return out

    def upsert_pre_race_lock(self, lock: Dict[str, Any]) -> bool:
        with self._connect() as conn:
            cur = conn.execute(
                """
                INSERT OR IGNORE INTO race_pre_race_locks (
                    meeting_date, venue, race_no, post_time_hkt, locked_at,
                    minutes_before_post, lock_source, banker_no, banker_name_zh,
                    banker_odds, banker_p_final, legs_json, final_odds_json,
                    runners_eval_json, strategy_json, alpha_used
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    lock["meeting_date"], lock["venue"], int(lock["race_no"]),
                    lock.get("post_time_hkt"), lock["locked_at"], lock.get("minutes_before_post"),
                    lock["lock_source"], lock.get("banker_no"), lock.get("banker_name_zh") or "",
                    lock.get("banker_odds"), lock.get("banker_p_final"),
                    json.dumps(lock.get("legs") or [], ensure_ascii=False),
                    json.dumps(lock.get("final_odds") or {"win": {}, "pla": {}}),
                    json.dumps(lock.get("runners_eval") or []),
                    lock.get("strategy_json") or "{}",
                    lock.get("alpha_used"),
                ),
            )
            return cur.rowcount > 0

    def get_official_results_for_meeting(self, meeting_date: str, venue: str) -> Dict[int, Dict[str, Any]]:
        with self._connect() as conn:
            rows = conn.execute(
                "SELECT * FROM race_official_results WHERE meeting_date = ? AND venue = ? ORDER BY race_no ASC",
                (meeting_date, venue),
            ).fetchall()
        out: Dict[int, Dict[str, Any]] = {}
        for r in rows:
            out[int(r["race_no"])] = {
                "meeting_date": r["meeting_date"],
                "venue": r["venue"],
                "race_no": int(r["race_no"]),
                "race_name_zh": r["race_name_zh"] or "",
                "surface": r["surface"] or "Turf",
                "rail_config": r["rail_config"] or "A",
                "distance": int(r["distance"] or 1400),
                "going_zh": r["going_zh"] or "好地",
                "race_class_zh": r["race_class_zh"] or "",
                "field_size": int(r["field_size"] or 0),
                "top4": json.loads(r["top4_json"] or "[]"),
                "finishers": json.loads(r["finishers_json"] or "[]"),
                "dividends": json.loads(r["dividends_json"] or "{}"),
                "winner_draw": r["winner_draw"],
                "winner_early_pos": r["winner_early_pos"],
                "top3_avg_draw_pct": r["top3_avg_draw_pct"],
                "top3_avg_early_pct": r["top3_avg_early_pct"],
                "sectional_synced": bool(r["sectional_synced"]),
                "fetched_at": r["fetched_at"],
            }
        return out

    def upsert_official_result(self, res: Dict[str, Any]) -> None:
        with self._connect() as conn:
            conn.execute(
                """
                INSERT INTO race_official_results (
                    meeting_date, venue, race_no, race_name_zh, surface, rail_config,
                    distance, going_zh, race_class_zh, field_size, top4_json,
                    finishers_json, dividends_json, winner_draw, winner_early_pos,
                    top3_avg_draw_pct, top3_avg_early_pct, sectional_synced, fetched_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(meeting_date, venue, race_no) DO UPDATE SET
                    race_name_zh = excluded.race_name_zh,
                    surface = excluded.surface,
                    rail_config = excluded.rail_config,
                    distance = excluded.distance,
                    going_zh = excluded.going_zh,
                    race_class_zh = excluded.race_class_zh,
                    field_size = excluded.field_size,
                    top4_json = excluded.top4_json,
                    finishers_json = excluded.finishers_json,
                    dividends_json = excluded.dividends_json,
                    winner_draw = excluded.winner_draw,
                    winner_early_pos = excluded.winner_early_pos,
                    top3_avg_draw_pct = excluded.top3_avg_draw_pct,
                    top3_avg_early_pct = excluded.top3_avg_early_pct,
                    fetched_at = excluded.fetched_at
                """,
                (
                    res["meeting_date"], res["venue"], int(res["race_no"]),
                    res.get("race_name_zh") or "", res.get("surface") or "Turf",
                    res.get("rail_config") or "A", int(res.get("distance") or 1400),
                    res.get("going_zh") or "好地", res.get("race_class_zh") or "",
                    int(res.get("field_size") or 0),
                    json.dumps(res.get("top4") or []),
                    json.dumps(res.get("finishers") or [], ensure_ascii=False),
                    json.dumps(res.get("dividends") or {}),
                    res.get("winner_draw"), res.get("winner_early_pos"),
                    res.get("top3_avg_draw_pct"), res.get("top3_avg_early_pct"),
                    1 if res.get("sectional_synced") else 0,
                    res["fetched_at"],
                ),
            )

    def mark_result_sectional_synced(self, meeting_date: str, venue: str, race_no: int) -> None:
        with self._connect() as conn:
            conn.execute(
                "UPDATE race_official_results SET sectional_synced = 1 WHERE meeting_date = ? AND venue = ? AND race_no = ?",
                (meeting_date, venue, int(race_no)),
            )

    def upsert_historical_performance(self, meta: Dict[str, Any], ev: Dict[str, Any]) -> None:
        now = datetime.now(timezone.utc).isoformat()
        with self._connect() as conn:
            conn.execute(
                """
                INSERT INTO historical_race_performance (
                    meeting_date, venue, race_no, surface, rail_config, distance,
                    has_pre_race_lock, banker_no, legs_json, top4_json, winner_no,
                    winner_win_div, banker_won, banker_placed, qin_1b4l_hit,
                    qin_1b4l_return, qpl_1b4l_hits, qpl_1b4l_return, tri_1b4l_hit,
                    tri_1b4l_return, model_logloss, pub_logloss, final_logloss,
                    final_brier, pub_brier, evaluated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(meeting_date, venue, race_no) DO UPDATE SET
                    has_pre_race_lock = excluded.has_pre_race_lock,
                    banker_no = excluded.banker_no,
                    legs_json = excluded.legs_json,
                    top4_json = excluded.top4_json,
                    winner_no = excluded.winner_no,
                    winner_win_div = excluded.winner_win_div,
                    banker_won = excluded.banker_won,
                    banker_placed = excluded.banker_placed,
                    qin_1b4l_hit = excluded.qin_1b4l_hit,
                    qin_1b4l_return = excluded.qin_1b4l_return,
                    qpl_1b4l_hits = excluded.qpl_1b4l_hits,
                    qpl_1b4l_return = excluded.qpl_1b4l_return,
                    tri_1b4l_hit = excluded.tri_1b4l_hit,
                    tri_1b4l_return = excluded.tri_1b4l_return,
                    model_logloss = excluded.model_logloss,
                    pub_logloss = excluded.pub_logloss,
                    final_logloss = excluded.final_logloss,
                    final_brier = excluded.final_brier,
                    pub_brier = excluded.pub_brier,
                    evaluated_at = excluded.evaluated_at
                """,
                (
                    meta["meeting_date"], meta["venue"], int(meta["race_no"]),
                    meta.get("surface") or "Turf", meta.get("rail_config") or "A",
                    int(meta.get("distance") or 1400),
                    1 if ev.get("has_pre_race_lock") else 0,
                    ev.get("banker_no"), json.dumps(ev.get("legs") or []),
                    json.dumps(ev.get("top4") or []), ev.get("winner_no"),
                    ev.get("winner_win_div"),
                    1 if ev.get("banker_won") else 0,
                    1 if ev.get("banker_placed") else 0,
                    1 if ev.get("qin_1b4l_hit") else 0,
                    float(ev.get("qin_1b4l_return") or 0),
                    int(ev.get("qpl_1b4l_hits") or 0),
                    float(ev.get("qpl_1b4l_return") or 0),
                    1 if ev.get("tri_1b4l_hit") else 0,
                    float(ev.get("tri_1b4l_return") or 0),
                    ev.get("model_logloss"), ev.get("pub_logloss"),
                    ev.get("final_logloss"), ev.get("final_brier"),
                    ev.get("pub_brier"), now,
                ),
            )

    def get_performance_for_meeting(self, meeting_date: str, venue: str) -> Dict[int, Dict[str, Any]]:
        with self._connect() as conn:
            rows = conn.execute(
                "SELECT * FROM historical_race_performance WHERE meeting_date = ? AND venue = ? ORDER BY race_no ASC",
                (meeting_date, venue),
            ).fetchall()
        out: Dict[int, Dict[str, Any]] = {}
        for r in rows:
            out[int(r["race_no"])] = {
                "has_pre_race_lock": bool(r["has_pre_race_lock"]),
                "banker_no": r["banker_no"],
                "legs": json.loads(r["legs_json"] or "[]"),
                "top4": json.loads(r["top4_json"] or "[]"),
                "winner_no": r["winner_no"],
                "winner_win_div": r["winner_win_div"],
                "banker_won": bool(r["banker_won"]),
                "banker_placed": bool(r["banker_placed"]),
                "qin_1b4l_hit": bool(r["qin_1b4l_hit"]),
                "qin_1b4l_return": float(r["qin_1b4l_return"] or 0),
                "qpl_1b4l_hits": int(r["qpl_1b4l_hits"] or 0),
                "qpl_1b4l_return": float(r["qpl_1b4l_return"] or 0),
                "tri_1b4l_hit": bool(r["tri_1b4l_hit"]),
                "tri_1b4l_return": float(r["tri_1b4l_return"] or 0),
                "model_logloss": r["model_logloss"],
                "pub_logloss": r["pub_logloss"],
                "final_logloss": r["final_logloss"],
                "final_brier": r["final_brier"],
                "pub_brier": r["pub_brier"],
            }
        return out

    def get_empirical_track_bias_stats(self, meeting_date: str, venue: str) -> Dict[str, Any]:
        def _clamp(v: float, lo: float, hi: float) -> float:
            return max(lo, min(hi, v))

        with self._connect() as conn:
            rows = conn.execute(
                """
                SELECT meeting_date, venue, surface, distance, rail_config, top3_avg_draw_pct, top3_avg_early_pct
                FROM race_official_results
                WHERE venue = ? AND top3_avg_draw_pct IS NOT NULL
                ORDER BY meeting_date DESC, race_no DESC
                LIMIT 200
                """,
                (venue,),
            ).fetchall()

        def _is_straight(surf: str, dist: Any) -> bool:
            return venue.upper() == "ST" and (surf or "Turf") == "Turf" and int(dist or 0) == 1000

        def _build(bucket: str, lbl_zh: str, lbl_en: str) -> Dict[str, Any]:
            def _match(r: Any) -> bool:
                s = r["surface"] or "Turf"
                st = _is_straight(s, r["distance"])
                if bucket == "AWT":
                    return s == "AWT"
                if bucket == "Turf_Straight":
                    return s == "Turf" and st
                return s == "Turf" and not st

            t_rows = [r for r in rows if r["meeting_date"] == meeting_date and _match(r)]
            h_rows = [r for r in rows if r["meeting_date"] < meeting_date and _match(r)]

            def _calc_raw(arr: list) -> Tuple[float, float]:
                if not arr:
                    return 0.0, 0.0
                draw_m = sum(float(r["top3_avg_draw_pct"]) for r in arr) / len(arr)
                e_arr = [float(r["top3_avg_early_pct"]) for r in arr if r["top3_avg_early_pct"] is not None]
                early_m = sum(e_arr) / len(e_arr) if e_arr else 0.5
                return _clamp((0.5 - draw_m) * 2.2, -1.0, 1.0), _clamp((0.5 - early_m) * 2.0, -1.0, 1.0)

            tr_r, tr_p = _calc_raw(t_rows)
            hr_r, hr_p = _calc_raw(h_rows)
            nt, nh = len(t_rows), len(h_rows)
            t_rail = _clamp(tr_r * (nt / (nt + 6)), -0.45, 0.45)
            t_pace = _clamp(tr_p * (nt / (nt + 6)), -0.45, 0.45)
            h_rail = _clamp(hr_r * (nh / (nh + 20)), -0.25, 0.25)
            h_pace = _clamp(hr_p * (nh / (nh + 20)), -0.25, 0.25)
            rail = round(_clamp(t_rail + h_rail, -0.55, 0.55), 3)
            pace = round(_clamp(t_pace + h_pace, -0.55, 0.55), 3)
            return {
                "today_n": nt,
                "hist_n": nh,
                "raw_today_rail": round(tr_r, 3),
                "raw_today_pace": round(tr_p, 3),
                "raw_hist_rail": round(hr_r, 3),
                "raw_hist_pace": round(hr_p, 3),
                "theta_rail": rail,
                "theta_pace": pace,
                "note_zh": (
                    f"{lbl_zh} 尚無完場樣本，暫以中性基準運作"
                    if nt == 0 and nh == 0
                    else f"{lbl_zh} 實測偏差（今日 {nt} 場 · 歷史 {nh} 場）：內外欄 {rail:+.2f} · 步速 {pace:+.2f}"
                ),
                "note_en": (
                    f"{lbl_en}: no finished sample yet"
                    if nt == 0 and nh == 0
                    else f"{lbl_en} empirical (today {nt} · hist {nh}): rail {rail:+.2f} · pace {pace:+.2f}"
                ),
            }

        turf = _build("Turf", "草地(轉彎)", "Turf (Bend)")
        turf_st = _build("Turf_Straight", "草地(直路1000m)", "Turf (Straight 1000m)")
        awt = _build("AWT", "泥地 AWT", "AWT")
        return {
            "Turf": turf,
            "Turf_Straight": turf_st,
            "AWT": awt,
            "total_today_finished": turf["today_n"] + turf_st["today_n"] + awt["today_n"],
            "total_hist_archived": turf["hist_n"] + turf_st["hist_n"] + awt["hist_n"],
        }

    def get_results_archive_summary(self, limit_races: int = 120) -> Dict[str, Any]:
        with self._connect() as conn:
            perf_rows = conn.execute(
                "SELECT * FROM historical_race_performance ORDER BY meeting_date DESC, race_no DESC LIMIT ?",
                (limit_races,),
            ).fetchall()
            res_rows = conn.execute(
                """
                SELECT meeting_date, venue, race_no, race_name_zh, surface, rail_config,
                       distance, field_size, top4_json, dividends_json, winner_draw,
                       top3_avg_draw_pct, top3_avg_early_pct, sectional_synced, fetched_at
                FROM race_official_results
                ORDER BY meeting_date DESC, race_no DESC LIMIT ?
                """,
                (limit_races,),
            ).fetchall()
            lock_rows = conn.execute(
                """
                SELECT meeting_date, venue, race_no, banker_no, banker_name_zh, banker_odds,
                       legs_json, minutes_before_post, locked_at
                FROM race_pre_race_locks
                ORDER BY meeting_date DESC, race_no DESC LIMIT ?
                """,
                (limit_races,),
            ).fetchall()

        res_map = {(r["meeting_date"], r["venue"], int(r["race_no"])): r for r in res_rows}
        lock_map = {(l["meeting_date"], l["venue"], int(l["race_no"])): l for l in lock_rows}
        meetings = set()
        locked_n = b_wins = b_places = qin_hits = qpl_hits = tri_hits = 0
        qin_ret = qpl_ret = tri_ret = 0.0
        f_ll_sum = p_ll_sum = f_br_sum = p_br_sum = 0.0
        ll_n = br_n = 0
        races_out = []

        for p in perf_rows:
            key = (p["meeting_date"], p["venue"], int(p["race_no"]))
            meetings.add((p["meeting_date"], p["venue"]))
            rm = res_map.get(key)
            lm = lock_map.get(key)
            divs = json.loads(rm["dividends_json"] or "{}") if rm else {}
            if p["has_pre_race_lock"]:
                locked_n += 1
            if p["banker_won"]:
                b_wins += 1
            if p["banker_placed"]:
                b_places += 1
            if p["qin_1b4l_hit"]:
                qin_hits += 1
            qin_ret += float(p["qin_1b4l_return"] or 0)
            qpl_hits += int(p["qpl_1b4l_hits"] or 0)
            qpl_ret += float(p["qpl_1b4l_return"] or 0)
            if p["tri_1b4l_hit"]:
                tri_hits += 1
            tri_ret += float(p["tri_1b4l_return"] or 0)
            if p["final_logloss"] is not None and p["pub_logloss"] is not None:
                f_ll_sum += float(p["final_logloss"])
                p_ll_sum += float(p["pub_logloss"])
                ll_n += 1
            if p["final_brier"] is not None and p["pub_brier"] is not None:
                f_br_sum += float(p["final_brier"])
                p_br_sum += float(p["pub_brier"])
                br_n += 1

            races_out.append({
                "meeting_date": p["meeting_date"],
                "venue": p["venue"],
                "race_no": int(p["race_no"]),
                "race_name_zh": rm["race_name_zh"] if rm else f"第 {p['race_no']} 場",
                "surface": p["surface"] or (rm["surface"] if rm else "Turf"),
                "rail_config": p["rail_config"] or (rm["rail_config"] if rm else "A"),
                "distance": int(p["distance"] or (rm["distance"] if rm else 1400)),
                "sectional_synced": bool(rm["sectional_synced"]) if rm else False,
                "has_pre_race_lock": bool(p["has_pre_race_lock"]),
                "locked_at": lm["locked_at"] if lm else None,
                "minutes_before_post": lm["minutes_before_post"] if lm else None,
                "banker_no": p["banker_no"],
                "banker_name_zh": lm["banker_name_zh"] if lm else "",
                "banker_odds": lm["banker_odds"] if lm else None,
                "legs": json.loads(p["legs_json"] or "[]"),
                "top4": json.loads(p["top4_json"] or "[]"),
                "winner_no": p["winner_no"],
                "winner_draw": rm["winner_draw"] if rm else None,
                "banker_won": bool(p["banker_won"]),
                "banker_placed": bool(p["banker_placed"]),
                "qin_1b4l_hit": bool(p["qin_1b4l_hit"]),
                "qin_1b4l_return": float(p["qin_1b4l_return"] or 0),
                "qpl_1b4l_hits": int(p["qpl_1b4l_hits"] or 0),
                "qpl_1b4l_return": float(p["qpl_1b4l_return"] or 0),
                "tri_1b4l_hit": bool(p["tri_1b4l_hit"]),
                "tri_1b4l_return": float(p["tri_1b4l_return"] or 0),
                "win_div": (divs.get("WIN") or [{}])[0].get("dividend", p["winner_win_div"]),
                "qin_div": (divs.get("QIN") or [{}])[0].get("dividend"),
                "tri_div": (divs.get("TRI") or [{}])[0].get("dividend"),
                "qtt_div": (divs.get("QTT") or [{}])[0].get("dividend"),
                "final_logloss": p["final_logloss"],
                "pub_logloss": p["pub_logloss"],
            })

        n = len(perf_rows)
        qin_cost = n * 40
        qpl_cost = n * 40
        tri_cost = n * 60
        return {
            "total_archived_races": n,
            "total_meetings": len(meetings),
            "pre_race_locked_races": locked_n,
            "kpis": {
                "banker_win_pct": round((b_wins / n) * 100, 1) if n else 0.0,
                "banker_place_pct": round((b_places / n) * 100, 1) if n else 0.0,
                "qin_hits": qin_hits,
                "qin_stake_hkd": qin_cost,
                "qin_return_hkd": round(qin_ret, 1),
                "qin_roi_pct": round(((qin_ret - qin_cost) / qin_cost) * 100, 1) if qin_cost else 0.0,
                "qpl_hits": qpl_hits,
                "qpl_stake_hkd": qpl_cost,
                "qpl_return_hkd": round(qpl_ret, 1),
                "qpl_roi_pct": round(((qpl_ret - qpl_cost) / qpl_cost) * 100, 1) if qpl_cost else 0.0,
                "tri_hits": tri_hits,
                "tri_stake_hkd": tri_cost,
                "tri_return_hkd": round(tri_ret, 1),
                "tri_roi_pct": round(((tri_ret - tri_cost) / tri_cost) * 100, 1) if tri_cost else 0.0,
                "final_logloss": round(f_ll_sum / ll_n, 4) if ll_n else None,
                "pub_logloss": round(p_ll_sum / ll_n, 4) if ll_n else None,
                "final_brier": round(f_br_sum / br_n, 4) if br_n else None,
                "pub_brier": round(p_br_sum / br_n, 4) if br_n else None,
            },
            "races": races_out,
        }

    def auto_settle_ledger_by_race(
        self,
        meeting_date: str,
        race_no: int,
        top4: List[int],
        dividends: Dict[str, List[Dict[str, Any]]],
    ) -> int:
        if len(top4) < 2:
            return 0
        with self._connect() as conn:
            rows = conn.execute(
                "SELECT * FROM t2m_audit_ledger WHERE meeting_date = ? AND race_no = ? AND status = 'LOCKED'",
                (meeting_date, int(race_no)),
            ).fetchall()
            if not rows:
                return 0
            first, second = int(top4[0]), int(top4[1])
            win_div = next((d["dividend"] for d in dividends.get("WIN", []) if d.get("nums") == [first]), None)
            qin_pair = sorted([first, second])
            qin_div = next(
                (d["dividend"] for d in dividends.get("QIN", []) if sorted(d.get("nums", [])) == qin_pair),
                None,
            )
            fct_div = next(
                (d["dividend"] for d in dividends.get("FCT", []) if d.get("nums") == [first, second]),
                None,
            )
            settled_at = datetime.now(timezone.utc).isoformat()
            for r in rows:
                tickets = json.loads(r["tickets_json"] or "[]")
                total_stake = float(r["total_stake_hkd"])
                payout = 0.0
                for t in tickets:
                    stake = float(t.get("stake_hkd") or t.get("preview_stake_hkd") or 0)
                    if stake <= 0:
                        continue
                    nos = t.get("horse_nos") or []
                    fb = float(t.get("odds") or 0)
                    if t.get("pool") == "WIN" and nos == [first]:
                        payout += stake * (win_div / 10.0 if win_div else fb)
                    elif t.get("pool") == "QIN" and len(nos) == 2 and sorted(nos) == qin_pair:
                        payout += stake * (qin_div / 10.0 if qin_div else fb)
                    elif t.get("pool") == "FCT" and nos == [first, second]:
                        payout += stake * (fct_div / 10.0 if fct_div else fb)
                payout = round(payout, 1)
                pnl = round(payout - total_stake, 1)
                conn.execute(
                    """
                    UPDATE t2m_audit_ledger
                    SET status = 'SETTLED', result_top4_json = ?, payout_hkd = ?, pnl_hkd = ?, settled_at = ?
                    WHERE id = ?
                    """,
                    (json.dumps(top4), payout, pnl, settled_at, int(r["id"])),
                )
            return len(rows)

    def list_archived_meetings(self) -> List[Dict[str, Any]]:
        with self._connect() as conn:
            card_rows = conn.execute(
                """
                SELECT meeting_date, venue, COUNT(*) AS cnt
                FROM meeting_card_archive
                GROUP BY meeting_date, venue
                ORDER BY meeting_date DESC, venue ASC
                LIMIT 60
                """
            ).fetchall()
            res_rows = conn.execute(
                """
                SELECT meeting_date, venue, COUNT(*) AS cnt
                FROM race_official_results
                GROUP BY meeting_date, venue
                """
            ).fetchall()
            lock_rows = conn.execute(
                """
                SELECT meeting_date, venue, COUNT(*) AS cnt
                FROM race_pre_race_locks
                GROUP BY meeting_date, venue
                """
            ).fetchall()

        fin_map = {(r["meeting_date"], r["venue"]): int(r["cnt"]) for r in res_rows}
        lock_map = {(l["meeting_date"], l["venue"]): int(l["cnt"]) for l in lock_rows}
        merged: Dict[Tuple[str, str], Dict[str, Any]] = {}
        for c in card_rows:
            k = (c["meeting_date"], c["venue"])
            merged[k] = {
                "meeting_date": c["meeting_date"],
                "venue": c["venue"],
                "venue_zh": "跑馬地" if c["venue"] == "HV" else "沙田",
                "total_races": int(c["cnt"]),
                "finished_races": fin_map.get(k, 0),
                "locked_races": lock_map.get(k, 0),
            }
        for r in res_rows:
            k = (r["meeting_date"], r["venue"])
            if k not in merged:
                merged[k] = {
                    "meeting_date": r["meeting_date"],
                    "venue": r["venue"],
                    "venue_zh": "跑馬地" if r["venue"] == "HV" else "沙田",
                    "total_races": int(r["cnt"]),
                    "finished_races": int(r["cnt"]),
                    "locked_races": lock_map.get(k, 0),
                }
        return sorted(merged.values(), key=lambda x: (x["meeting_date"], x["venue"]), reverse=True)



