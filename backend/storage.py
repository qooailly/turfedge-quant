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

            ledger_count = conn.execute("SELECT COUNT(*) FROM t2m_audit_ledger").fetchone()[0]
            if ledger_count == 0:
                samples = [
                    (
                        "2026-12-16", 3, "跑馬地第三班 1200米（快活谷）", "HAPPY VALLEY C3 1200M",
                        "2026-12-16T20:08:00+08:00", "T-2m Lock", 0.201, "FADE_FAV_VALUE_ANCHOR",
                        json.dumps([
                            {"pool": "WIN", "selection": "#5", "horse_nos": [5], "label": "#5 港灣飛鷹", "label_en": "#5 HARBOUR HAWK", "odds": 6.8, "prob": 0.172, "ev": 1.17, "stake_hkd": 120.0},
                            {"pool": "QIN", "selection": "2-5", "horse_nos": [2, 5], "label": "#2+#5 駿速/港灣飛鷹", "label_en": "#2+#5 SWIFT/HAWK", "odds": 14.5, "prob": 0.081, "ev": 1.17, "stake_hkd": 90.0},
                        ], ensure_ascii=False),
                        210.0, 1.17, "SETTLED", json.dumps([5, 2, 9, 4]), 1305.0, 1095.0, "2026-12-16T20:14:30+08:00",
                    ),
                    (
                        "2026-12-16", 5, "跑馬地第四班 1650米（快活谷）", "HAPPY VALLEY C4 1650M",
                        "2026-12-16T21:08:00+08:00", "T-2m Lock", 0.178, "PASS_NO_EDGE",
                        json.dumps([], ensure_ascii=False),
                        0.0, 0.0, "SETTLED", json.dumps([1, 6, 3, 8]), 0.0, 0.0, "2026-12-16T21:14:15+08:00",
                    ),
                    (
                        "2026-12-16", 7, "跑馬地第二班 1650米（快活谷）", "HAPPY VALLEY C2 1650M",
                        "2026-12-16T22:13:00+08:00", "T-2m Lock", 0.219, "VALUE_ANCHOR",
                        json.dumps([
                            {"pool": "WIN", "selection": "#7", "horse_nos": [7], "label": "#7 星輝稜鏡", "label_en": "#7 STARLIGHT PRISM", "odds": 5.4, "prob": 0.205, "ev": 1.11, "stake_hkd": 140.0},
                            {"pool": "FCT", "selection": "7>3", "horse_nos": [7, 3], "label": "#7→#3 星輝/雷鳴", "label_en": "#7→#3 PRISM/THUNDER", "odds": 22.0, "prob": 0.056, "ev": 1.23, "stake_hkd": 70.0},
                        ], ensure_ascii=False),
                        210.0, 1.17, "SETTLED", json.dumps([3, 7, 1, 10]), 0.0, -210.0, "2026-12-16T22:19:40+08:00",
                    ),
                ]
                conn.executemany(
                    """
                    INSERT INTO t2m_audit_ledger (
                        meeting_date, race_no, race_name_zh, race_name_en,
                        locked_at, execution_mode, alpha_used, strategy_type,
                        tickets_json, total_stake_hkd, avg_ev, status,
                        result_top4_json, payout_hkd, pnl_hkd, settled_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    samples,
                )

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
        with self._connect() as conn:
            rows = conn.execute("SELECT * FROM t2m_audit_ledger ORDER BY id DESC").fetchall()

        entries = []
        settled_stake = 0.0
        settled_pnl = 0.0
        locked_stake = 0.0

        for r in rows:
            tickets = json.loads(r["tickets_json"])
            top4 = json.loads(r["result_top4_json"]) if r["result_top4_json"] else None
            if r["status"] == "SETTLED":
                settled_stake += float(r["total_stake_hkd"])
                settled_pnl += float(r["pnl_hkd"] or 0.0)
            else:
                locked_stake += float(r["total_stake_hkd"])
            entries.append({
                "id": r["id"],
                "meeting_date": r["meeting_date"],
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
            })

        return {
            "summary": {
                "total_entries": len(entries),
                "locked_count": sum(1 for e in entries if e["status"] == "LOCKED"),
                "settled_count": sum(1 for e in entries if e["status"] == "SETTLED"),
                "locked_stake_hkd": round(locked_stake, 0),
                "settled_stake_hkd": round(settled_stake, 0),
                "settled_pnl_hkd": round(settled_pnl, 0),
                "settled_roi_pct": round((settled_pnl / settled_stake * 100.0) if settled_stake > 0 else 0.0, 2),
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


