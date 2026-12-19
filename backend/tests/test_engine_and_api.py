"""Unit and API integration tests for TurfEdge Quant."""

from __future__ import annotations

import os
import tempfile
import unittest
from pathlib import Path
import json
import urllib.error
import urllib.request

try:
    from fastapi.testclient import TestClient  # type: ignore
    HAS_HTTPX = True
except Exception:
    TestClient = None  # type: ignore
    HAS_HTTPX = False

from backend.api import ADMIN_TOKEN, app, state
from backend.quant_engine import compute_decaying_stern, evaluate_meeting
from backend.seed_data import build_seed_meeting
from backend.storage import Storage


class TestQuantEngineAndAPI(unittest.TestCase):
    def setUp(self) -> None:
        self.raw = build_seed_meeting()
        self.cfg = {
            "mode": "Mode B",
            "bankroll_hkd": 10000.0,
            "daily_cap_hkd": 2500.0,
            "kelly_fraction_mult": 0.25,
            "rebate_active": False,
            "min_ev": 1.06,
            "intraday_bias": {
                "Turf": {"theta_rail": 0.0, "theta_pace": 0.0},
                "AWT": {"theta_rail": 0.0, "theta_pace": 0.0},
            },
        }

    def test_stage1_exact_additive_identity_and_active_going(self) -> None:
        res = evaluate_meeting(self.raw, self.cfg)
        going_nonzero = 0
        total_runners = 0
        for race in res["races"]:
            for r in race["runners"]:
                total_runners += 1
                s1 = r["stage1_components"]
                expected = round(100.0 + sum(s1.values()), 2)
                self.assertAlmostEqual(r["ih_index_v1"], expected, places=2)
                if abs(r["orthogonal_residuals"]["resid_going"]) > 0:
                    going_nonzero += 1
        self.assertGreater(going_nonzero, total_runners * 0.8)

    def test_dynamic_alpha_varies_by_surface_and_debutants(self) -> None:
        res = evaluate_meeting(self.raw, self.cfg)
        by_no = {r["race_no"]: r for r in res["races"]}
        alpha_r2_restricted = by_no[2]["weights"]["alpha"]
        alpha_r5_awt = by_no[5]["weights"]["alpha"]
        alpha_r8_c2 = by_no[8]["weights"]["alpha"]
        self.assertLess(alpha_r2_restricted, alpha_r8_c2)
        self.assertGreater(alpha_r5_awt, alpha_r8_c2)

    def test_fade_favorite_pass_and_daily_cap(self) -> None:
        res = evaluate_meeting(self.raw, self.cfg)
        summary = res["meeting_summary"]
        self.assertGreaterEqual(summary["fade_favorite_races"], 3)
        self.assertGreaterEqual(summary["pass_races"], 1)
        self.assertLessEqual(summary["total_armed_stake_hkd"], 2500.0)

        for race in res["races"]:
            st = race["strategy"]
            if st["fade_favorite"] and st["decision_status"] == "GO":
                self.assertGreater(
                    st["comparison"]["turfedge_portfolio_avg_ev"],
                    st["comparison"]["traditional_banker_avg_qin_ev"],
                )
            if st["decision_status"] == "PASS":
                self.assertEqual(st["total_armed_stake_hkd"], 0.0)

        # Force tight daily cap to verify proportional scaling
        tight = dict(self.cfg, bankroll_hkd=100000.0, daily_cap_hkd=500.0)
        res_tight = evaluate_meeting(self.raw, tight)
        self.assertLessEqual(res_tight["meeting_summary"]["total_armed_stake_hkd"], 500.0)
        self.assertTrue(res_tight["meeting_summary"]["daily_cap_scaled"])

    def test_decaying_stern_probability_invariants(self) -> None:
        p = [0.28, 0.19, 0.14, 0.11, 0.09, 0.07, 0.05, 0.04, 0.03]
        stern = compute_decaying_stern(p)
        fct_sum = sum(sum(row) for row in stern["fct_prob"])
        n = len(p)
        qin_upper = sum(stern["qin_prob"][i][j] for i in range(n) for j in range(i + 1, n))
        self.assertAlmostEqual(fct_sum, 1.0, places=4)
        self.assertAlmostEqual(qin_upper, 1.0, places=4)
        self.assertAlmostEqual(sum(stern["p_top2"]), 2.0, places=3)
        self.assertAlmostEqual(sum(stern["p_top3"]), 3.0, places=3)

    def test_live_bias_changes_scores(self) -> None:
        neutral = evaluate_meeting(self.raw, self.cfg)
        biased_cfg = dict(
            self.cfg,
            intraday_bias={
                "Turf": {"theta_rail": 1.0, "theta_pace": 1.0},
                "AWT": {"theta_rail": 0.0, "theta_pace": 0.0},
            },
        )
        biased = evaluate_meeting(self.raw, biased_cfg)
        r1_n = neutral["races"][0]["runners"]
        r1_b = biased["races"][0]["runners"]
        changed = sum(1 for a, b in zip(r1_n, r1_b) if a["ih_index_v1"] != b["ih_index_v1"])
        self.assertGreater(changed, 0)

    def test_storage_backtest_and_ledger_persistence(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            st = Storage(db_path=Path(td) / "test.db")
            bt = st.get_backtest_summary()
            self.assertEqual(bt["total_races"], 240)
            self.assertLess(bt["kpis"]["final_logloss"], bt["kpis"]["pub_logloss"])

            lock = st.insert_t2m_lock({
                "meeting_date": "2026-12-20",
                "race_no": 1,
                "race_name_zh": "測試賽",
                "race_name_en": "TEST RACE",
                "execution_mode": "T-2m Lock",
                "alpha_used": 0.16,
                "strategy_type": "FADE_FAV_VALUE_ANCHOR",
                "tickets": [{"pool": "WIN", "selection": "#3", "horse_nos": [3], "odds": 6.0, "stake_hkd": 100.0}],
                "total_stake_hkd": 100.0,
                "avg_ev": 1.15,
            })
            settled = st.settle_t2m_lock(lock["id"], [3, 1, 2, 4])
            self.assertIsNotNone(settled)
            self.assertEqual(settled["pnl_hkd"], 500.0)

            st.record_odds_snapshot("2026-12-20", 1, [(1, 6.2, 2.5, None)], "20:00")
            st.record_odds_snapshot("2026-12-20", 1, [(1, 5.8, 2.3, None)], "20:01")
            snaps = st.get_race_snapshots("2026-12-20", 1)
            self.assertEqual(len(snaps[1]), 2)
            self.assertEqual(snaps[1][-1]["hk_odds"], 5.8)

    def test_hkjc_live_parsers_and_real_exotic_passthrough(self) -> None:
        from backend.hkjc_live import _score_last_6_runs, parse_race_header

        hdr = parse_race_header(
            '<div class="f_fs13">第 4 場 - 游泳1200米讓賽<br />2026年12月20日, 星期日, 沙田, 14:05<br />'
            '全天候跑道, 1200米, 好地<br />獎金: $875,000, 評分: 40-0, 第五班</div>'
        )
        self.assertEqual(hdr["race_name"], "游泳1200米讓賽")
        self.assertEqual(hdr["surface"], "AWT")
        self.assertEqual(hdr["distance"], 1200)
        self.assertEqual(hdr["rating_band"], "40-0")

        score, has_runs, pos = _score_last_6_runs("2/5/1")
        self.assertTrue(has_runs)
        self.assertGreater(score, 3.0)
        self.assertEqual(pos, [2, 5, 1])

        # Verify real_qin_odds & aus_odds=None pass through cleanly
        raw = build_seed_meeting()
        r0 = raw["races"][0]
        r0["real_qin_odds"] = {"1-2": 11.5}
        r0["real_fct_odds"] = {"1>2": 24.0}
        for u in r0["runners"]:
            u["aus_odds"] = None
        res = evaluate_meeting(raw, self.cfg)
        mx = res["races"][0]["exotic_matrix"]
        self.assertEqual(mx["odds_source"], "HKJC_LIVE")
        i1 = mx["horse_nos"].index(1)
        i2 = mx["horse_nos"].index(2)
        self.assertEqual(mx["live_qin_odds"][i1][i2], 11.5)
        self.assertEqual(mx["live_fct_odds"][i1][i2], 24.0)
        self.assertIn("HK Local Velocity Only", res["races"][0]["hkausdiff"]["status"])

    def test_hkjc_advanced_parsers_offline(self) -> None:
        from backend.hkjc_advanced import (
            parse_barrier_trials_html,
            parse_horse_history_html,
            parse_sectional_time_html,
        )

        # Synthetic horse history table with 沿途/走位/完成 and localresults link
        horse_html = """
        <table>
          <tr><th>場次</th><th>名次</th><th>日期</th><th>馬場</th><th>途程</th><th>沿途走位</th><th>完成時間</th></tr>
          <tr>
            <td><a href="localresults?racedate=2026/11/14&Racecourse=ST&RaceNo=1">180</a></td>
            <td>1</td><td>14/11/26</td><td>沙田草地</td><td>1200</td>
            <td>3</td><td>G</td><td>C5</td><td>1</td><td>J</td><td>62</td><td>120</td><td>10</td><td>1100</td>
            <td>8 7 1</td>
          </tr>
        </table>
        """
        hp = parse_horse_history_html("L438", horse_html)
        self.assertEqual(hp["runs_parsed"], 1)
        self.assertEqual(hp["true_running_style"], "LP")
        self.assertEqual(hp["recent_running_positions"], "8-7-1")
        self.assertEqual(hp["recent_races"], [{"date": "2026-11-14", "race_no": 1, "dist": 1200}])

        # Synthetic sectional time table with 過終點 header
        sec_html = """
        <div>1200米</div>
        <table>
          <tr><th>名次</th><th>馬號</th><th>馬名</th><th>第1段</th><th>過終點</th><th>時間</th></tr>
          <tr>
            <td>1</td><td>1</td><td>精算無雙 (L438)</td>
            <td>24.50</td>
            <td>22.40 10.90 11.50</td>
            <td>1:09.10</td>
          </tr>
          <tr>
            <td>2</td><td>2</td><td>星系之錶 (K177)</td>
            <td>24.10</td>
            <td>23.40 11.30 12.10</td>
            <td>1:09.60</td>
          </tr>
        </table>
        """
        sp = parse_sectional_time_html(sec_html)
        self.assertTrue(sp["hasData"])
        self.assertEqual(sp["distance"], 1200)
        self.assertAlmostEqual(sp["median_final_400m"], 22.9, places=2)
        self.assertAlmostEqual(sp["entries"]["L438"]["final_400m"], 22.4, places=2)
        self.assertAlmostEqual(sp["entries"]["L438"]["closing_400m_vs_field"], 0.5, places=2)
        self.assertAlmostEqual(sp["entries"]["L438"]["fatigue_200m"], 0.6, places=2)

        # Synthetic barrier trial table with 沿途走勢評述
        bt_html = """
        <div>18/12/2026</div>
        <table>
          <tr><th>馬名</th><th>c1</th><th>c2</th><th>c3</th><th>c4</th><th>c5</th><th>走位</th><th>時間</th><th>c8</th><th>沿途走勢評述</th></tr>
          <tr>
            <td>幸運駒 (K010)</td><td>-</td><td>-</td><td>-</td><td>-</td><td>-</td>
            <td>1 1 1</td><td>1:10.22</td><td>-</td><td>中段起放出，推騎下帶到</td>
          </tr>
        </table>
        """
        bt = parse_barrier_trials_html(bt_html)
        self.assertIn("K010", bt)
        self.assertEqual(bt["K010"]["bt_date"], "2026-12-18")
        self.assertEqual(bt["K010"]["bt_pos"], "1-1-1")
        self.assertEqual(bt["K010"]["bt_comment_zh"], "中段起放出，推騎下帶到")



@unittest.skipUnless(HAS_HTTPX, "httpx not installed; HTTP API tests run via live server verification")
class TestFastApiEndpoints(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.tmp_dir = tempfile.TemporaryDirectory()
        cls.orig_storage = state.storage
        state.storage = Storage(db_path=Path(cls.tmp_dir.name) / "api_test.db")
        state.cache.clear()
        cls.client = TestClient(app)

    @classmethod
    def tearDownClass(cls) -> None:
        state.storage = cls.orig_storage
        state.cache.clear()
        cls.tmp_dir.cleanup()

    def test_meeting_etag_and_304_and_gzip(self) -> None:
        r1 = self.client.get("/api/meeting?mode=Mode+B", headers={"Accept-Encoding": "gzip"})
        self.assertEqual(r1.status_code, 200)
        etag = r1.headers.get("etag")
        self.assertIsNotNone(etag)
        self.assertEqual(r1.headers.get("content-encoding"), "gzip")

        r2 = self.client.get("/api/meeting?mode=Mode+B", headers={"If-None-Match": etag})
        self.assertEqual(r2.status_code, 304)

    def test_admin_auth_isolation_and_lock_settle_flow(self) -> None:
        unauth = self.client.post("/api/admin/sync/live")
        self.assertEqual(unauth.status_code, 401)

        auth_hdr = {"X-Admin-Token": ADMIN_TOKEN}
        sync_res = self.client.post("/api/admin/sync/live", headers=auth_hdr)
        self.assertEqual(sync_res.status_code, 200)
        self.assertTrue(sync_res.json()["ok"])

        lock_res = self.client.post("/api/admin/lock-t2m/5", json={"mode": "T-2m Lock"}, headers=auth_hdr)
        self.assertEqual(lock_res.status_code, 200)
        lock_id = lock_res.json()["lock"]["id"]

        settle_res = self.client.post(f"/api/admin/settle/{lock_id}", json={"top4": [1, 2, 3, 4]}, headers=auth_hdr)
        self.assertEqual(settle_res.status_code, 200)
        self.assertEqual(settle_res.json()["settlement"]["status"], "SETTLED")

        ledger_res = self.client.get("/api/audit-ledger")
        self.assertEqual(ledger_res.status_code, 200)
        ids = [e["id"] for e in ledger_res.json()["entries"]]
        self.assertIn(lock_id, ids)


if __name__ == "__main__":
    unittest.main()
