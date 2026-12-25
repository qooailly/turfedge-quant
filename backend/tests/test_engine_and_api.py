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

from backend.api import _build_race_export_payload, app, require_admin, state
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

    def test_v4_landing_race_no_results_parser_and_archive(self) -> None:
        from backend.hkjc_live import _discover_active_meeting, parse_landing_race_no
        from backend.hkjc_results import evaluate_race_performance, parse_local_results_html

        # 1. Landing page switched to Race 2 after Race 1 finished
        r2_landing = """
        <div class="f_fs13">第 2 場 - 壁球1600米讓賽<br />2026年12月20日, 星期日, 沙田, 13:00</div>
        <a href="?racedate=2026/12/20&Racecourse=ST&RaceNo=2">2</a>
        <a href="?racedate=2026/12/20&Racecourse=ST&RaceNo=11">11</a>
        """
        self.assertEqual(parse_landing_race_no(r2_landing), 2)
        _, iso_date, venue, race_nos = _discover_active_meeting(r2_landing)
        self.assertEqual(iso_date, "2026-12-20")
        self.assertEqual(venue, "ST")
        self.assertEqual(race_nos, list(range(1, 12)))

        # 2. LocalResults parser with rowspan dividends
        res_html = """
        <table>
          <tr><th>名次</th><th>馬號</th><th>馬名</th><th>騎師</th><th>練馬師</th><th>實際負磅</th><th>排位體重</th><th>檔位</th><th>頭馬距離</th><th>沿途走位</th><th>完成時間</th><th>獨贏賠率</th></tr>
          <tr><td>1</td><td>1</td><td>精算無雙 &nbsp;(L438)</td><td>蔡明紹</td><td>蔡約翰</td><td>135</td><td>1138</td><td>14</td><td>---</td><td>7 5 5 1</td><td>1:22.48</td><td>7.8</td></tr>
          <tr><td>2</td><td>6</td><td>逍遙 &nbsp;(L388)</td><td>潘頓</td><td>游達榮</td><td>128</td><td>1155</td><td>2</td><td>1/2</td><td>6 7 6 2</td><td>1:22.57</td><td>1.4</td></tr>
          <tr><td>3</td><td>11</td><td>量子猴王 &nbsp;(L393)</td><td>田泰安</td><td>告東尼</td><td>124</td><td>1048</td><td>9</td><td>3/4</td><td>9 10 8 3</td><td>1:22.61</td><td>18</td></tr>
          <tr><td>4</td><td>12</td><td>禪勝閃亮 &nbsp;(L051)</td><td>紀仁安</td><td>呂健威</td><td>123</td><td>1005</td><td>6</td><td>2-1/2</td><td>5 6 7 4</td><td>1:22.89</td><td>33</td></tr>
          <tr><td>WV</td><td>9</td><td>退出馬 (L999)</td><td>-</td><td>-</td><td>120</td><td>-</td><td>-</td><td>-</td><td>-</td><td>-</td><td>-</td></tr>
        </table>
        <table>
          <tr><th>派彩</th></tr>
          <tr><td>彩池</td><td>勝出組合</td><td>派彩 (HK$)</td></tr>
          <tr><td>獨贏</td><td>1</td><td>78.50</td></tr>
          <tr><td>位置</td><td>1</td><td>17.50</td></tr>
          <tr><td>6</td><td>11.00</td></tr>
          <tr><td>11</td><td>33.50</td></tr>
          <tr><td>連贏</td><td>1,6</td><td>43.00</td></tr>
          <tr><td>位置Q</td><td>1,6</td><td>21.00</td></tr>
          <tr><td>1,11</td><td>132.50</td></tr>
          <tr><td>6,11</td><td>57.00</td></tr>
          <tr><td>單T</td><td>1,6,11</td><td>225.00</td></tr>
          <tr><td>四重彩</td><td>1,6,11,12</td><td>11,689.00</td></tr>
        </table>
        """
        parsed = parse_local_results_html(res_html)
        self.assertTrue(parsed["isOfficial"])
        self.assertEqual(parsed["top4"], [1, 6, 11, 12])
        self.assertEqual(len(parsed["dividends"]["PLA"]), 3)
        self.assertEqual(len(parsed["dividends"]["QPL"]), 3)
        self.assertEqual(parsed["dividends"]["QTT"][0]["dividend"], 11689.0)

        # 3. Performance evaluation against locked 1B+4L
        ev = evaluate_race_performance(
            {
                "has_pre_race_lock": True,
                "banker_no": 1,
                "legs": [6, 11, 2, 4],
                "runners_eval": [
                    {"horse_no": 1, "p_model": 0.25, "p_public": 0.12, "p_final": 0.16},
                    {"horse_no": 6, "p_model": 0.30, "p_public": 0.55, "p_final": 0.45},
                    {"horse_no": 11, "p_model": 0.15, "p_public": 0.08, "p_final": 0.10},
                    {"horse_no": 12, "p_model": 0.30, "p_public": 0.25, "p_final": 0.29},
                ],
            },
            parsed,
        )
        self.assertTrue(ev["banker_won"])
        self.assertTrue(ev["qin_1b4l_hit"])
        self.assertEqual(ev["qin_1b4l_return"], 43.0)
        self.assertEqual(ev["qpl_1b4l_hits"], 2)
        self.assertEqual(ev["qpl_1b4l_return"], 153.5)
        self.assertTrue(ev["tri_1b4l_hit"])
        self.assertEqual(ev["tri_1b4l_return"], 225.0)
        self.assertLess(ev["final_logloss"], ev["pub_logloss"])

        # 4. Storage round-trip for archive, lock, official result, perf, empirical bias
        with tempfile.TemporaryDirectory() as td:
            st = Storage(db_path=Path(td) / "v4_test.db")
            st.upsert_official_result({
                "meeting_date": "2026-12-20",
                "venue": "ST",
                "race_no": 1,
                "race_name_zh": "帆船1400米讓賽",
                "surface": "Turf",
                "rail_config": "C+3",
                "distance": 1400,
                "going_zh": "好地",
                "race_class_zh": "第四班",
                "field_size": 14,
                "top4": [1, 6, 11, 12],
                "finishers": parsed["finishers"],
                "dividends": parsed["dividends"],
                "winner_draw": 14,
                "winner_early_pos": 7,
                "top3_avg_draw_pct": 0.615,
                "top3_avg_early_pct": 0.513,
                "sectional_synced": True,
                "fetched_at": "2026-12-20T04:50:00Z",
            })
            st.upsert_historical_performance(
                {"meeting_date": "2026-12-20", "venue": "ST", "race_no": 1, "surface": "Turf", "rail_config": "C+3", "distance": 1400},
                ev,
            )
            arch = st.get_results_archive_summary()
            self.assertEqual(arch["total_archived_races"], 1)
            self.assertEqual(arch["kpis"]["qin_hits"], 1)
            bias = st.get_empirical_track_bias_stats("2026-12-20", "ST")
            self.assertEqual(bias["total_today_finished"], 1)
            self.assertLess(bias["Turf"]["theta_rail"], 0.0)

    def test_dividend_parser_skips_double_rows_after_qtt(self) -> None:
        from backend.hkjc_results import parse_local_results_html

        html = """
        <table>
          <tr><td>名次</td><td>馬號</td><td>馬名</td><td>騎師</td><td>練馬師</td><td>實際負磅</td><td>宣稱負磅</td><td>檔位</td><td>頭馬距離</td><td>沿途走位</td><td>完成時間</td><td>獨贏賠率</td></tr>
          <tr><td>1</td><td>14</td><td>飛來霸</td><td>艾兆禮</td><td>賀賢</td><td>124</td><td>1100</td><td>4</td><td>---</td><td>1 1</td><td>0:56.80</td><td>7.2</td></tr>
          <tr><td>2</td><td>4</td><td>常嚐發財</td><td>何澤堯</td><td>巫偉傑</td><td>129</td><td>1100</td><td>14</td><td>1</td><td>2 2</td><td>0:56.95</td><td>8.9</td></tr>
          <tr><td>3</td><td>8</td><td>出類拔萃</td><td>紀仁安</td><td>葉楚航</td><td>127</td><td>1100</td><td>9</td><td>2</td><td>3 3</td><td>0:57.10</td><td>24.0</td></tr>
          <tr><td>4</td><td>5</td><td>星河龍駒</td><td>蔡明紹</td><td>蘇偉賢</td><td>126</td><td>1100</td><td>8</td><td>3</td><td>4 4</td><td>0:57.25</td><td>25.0</td></tr>
        </table>
        <table>
          <tr><th>派彩</th><th>勝出組合</th><th>派彩 (HK$)</th></tr>
          <tr><td>獨贏</td><td>14</td><td>72.50</td></tr>
          <tr><td>四重彩</td><td>14,4,8,5</td><td>64,000.00</td></tr>
          <tr><td>孖寶</td><td>10/14</td><td>1,234.50</td></tr>
          <tr><td>10/4</td><td>227.50</td></tr>
        </table>
        """
        parsed = parse_local_results_html(html)
        self.assertEqual(parsed["dividends"]["WIN"], [{"comb": "14", "nums": [14], "dividend": 72.5}])
        self.assertEqual(parsed["dividends"]["QTT"], [{"comb": "14,4,8,5", "nums": [14, 4, 8, 5], "dividend": 64000.0}])
        self.assertNotIn("DBL", parsed["dividends"])

    def test_dividend_parser_ignores_horse_name_containing_payout(self) -> None:
        from backend.hkjc_results import parse_local_results_html

        html = """
        <table>
          <tr><td>名次</td><td>馬號</td><td>馬名</td><td>騎師</td><td>練馬師</td><td>實際負磅</td><td>排位體重</td><td>檔位</td><td>頭馬距離</td><td>沿途走位</td><td>完成時間</td><td>獨贏賠率</td></tr>
          <tr><td>1</td><td>5</td><td>幸運派彩 &nbsp;(K313)</td><td>巴度</td><td>徐雨石</td><td>125</td><td>1178</td><td>1</td><td>---</td><td>5 5 5 1</td><td>1:39.38</td><td>2.8</td></tr>
          <tr><td>2</td><td>8</td><td>一起美麗 &nbsp;(J260)</td><td>蔡明紹</td><td>蔡約翰</td><td>120</td><td>1229</td><td>8</td><td>1-1/4</td><td>2 3 2 2</td><td>1:39.57</td><td>28</td></tr>
          <tr><td>3</td><td>9</td><td>觀眾之力 &nbsp;(K107)</td><td>奧璇璧</td><td>方嘉柏</td><td>120</td><td>1108</td><td>7</td><td>1-1/2</td><td>7 7 8 3</td><td>1:39.62</td><td>11</td></tr>
          <tr><td>4</td><td>12</td><td>盈好威楓 &nbsp;(K131)</td><td>紀仁安</td><td>姚本輝</td><td>118</td><td>1122</td><td>3</td><td>1-1/2</td><td>4 4 4 4</td><td>1:39.63</td><td>3.3</td></tr>
        </table>
        <table>
          <tr><th>派彩</th><th>彩池</th><th>勝出組合</th><th>派彩 (HK$)</th></tr>
          <tr><td>獨贏</td><td>5</td><td>28.00</td></tr>
          <tr><td>位置</td><td>5</td><td>13.50</td></tr>
          <tr><td>連贏</td><td>5,8</td><td>326.50</td></tr>
        </table>
        """
        parsed = parse_local_results_html(html)
        self.assertTrue(parsed["isOfficial"])
        self.assertEqual(parsed["top4"], [5, 8, 9, 12])
        self.assertEqual(parsed["dividends"]["WIN"], [{"comb": "5", "nums": [5], "dividend": 28.0}])

    def test_intraday_jockey_trainer_oe_causality_and_straight_vs_bend_bias(self) -> None:
        from backend.quant_engine import compute_intraday_form_summary

        # Synthetic R1 (ST 1000m straight) and R2 (ST 1400m bend)
        res_r1 = {
            "meeting_date": "2026-12-20",
            "venue": "ST",
            "race_no": 1,
            "surface": "Turf",
            "distance": 1000,
            "top3_avg_draw_pct": 0.90,  # strong outer-rail winner on straight 1000m
            "top3_avg_early_pct": 0.25,
            "finishers": [
                {"pos": 1, "jockey_zh": "冷門騎", "trainer_zh": "冷門練", "win_odds": 20.0},
                {"pos": 2, "jockey_zh": "甲", "trainer_zh": "甲練", "win_odds": 5.0},
                {"pos": 3, "jockey_zh": "乙", "trainer_zh": "乙練", "win_odds": 4.0},
                {"pos": 4, "jockey_zh": "丙", "trainer_zh": "丙練", "win_odds": 3.0},
                {"pos": 5, "jockey_zh": "大熱騎", "trainer_zh": "大熱練", "win_odds": 1.8},
            ],
        }
        form_all = compute_intraday_form_summary([res_r1])
        # Zero-sum property across all riders in R1
        sum_surplus = sum(s["surplus"] for s in form_all["jockeys"].values())
        self.assertAlmostEqual(sum_surplus, 0.0, places=2)
        self.assertGreater(form_all["jockeys"]["冷門騎"]["form_pts"], 0.3)
        self.assertLess(form_all["jockeys"]["大熱騎"]["form_pts"], -0.2)

        # Strict causality: R1 itself must NOT see R1's result
        form_before_r1 = compute_intraday_form_summary([res_r1], before_race_no=1)
        self.assertEqual(form_before_r1["finished_races"], 0)
        self.assertEqual(form_before_r1["jockeys"], {})

        # Straight 1000m must be separated from Bend Turf in storage bias stats
        with tempfile.TemporaryDirectory() as tmp:
            st = Storage(db_path=Path(tmp) / "bias.db")
            st.upsert_official_result({
                "meeting_date": "2026-12-20", "venue": "ST", "race_no": 1,
                "race_name_zh": "直路1000", "surface": "Turf", "rail_config": "C+3", "distance": 1000,
                "going_zh": "好地", "race_class_zh": "第四班", "field_size": 14,
                "top4": [14, 13, 12, 11], "finishers": res_r1["finishers"], "dividends": {},
                "winner_draw": 14, "winner_early_pos": 1, "top3_avg_draw_pct": 0.92, "top3_avg_early_pct": 0.25,
                "sectional_synced": False, "fetched_at": "2026-12-20T05:00:00Z",
            })
            st.upsert_official_result({
                "meeting_date": "2026-12-20", "venue": "ST", "race_no": 2,
                "race_name_zh": "轉彎1400", "surface": "Turf", "rail_config": "C+3", "distance": 1400,
                "going_zh": "好地", "race_class_zh": "第四班", "field_size": 14,
                "top4": [1, 2, 3, 4], "finishers": [], "dividends": {},
                "winner_draw": 1, "winner_early_pos": 2, "top3_avg_draw_pct": 0.10, "top3_avg_early_pct": 0.30,
                "sectional_synced": False, "fetched_at": "2026-12-20T05:30:00Z",
            })
            bias = st.get_empirical_track_bias_stats("2026-12-20", "ST")
            self.assertEqual(bias["Turf_Straight"]["today_n"], 1)
            self.assertEqual(bias["Turf"]["today_n"], 1)
            self.assertLess(bias["Turf_Straight"]["theta_rail"], 0.0)   # outer rail favored
            self.assertGreater(bias["Turf"]["theta_rail"], 0.0)         # inner rail favored

        # Exact Stage-1 additive identity holds when intraday form is applied
        ev = evaluate_meeting(self.raw, self.cfg, finished_results=[res_r1])
        self.assertEqual(ev["intraday_form"]["finished_races"], 1)
        for race in ev["races"]:
            for r in race["runners"]:
                total = round(100.0 + sum(r["stage1_components"].values()), 2)
                self.assertAlmostEqual(r["ih_index_v1"], total, places=2)

    def test_v5_six_d_blind_invariance_draw_cliff_smart_place_and_3t_antistack(self) -> None:
        import copy

        # 1. Exact sum identity & blind invariance under odds mutations
        base_raw = copy.deepcopy(self.raw)
        mutated_raw = copy.deepcopy(self.raw)
        for runner in mutated_raw["races"][0]["runners"]:
            runner["tote_odds"] = round(max(1.5, 40.0 - float(runner["tote_odds"])), 1)
            if runner.get("place_odds") is not None:
                runner["place_odds"] = 1.6 if runner["tote_odds"] >= 6.0 else 3.2

        ev_base = evaluate_meeting(base_raw, self.cfg)
        ev_mut = evaluate_meeting(mutated_raw, self.cfg)
        self.assertIn("v5.0", ev_base["engine_version"])
        self.assertIn("six_d_2x6", ev_base["meeting_deployment"]["six_up"])

        r0_base = ev_base["races"][0]["runners"]
        r0_mut = ev_mut["races"][0]["runners"]
        for rb, rm in zip(r0_base, r0_mut):
            sd_b = rb["six_d"]
            sd_m = rm["six_d"]
            self.assertAlmostEqual(sd_b["total_12"], round(sum(sd_b["dims"].values()), 2), places=2)
            self.assertEqual(sd_b["dims"], sd_m["dims"])
            self.assertEqual(sd_b["total_12"], sd_m["total_12"])
            self.assertEqual(sd_b["blind_rank"], sd_m["blind_rank"])

        # 2. Draw cliff: 2 consecutive Turf bend finished races where draws 1-3 miss top 3
        def _mk_finish(rno: int) -> dict:
            return {
                "meeting_date": base_raw["meeting_date"],
                "venue": "ST",
                "race_no": rno,
                "race_name_zh": f"草地轉彎{rno}",
                "surface": "Turf",
                "rail_config": "C+3",
                "distance": 1400,
                "going_zh": "好地",
                "race_class_zh": "第四班",
                "field_size": 12,
                "top4": [4, 5, 6, 7],
                "finishers": [
                    {"pos": 1, "horse_no": 4, "draw": 6, "jockey_zh": "田泰安", "trainer_zh": "呂健威", "win_odds": 5.0},
                    {"pos": 2, "horse_no": 5, "draw": 7, "jockey_zh": "布文", "trainer_zh": "蔡約翰", "win_odds": 6.0},
                    {"pos": 3, "horse_no": 6, "draw": 8, "jockey_zh": "艾兆禮", "trainer_zh": "蘇偉賢", "win_odds": 8.0},
                    {"pos": 4, "horse_no": 1, "draw": 1, "jockey_zh": "潘頓", "trainer_zh": "賀賢", "win_odds": 3.0},
                    {"pos": 5, "horse_no": 2, "draw": 2, "jockey_zh": "霍宏聲", "trainer_zh": "方嘉柏", "win_odds": 9.0},
                    {"pos": 6, "horse_no": 3, "draw": 3, "jockey_zh": "梁家俊", "trainer_zh": "羅富全", "win_odds": 12.0},
                ],
                "dividends": {},
                "winner_draw": 6,
                "winner_early_pos": 3,
                "top3_avg_draw_pct": 0.6,
                "top3_avg_early_pct": 0.4,
                "sectional_synced": False,
                "fetched_at": "2026-12-20T05:00:00Z",
            }

        cliff_raw = copy.deepcopy(self.raw)
        # Ensure race 3 is a Turf bend race (non-straight 1000m)
        target_race = next(r for r in cliff_raw["races"] if r["race_no"] >= 3 and r["surface"] == "Turf" and int(r["distance"]) != 1000)
        target_rno = target_race["race_no"]
        ev_cliff = evaluate_meeting(cliff_raw, self.cfg, finished_results=[_mk_finish(1), _mk_finish(2)])
        tr_eval = next(r for r in ev_cliff["races"] if r["race_no"] == target_rno)
        self.assertEqual(tr_eval["six_d_summary"]["draw_cliff"]["status"], "INNER_DEAD")
        self.assertEqual(tr_eval["six_d_summary"]["draw_cliff"]["penalty_pts"], -1.75)
        for u in tr_eval["runners"]:
            if 1 <= u["draw"] <= 3:
                self.assertTrue(u["six_d"]["anti_bias_excluded"])
                self.assertNotEqual(tr_eval["six_d_summary"]["official_banker_no"], u["horse_no"])

        # 3. Conditional body-weight drop: -22lb with last 2 runs 11/12 vs last run 2
        wt_raw = copy.deepcopy(self.raw)
        wt_race = wt_raw["races"][0]
        wt_race["runners"][0]["body_weight_delta"] = -22
        wt_race["runners"][0]["last_6_runs"] = "5/4/11/12"
        wt_race["runners"][1]["body_weight_delta"] = -22
        wt_race["runners"][1]["last_6_runs"] = "6/5/3/2"
        ev_wt = evaluate_meeting(wt_raw, self.cfg)
        self.assertEqual(ev_wt["races"][0]["runners"][0]["six_d"]["weight_signal"], "HEALTH_DROP")
        self.assertEqual(ev_wt["races"][0]["runners"][1]["six_d"]["weight_signal"], "TRIMMED_FIT")

        # 4. Smart place flag & injection into 3T leg
        sp_raw = copy.deepcopy(self.raw)
        tt_rno = sp_raw.get("pool_schedule", {}).get("triple_trio", [5])[0]
        tt_race = next((r for r in sp_raw["races"] if r["race_no"] == tt_rno), sp_raw["races"][0])
        sp_horse = tt_race["runners"][-1]
        sp_horse["tote_odds"] = 8.5
        sp_horse["place_odds"] = 1.8
        ev_sp = evaluate_meeting(sp_raw, self.cfg)
        tt_eval = next(r for r in ev_sp["races"] if r["race_no"] == tt_race["race_no"])
        sp_res = next(u for u in tt_eval["runners"] if u["horse_no"] == sp_horse["horse_no"])
        self.assertTrue(sp_res["six_d"]["smart_place_flag"])
        self.assertIn(sp_horse["horse_no"], tt_eval["six_d_summary"]["smart_place_nos"])
        tt_leg = next((l for l in ev_sp["meeting_deployment"]["triple_trio"]["legs"] if l["race_no"] == tt_race["race_no"]), None)
        if tt_leg:
            self.assertTrue(tt_leg["smart_place_included"])
            leg_nos = [tt_leg["banker"]["horse_no"]] + [x["horse_no"] for x in tt_leg["legs"]]
            self.assertIn(sp_horse["horse_no"], leg_nos)

        # 5. Purton/Chadwick toggle (default OFF allows formal banker; ON demotes to opinion banker)
        pc_raw = copy.deepcopy(self.raw)
        pc_race = pc_raw["races"][0]
        for u in pc_race["runners"]:
            u["jockey"] = "A Badel"
            u["jockey_zh"] = "巴度"
            u["last_6_runs"] = "8/9/10"
            u["base_form_vs_par"] = -2.0
            u["official_rating"] = 50
            u["tote_odds"] = 6.5
            u["draw"] = 8
        star = pc_race["runners"][0]
        star["jockey"] = "Z Purton"
        star["jockey_zh"] = "潘頓"
        star["last_6_runs"] = "1/1/1"
        star["base_form_vs_par"] = 8.0
        star["official_rating"] = 65
        star["connection_surface_delta"] = 2.0
        star["tote_odds"] = 4.5
        star["draw"] = 4
        # Make runner #2 decent enough to be promoted when PC excluded
        second = pc_race["runners"][1]
        second["last_6_runs"] = "2/2/2"
        second["base_form_vs_par"] = 4.0
        second["official_rating"] = 60
        second["tote_odds"] = 5.5
        second["draw"] = 5

        cfg_off = dict(self.cfg)
        cfg_off["exclude_purton_chadwick"] = False
        ev_pc_off = evaluate_meeting(pc_raw, cfg_off)
        self.assertEqual(ev_pc_off["races"][0]["six_d_summary"]["official_banker_no"], star["horse_no"])

        cfg_on = dict(self.cfg)
        cfg_on["exclude_purton_chadwick"] = True
        ev_pc_on = evaluate_meeting(pc_raw, cfg_on)
        self.assertEqual(ev_pc_on["races"][0]["six_d_summary"]["opinion_banker_no"], star["horse_no"])
        self.assertNotEqual(ev_pc_on["races"][0]["six_d_summary"]["official_banker_no"], star["horse_no"])

        # 6. 3T Anti-stacking: top-2 p_top3 in draws 1-2 with neutral theta_rail=0
        as_raw = copy.deepcopy(self.raw)
        tt_rno2 = as_raw.get("pool_schedule", {}).get("triple_trio", [5])[0]
        as_race = next((r for r in as_raw["races"] if r["race_no"] == tt_rno2), as_raw["races"][0])
        for idx, u in enumerate(as_race["runners"]):
            u["draw"] = idx + 1
            u["tote_odds"] = 25.0
            u["base_form_vs_par"] = -1.5
        as_race["runners"][0]["tote_odds"] = 2.8
        as_race["runners"][0]["base_form_vs_par"] = 6.0
        as_race["runners"][1]["tote_odds"] = 3.2
        as_race["runners"][1]["base_form_vs_par"] = 5.5
        as_race["runners"][4]["tote_odds"] = 6.5
        as_race["runners"][4]["base_form_vs_par"] = 2.0
        as_cfg = copy.deepcopy(self.cfg)
        as_cfg["intraday_bias"]["Turf"]["theta_rail"] = 0.0
        as_cfg["intraday_bias"]["AWT"]["theta_rail"] = 0.0
        ev_as = evaluate_meeting(as_raw, as_cfg)
        as_leg = next((l for l in ev_as["meeting_deployment"]["triple_trio"]["legs"] if l["race_no"] == as_race["race_no"]), None)
        if as_leg:
            self.assertIsNotNone(as_leg["anti_stack_note_zh"])
            top2_draws = [as_leg["banker"]["draw"], as_leg["legs"][0]["draw"]]
            self.assertFalse(all(d <= 2 for d in top2_draws))

    def test_v51_security_weather_unified_ledger_and_export(self) -> None:
        import copy
        from types import SimpleNamespace
        from unittest.mock import patch
        from fastapi import HTTPException
        from backend.hkjc_live import fetch_hko_weather

        # 1. Fail-closed ADMIN_TOKEN verification (unset -> 500, wrong/old default -> 401, match -> ok)
        fake_req = SimpleNamespace(client=SimpleNamespace(host="127.0.0.1"))
        with patch.dict(os.environ, {}, clear=False):
            os.environ.pop("ADMIN_TOKEN", None)
            with self.assertRaises(HTTPException) as ctx500:
                require_admin(fake_req, x_admin_token="turfedge-local-admin")  # type: ignore[arg-type]
            self.assertEqual(ctx500.exception.status_code, 500)

        with patch.dict(os.environ, {"ADMIN_TOKEN": "s3cr3t-random-long-token"}, clear=False):
            with self.assertRaises(HTTPException) as ctx401:
                require_admin(fake_req, x_admin_token="turfedge-local-admin")  # type: ignore[arg-type]
            self.assertEqual(ctx401.exception.status_code, 401)
            self.assertEqual(
                require_admin(fake_req, x_admin_token="s3cr3t-random-long-token"),  # type: ignore[arg-type]
                "s3cr3t-random-long-token",
            )

        # 2. HKO weather mapping: HV must NEVER return 沙田
        sample_rhr = json.dumps({
            "updateTime": "2026-12-25T10:00:00+08:00",
            "temperature": {"data": [{"place": "沙田", "value": 18}, {"place": "跑馬地", "value": 21}]},
            "rainfall": {"data": [{"place": "沙田", "max": 3}, {"place": "灣仔", "max": 0}]},
            "humidity": {"data": [{"value": 72}]},
        })
        sample_wind = "日期時間,自動氣象站,10分鐘平均風向,10分鐘平均風速(公里/小時),10分鐘最高陣風風速(公里/小時)\n202612251000,沙田,北,12,18\n202612251000,京士柏,東北,10,15\n"

        def _fake_get(url: str, timeout: int = 6) -> str:
            return sample_wind if "wind" in url else sample_rhr

        with patch("backend.hkjc_live._http_get_text", side_effect=_fake_get):
            hv = fetch_hko_weather("HV")
            self.assertTrue(hv["ok"])
            self.assertNotIn("沙田", hv["weather_zh"])
            self.assertIn("跑馬地", hv["weather_zh"])
            self.assertIn("灣仔", hv["weather_zh"])
            self.assertIn("京士柏", hv["weather_zh"])
            st = fetch_hko_weather("ST")
            self.assertTrue(st["ok"])
            self.assertIn("沙田", st["weather_zh"])

        # 3. Unified ledger & no fake 2026-12-16 seed + archived meeting listing
        with tempfile.TemporaryDirectory() as td:
            db = Storage(db_path=Path(td) / "unified.db")
            led0 = db.list_ledger()
            self.assertEqual(len(led0["entries"]), 0)
            self.assertFalse(any(e["meeting_date"] == "2026-12-16" for e in led0["entries"]))

            db.upsert_official_result({
                "meeting_date": "2026-12-23",
                "venue": "HV",
                "race_no": 1,
                "race_name_zh": "快活谷測試場",
                "surface": "Turf",
                "rail_config": "B",
                "distance": 1200,
                "going_zh": "好地",
                "race_class_zh": "第四班",
                "field_size": 12,
                "top4": [2, 5, 1, 9],
                "finishers": [],
                "dividends": {"WIN": [{"comb": "2", "nums": [2], "dividend": 55.0}], "QIN": [{"comb": "2,5", "nums": [2, 5], "dividend": 180.0}]},
                "winner_draw": 4,
                "winner_early_pos": 2,
                "top3_avg_draw_pct": 0.35,
                "top3_avg_early_pct": 0.30,
                "sectional_synced": False,
                "fetched_at": "2026-12-23T12:00:00Z",
            })
            db.upsert_historical_performance(
                {"meeting_date": "2026-12-23", "venue": "HV", "race_no": 1, "surface": "Turf", "rail_config": "B", "distance": 1200},
                {
                    "has_pre_race_lock": False,
                    "banker_no": 2,
                    "legs": [5, 1, 7, 8],
                    "top4": [2, 5, 1, 9],
                    "winner_no": 2,
                    "winner_win_div": 55.0,
                    "banker_won": True,
                    "banker_placed": True,
                    "qin_1b4l_hit": True,
                    "qin_1b4l_return": 180.0,
                    "qpl_1b4l_hits": 2,
                    "qpl_1b4l_return": 140.0,
                    "tri_1b4l_hit": True,
                    "tri_1b4l_return": 420.0,
                    "model_logloss": 1.4,
                    "pub_logloss": 1.5,
                    "final_logloss": 1.38,
                    "final_brier": 0.72,
                    "pub_brier": 0.75,
                },
            )
            led1 = db.list_ledger()
            self.assertEqual(led1["summary"]["live_archive_count"], 1)
            self.assertEqual(led1["summary"]["settled_pnl_hkd"], 140)
            self.assertEqual(led1["entries"][0]["meeting_date"], "2026-12-23")
            self.assertEqual(led1["entries"][0]["venue"], "HV")
            self.assertFalse(led1["entries"][0]["can_manual_settle"])
            hist_list = db.list_archived_meetings()
            self.assertEqual(len(hist_list), 1)
            self.assertEqual(hist_list[0]["venue"], "HV")
            self.assertEqual(hist_list[0]["finished_races"], 1)

        # 4. Single-race JSON export schema + ABNORMAL_PLACE_FLOW signal
        exp_raw = copy.deepcopy(self.raw)
        exp_raw["races"][0]["runners"][0]["tote_odds"] = 8.0
        exp_raw["races"][0]["runners"][0]["place_odds"] = 1.9
        exp_eval = evaluate_meeting(exp_raw, self.cfg)
        exp_out = _build_race_export_payload(exp_eval, exp_eval["races"][0])
        self.assertEqual(len(exp_out["runners"]), len(exp_eval["races"][0]["runners"]))
        first_u = exp_out["runners"][0]
        self.assertTrue(first_u["abnormal_place_flow"])
        self.assertIn("ABNORMAL_PLACE_FLOW", first_u["signals"])
        for req_key in ("draw", "running_style", "ih_index_v1", "p_model", "p_public", "tote_odds", "place_odds", "expected_value", "signals"):
            self.assertIn(req_key, first_u)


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
        from unittest.mock import patch

        test_secret = "unit-test-ephemeral-secret-999"
        with patch.dict(os.environ, {}, clear=False):
            os.environ.pop("ADMIN_TOKEN", None)
            unconf = self.client.post("/api/admin/sync/live")
            self.assertEqual(unconf.status_code, 500)

        with patch.dict(os.environ, {"ADMIN_TOKEN": test_secret}, clear=False):
            unauth = self.client.post("/api/admin/sync/live", headers={"X-Admin-Token": "turfedge-local-admin"})
            self.assertEqual(unauth.status_code, 401)

            auth_hdr = {"X-Admin-Token": test_secret}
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

            hist_res = self.client.get("/api/meetings/history")
            self.assertEqual(hist_res.status_code, 200)
            exp_res = self.client.get("/api/race/1/export")
            self.assertEqual(exp_res.status_code, 200)
            self.assertIn("runners", exp_res.json())


if __name__ == "__main__":
    unittest.main()
