"""TurfEdge Quant deterministic two-stage quantitative racing engine.

Implements:
1. Dynamic alpha / gamma weighting by surface, class, prior speed coverage,
   timing window, and overseas exchange feed availability.
2. Stage 1 additive fundamental rating (ih_index_v1 = 100.0 + sum of 7 components)
   with active going/penetrometer/weather residuals and live intraday rail/pace bias.
3. Stage 2 log-linear fusion of fundamental probability, de-vigged HKJC tote pool,
   cross-market Betfair/AU overlay (hkausdiff), and odds velocity / drifter haircut.
4. Decaying Stern model (l2=0.81, l3=0.68, l4=0.58) for Place, Quinella, and Forecast.
5. Overbet-favorite fade detection & Value Anchor selection decoupled from public fav.
6. Multi-bet Fractional Kelly portfolio optimizer with daily cap enforcement.
"""

from __future__ import annotations

import math
from typing import Any, Dict, List, Optional, Tuple

STERN_L2 = 0.81
STERN_L3 = 0.68
STERN_L4 = 0.58

STYLE_GROUPS = {
    "SPD": "Lead",
    "OP": "Stalk",
    "EP": "Stalk",
    "PCK": "Mid",
    "LP": "Closer",
    "C": "Closer",
}


def _safe_log(value: float, floor: float = 1e-5) -> float:
    return math.log(max(value, floor))


def _softmax(scores: List[float], temperature: float = 1.0) -> List[float]:
    if not scores:
        return []
    inv_t = 1.0 / max(temperature, 1e-4)
    scaled = [s * inv_t for s in scores]
    peak = max(scaled)
    exps = [math.exp(max(min(x - peak, 40.0), -40.0)) for x in scaled]
    total = sum(exps) or 1.0
    return [e / total for e in exps]


def _clamp(value: float, low: float, high: float) -> float:
    return max(low, min(high, value))


def _round_hk_stake(amount: float, unit: int = 10) -> float:
    if amount < unit * 0.5:
        return 0.0
    return float(max(unit, round(amount / unit) * unit))


def compute_dynamic_weights(
    race: Dict[str, Any],
    mode: str,
    overseas_coverage: float,
) -> Dict[str, Any]:
    """Compute race-specific alpha (model) / gamma (market) / delta (steam) weights."""
    surface = race.get("surface", "Turf")
    race_class = race.get("class", "Class 4")
    runners = race.get("runners", [])

    if surface == "AWT":
        base_alpha = 0.24
        base_reason_zh = "泥地全天候賽事（市場定價效率較低）"
        base_reason_en = "All-Weather Track (higher fundamental edge)"
    elif "Class 1" in race_class or "Class 2" in race_class:
        base_alpha = 0.22
        base_reason_zh = "高班次成熟馬（分段往績完整度高）"
        base_reason_en = "High-class mature field (rich sectional history)"
    elif "Class 3" in race_class:
        base_alpha = 0.20
        base_reason_zh = "第三班賽事（基準模型權重）"
        base_reason_en = "Class 3 handicap (baseline fundamental weight)"
    elif "Class 4" in race_class:
        base_alpha = 0.18
        base_reason_zh = "第四班賽事"
        base_reason_en = "Class 4 handicap"
    else:
        base_alpha = 0.16
        base_reason_zh = "第五班低班賽（波幅較高）"
        base_reason_en = "Class 5 handicap (higher variance)"

    n_total = max(len(runners), 1)
    n_with_sf = sum(1 for r in runners if r.get("has_prior_speed_figure"))
    coverage = n_with_sf / n_total
    coverage_mult = 0.55 + 0.45 * coverage

    timing_adj = 0.04 if mode == "Mode A" else 0.0
    if "Restricted" in race_class and coverage < 0.85:
        coverage_note_zh = f"條件限制／新馬佔比高，覆蓋率 {coverage*100:.0f}%（係數 ×{coverage_mult:.2f}）"
        coverage_note_en = f"Debutants present, speed coverage {coverage*100:.0f}% (×{coverage_mult:.2f})"
    else:
        coverage_note_zh = f"往績速度分覆蓋率 {coverage*100:.0f}%（係數 ×{coverage_mult:.2f}）"
        coverage_note_en = f"Speed-figure coverage {coverage*100:.0f}% (×{coverage_mult:.2f})"

    raw_alpha = base_alpha * coverage_mult + timing_adj
    alpha = round(_clamp(raw_alpha, 0.10, 0.34), 3)
    gamma = round(1.0 - alpha, 3)

    if mode == "Mode A":
        delta_weight = 0.0
        timing_zh = "早盤 Mode A（彩池未定型，+4.0% 模型先驗；暫停落飛權重）"
        timing_en = "Early Mode A (+4.0% prior weight; steam weight paused)"
    else:
        delta_weight = 0.14 if overseas_coverage >= 0.70 else 0.06
        timing_zh = (
            "臨場 Mode B / T-2m 鎖定（啟用海外匯差與落飛加速度）"
            if overseas_coverage >= 0.70
            else "臨場模式（僅啟用香港本地落飛速度）"
        )
        timing_en = (
            "Live Mode B / T-2m Lock (cross-market + velocity active)"
            if overseas_coverage >= 0.70
            else "Live mode (HK odds velocity only)"
        )

    return {
        "alpha": alpha,
        "gamma": gamma,
        "delta_weight": round(delta_weight, 3),
        "prior_speed_coverage": round(coverage, 3),
        "overseas_coverage": round(overseas_coverage, 3),
        "rationale_zh": f"{base_reason_zh} · {coverage_note_zh} · {timing_zh}",
        "rationale_en": f"{base_reason_en} · {coverage_note_en} · {timing_en}",
    }


def _compute_draw_bias_factor(draw: int, field_size: int, style: str, rail_config: str) -> float:
    """Static track geometry draw/style prior before intraday adjustment."""
    norm_draw = (draw - 1) / max(field_size - 1, 1)  # 0 = rail, 1 = widest
    is_inner_rail = rail_config in ("C+3", "C")
    style_grp = STYLE_GROUPS.get(style, "Mid")

    base = 0.0
    if is_inner_rail:
        base += (0.5 - norm_draw) * 3.6
        if style_grp in ("Lead", "Stalk"):
            base += 0.9 if norm_draw < 0.45 else -0.6
        elif style_grp == "Closer":
            base += -0.8 if norm_draw > 0.65 else 0.2
    else:
        # AWT or wide rail
        base += (0.48 - norm_draw) * 2.2
        if style_grp in ("Lead", "Stalk"):
            base += 0.75
        elif style_grp == "Closer":
            base -= 0.45
    return round(base, 2)


def _compute_going_residual(
    runner: Dict[str, Any],
    race: Dict[str, Any],
) -> float:
    """Active going/penetrometer/weather residual (never left all-zero)."""
    going_affinity = float(runner.get("going_affinity", 0.0))
    penetrometer = float(race.get("penetrometer", 2.74))
    wind_kph = float(race.get("wind_kph", 12.0))
    style_grp = STYLE_GROUPS.get(runner.get("running_style", "PCK"), "Mid")

    # Deviation from standard Sha Tin firm-good penetrometer (~2.70)
    pen_shift = (penetrometer - 2.70) * 6.5
    wind_adj = 0.0
    if wind_kph >= 10.0 and race.get("surface") == "Turf":
        # Headwind on Sha Tin home straight slightly penalizes pure front-runners
        wind_adj = -0.35 if style_grp == "Lead" else (0.25 if style_grp in ("Stalk", "Mid") else 0.15)
    return round(going_affinity + pen_shift * float(runner.get("soft_ground_beta", 0.0)) + wind_adj, 2)


def score_stage1(
    runners: List[Dict[str, Any]],
    race: Dict[str, Any],
    intraday_bias: Dict[str, float],
) -> List[Dict[str, Any]]:
    """Compute Stage 1 additive components, ih_index_v1, and calibrated p_model."""
    field_size = len(runners)
    theta_rail = float(intraday_bias.get("theta_rail", 0.0))
    theta_pace = float(intraday_bias.get("theta_pace", 0.0))
    rail_config = race.get("rail_config", "C+3")

    scored: List[Dict[str, Any]] = []
    ih_values: List[float] = []

    for r in runners:
        draw = int(r["draw"])
        norm_draw = (draw - 1) / max(field_size - 1, 1)
        style = r.get("running_style", "PCK")
        style_grp = STYLE_GROUPS.get(style, "Mid")

        # 1. Base form vs class par
        base_form = round(float(r.get("base_form_vs_par", 0.0)), 2)

        # 2. Lifecycle, recency, weight delta, vet penalty
        vet = r.get("vet_summary") or {}
        vet_penalty = -2.2 if vet.get("epistaxis_prior") else (-1.4 if vet.get("ihr_within_180d") else 0.0)
        lifecycle = round(float(r.get("lifecycle_base", 0.0)) + vet_penalty, 2)

        # 3. Discrete HK triggers
        trigger_flags = list(r.get("v1_trigger_flags") or [])
        discrete_total = round(float(r.get("discrete_triggers_pts", 0.0)), 2)

        # 4. Orthogonal residuals (dist, surface, active going)
        resid_dist = round(float(r.get("resid_dist", 0.0)), 2)
        resid_surface = round(float(r.get("resid_surface", 0.0)), 2)
        resid_going = _compute_going_residual(r, race)
        orth_net = round(resid_dist + resid_surface + resid_going, 2)

        # 5. Spatial rail map + live intraday rail & pace bias
        static_spatial = _compute_draw_bias_factor(draw, field_size, style, rail_config)
        # Positive theta_rail favors inner rail (draw 1); negative favors outer
        live_rail_adj = theta_rail * (0.5 - norm_draw) * 2.0 * 3.5
        # Positive theta_pace favors Lead/Stalk; negative favors Closer
        pace_sign = 1.0 if style_grp == "Lead" else (0.6 if style_grp == "Stalk" else (-0.2 if style_grp == "Mid" else -1.0))
        live_pace_adj = theta_pace * pace_sign * 2.8
        spatial_rail_map_adj = round(static_spatial + live_rail_adj + live_pace_adj, 2)

        # 6. Drafting & incident forgiveness / projection
        drafting_incident_adj = round(float(r.get("drafting_incident_adj", 0.0)), 2)

        # 7. Connection (jockey x trainer) surface delta
        connection_surface_delta = round(float(r.get("connection_surface_delta", 0.0)), 2)

        stage1_components = {
            "base_form_vs_par": base_form,
            "lifecycle_conditioning": lifecycle,
            "discrete_v1_triggers": discrete_total,
            "orthogonal_residuals_net": orth_net,
            "spatial_rail_map_adj": spatial_rail_map_adj,
            "drafting_incident_adj": drafting_incident_adj,
            "connection_surface_delta": connection_surface_delta,
        }

        ih_index_v1 = round(100.0 + sum(stage1_components.values()), 2)
        ih_values.append(ih_index_v1)

        out = dict(r)
        out["stage1_components"] = stage1_components
        out["orthogonal_residuals"] = {
            "resid_dist": resid_dist,
            "resid_surface": resid_surface,
            "resid_going": resid_going,
        }
        out["intraday_adj_breakdown"] = {
            "static_spatial": static_spatial,
            "live_rail_adj": round(live_rail_adj, 2),
            "live_pace_adj": round(live_pace_adj, 2),
        }
        out["v1_trigger_flags"] = trigger_flags
        out["ih_index_v1"] = ih_index_v1
        out["style_group"] = style_grp
        scored.append(out)

    # Temperature calibrated so ~6.5 pts ≈ 2.2x odds ratio across HK 12-14 runner fields
    p_models = _softmax([ih - 100.0 for ih in ih_values], temperature=8.2)
    for out, p_m in zip(scored, p_models):
        out["p_model"] = round(p_m, 4)

    return scored


def fuse_stage2(
    runners: List[Dict[str, Any]],
    race: Dict[str, Any],
    weights: Dict[str, Any],
    mode: str,
    rebate_active: bool,
    min_ev: float,
) -> Tuple[List[Dict[str, Any]], Dict[str, Any]]:
    """Fuse Stage 1 probabilities with de-vigged HK tote & Betfair/AU exchange."""
    alpha = float(weights["alpha"])
    gamma = float(weights["gamma"])
    delta_weight = float(weights["delta_weight"])

    inv_hk = [1.0 / max(float(r["tote_odds"]), 1.05) for r in runners]
    hk_overround = sum(inv_hk)
    p_publics = [x / hk_overround for x in inv_hk]

    aus_odds_list = [r.get("aus_odds") for r in runners]
    has_aus_all = all(o is not None and float(o) > 1.0 for o in aus_odds_list)
    if has_aus_all:
        inv_aus = [1.0 / max(float(o), 1.05) for o in aus_odds_list]
        aus_overround = sum(inv_aus)
        p_aus_list: List[Optional[float]] = [x / aus_overround for x in inv_aus]
    else:
        aus_overround = None
        p_aus_list = [None] * len(runners)

    log_scores: List[float] = []
    steam_runners: List[Dict[str, Any]] = []
    processed: List[Dict[str, Any]] = []

    for r, p_pub, p_aus in zip(runners, p_publics, p_aus_list):
        p_mod = float(r["p_model"])
        tote_odds = float(r["tote_odds"])
        open_odds = float(r.get("open_odds", tote_odds))
        t30_odds = float(r.get("t30_odds", open_odds))
        ce_logit = float(r.get("ce_logit", 0.0))

        # HK odds velocity: shortening tote (tote < t30) produces positive logit
        odds_velocity_logit = math.log(max(t30_odds, 1.05) / max(tote_odds, 1.05))
        late_drift_ratio = (tote_odds - t30_odds) / max(t30_odds, 1.05)
        late_drifter_haircut = mode != "Mode A" and late_drift_ratio > 0.22
        drifter_penalty = 0.14 if late_drifter_haircut else 0.0

        overlay_ratio: Optional[float] = None
        x_aus_logit = 0.0
        steam_tag: Optional[str] = None
        tier: Optional[str] = None
        if p_aus is not None:
            overlay_ratio = round(p_aus / max(p_pub, 1e-4), 4)
            x_aus_logit = math.log(max(p_aus, 1e-4) / max(p_pub, 1e-4))
            if overlay_ratio >= 1.08 and p_aus >= 0.055:
                steam_tag = "STEAM"
                tier = "Tier A"
                steam_runners.append({
                    "horse_no": r["horse_no"],
                    "horse_name": r["horse_name"],
                    "horse_name_zh": r["horse_name_zh"],
                    "overlay_ratio": overlay_ratio,
                    "tote_odds": tote_odds,
                    "aus_odds": r.get("aus_odds"),
                    "steam_tag": steam_tag,
                    "tier": tier,
                })
            elif overlay_ratio >= 1.04 and p_aus >= 0.05:
                tier = "Tier B"

        log_score = (
            alpha * _safe_log(p_mod)
            + gamma * _safe_log(p_pub)
            + delta_weight * (0.65 * x_aus_logit + 0.35 * odds_velocity_logit)
            - drifter_penalty
            + ce_logit
        )
        log_scores.append(log_score)

        item = dict(r)
        item["p_public"] = round(p_pub, 4)
        item["p_aus"] = round(p_aus, 4) if p_aus is not None else None
        item["hkausdiff_signal"] = (
            {
                "overlay_ratio": overlay_ratio,
                "p_hk_norm": round(p_pub, 4),
                "p_aus_norm": round(p_aus, 4),
                "steam_tag": steam_tag,
                "tier": tier,
            }
            if p_aus is not None
            else None
        )
        item["x_aus_logit"] = round(x_aus_logit, 4)
        item["odds_velocity_logit"] = round(odds_velocity_logit, 4)
        item["late_drifter_haircut"] = late_drifter_haircut
        item["steam_tag"] = steam_tag
        item["tier"] = tier
        processed.append(item)

    p_finals = _softmax(log_scores, temperature=1.0)
    effective_min_ev = min_ev - (0.03 if rebate_active else 0.0)

    for item, p_f in zip(processed, p_finals):
        odds = float(item["tote_odds"])
        if rebate_active and odds >= 2.0:
            # HKJC 10% losing rebate on eligible tickets reduces effective loss
            ev = p_f * odds + (1.0 - p_f) * 0.10
            trigger_odds = (effective_min_ev - (1.0 - p_f) * 0.10) / max(p_f, 1e-4)
        else:
            ev = p_f * odds
            trigger_odds = effective_min_ev / max(p_f, 1e-4)

        item["p_final"] = round(p_f, 4)
        item["p_final_exact"] = p_f
        item["fair_win_odds"] = round(1.0 / max(p_f, 1e-4), 2)
        item["expected_value"] = round(ev, 4)
        item["win_trigger_odds"] = round(max(trigger_odds, 1.05), 1)
        item["edge_pct"] = round((ev - 1.0) * 100.0, 2)
        item["model_vs_market_ratio"] = round(float(item["p_model"]) / max(float(item["p_public"]), 1e-4), 3)

    hkausdiff_summary = {
        "status": "Active" if has_aus_all else "HK Local Velocity Only (Set BETFAIR_APP_KEY for Overseas)",
        "overround_hk": round(hk_overround, 4),
        "overround_aus": round(aus_overround, 4) if aus_overround is not None else None,
        "qualifying_overlays": sorted(steam_runners, key=lambda x: -x["overlay_ratio"]),
        "tier_a_threshold": 1.08,
    }
    return processed, hkausdiff_summary


def compute_decaying_stern(
    p_list: List[float],
    l2: float = STERN_L2,
    l3: float = STERN_L3,
) -> Dict[str, Any]:
    """Exact pairwise Forecast, Quinella, Top-2, and Top-3 under Decaying Stern."""
    n = len(p_list)
    fct_prob = [[0.0] * n for _ in range(n)]
    qin_prob = [[0.0] * n for _ in range(n)]
    p_top2 = [0.0] * n
    p_top3 = [0.0] * n

    p_l2 = [max(p, 1e-9) ** l2 for p in p_list]
    sum_l2 = sum(p_l2)
    p_l3 = [max(p, 1e-9) ** l3 for p in p_list]
    sum_l3 = sum(p_l3)

    for i in range(n):
        denom2 = max(sum_l2 - p_l2[i], 1e-12)
        for j in range(n):
            if i == j:
                continue
            prob_ij = p_list[i] * (p_l2[j] / denom2)
            fct_prob[i][j] = prob_ij
            p_top2[i] += prob_ij
            p_top2[j] += prob_ij

            # 3rd place extension for top-3 (Place probability)
            denom3 = max(sum_l3 - p_l3[i] - p_l3[j], 1e-12)
            third_prob_sum = 0.0
            for k in range(n):
                if k == i or k == j:
                    continue
                pk = prob_ij * (p_l3[k] / denom3)
                p_top3[k] += pk
                third_prob_sum += pk
            p_top3[i] += prob_ij
            p_top3[j] += prob_ij

    for i in range(n):
        for j in range(n):
            if i != j:
                qin_prob[i][j] = fct_prob[i][j] + fct_prob[j][i]

    # Clamp numerical rounding to [0, 1]
    p_top2 = [round(_clamp(x, 0.0, 1.0), 4) for x in p_top2]
    p_top3 = [round(_clamp(x, 0.0, 1.0), 4) for x in p_top3]

    return {
        "fct_prob": fct_prob,
        "qin_prob": qin_prob,
        "p_top2": p_top2,
        "p_top3": p_top3,
    }


def _build_exotic_matrices(
    runners: List[Dict[str, Any]],
    stern_final: Dict[str, Any],
    stern_public: Dict[str, Any],
    race: Dict[str, Any],
) -> Dict[str, Any]:
    """Compute realistic market QIN/FCT dividends and true EV matrices."""
    n = len(runners)
    horse_nos = [r["horse_no"] for r in runners]
    qin_prob = stern_final["qin_prob"]
    fct_prob = stern_final["fct_prob"]
    pub_qin = stern_public["qin_prob"]
    pub_fct = stern_public["fct_prob"]

    # Realistic HKJC pool takeout: QIN 17.5%, FCT 19.5%
    qin_payout = 0.825
    fct_payout = 0.805
    noise_seed = int(race.get("race_no", 1)) * 17

    live_qin_odds: List[List[Optional[float]]] = [[None] * n for _ in range(n)]
    live_fct_odds: List[List[Optional[float]]] = [[None] * n for _ in range(n)]
    live_qin_ev: List[List[Optional[float]]] = [[None] * n for _ in range(n)]
    live_fct_ev: List[List[Optional[float]]] = [[None] * n for _ in range(n)]

    real_qin = race.get("real_qin_odds") or {}
    real_fct = race.get("real_fct_odds") or {}
    has_real_qin = len(real_qin) > 0
    has_real_fct = len(real_fct) > 0

    for i in range(n):
        for j in range(n):
            if i == j:
                continue
            no_i, no_j = horse_nos[i], horse_nos[j]
            a_no, b_no = min(no_i, no_j), max(no_i, no_j)

            if has_real_qin:
                q_odds = real_qin.get(f"{a_no}-{b_no}")
                if q_odds is not None and q_odds > 0:
                    live_qin_odds[i][j] = round(float(q_odds), 1)
                    live_qin_ev[i][j] = round(qin_prob[i][j] * float(q_odds), 4)
            else:
                a, b = min(i, j), max(i, j)
                sym_hash = ((a * 31 + b * 17 + noise_seed) % 29) - 14
                qin_skew = 1.0 + sym_hash * 0.011
                if pub_qin[i][j] > 1e-6:
                    q_odds = round(_clamp((qin_payout / pub_qin[i][j]) * qin_skew, 1.5, 499.0), 1)
                    live_qin_odds[i][j] = q_odds
                    live_qin_ev[i][j] = round(qin_prob[i][j] * q_odds, 4)

            if has_real_fct:
                f_odds = real_fct.get(f"{no_i}>{no_j}")
                if f_odds is not None and f_odds > 0:
                    live_fct_odds[i][j] = round(float(f_odds), 1)
                    live_fct_ev[i][j] = round(fct_prob[i][j] * float(f_odds), 4)
            else:
                asym_hash = ((i * 23 + j * 41 + noise_seed) % 31) - 15
                fct_skew = 1.0 + asym_hash * 0.012
                if pub_fct[i][j] > 1e-6:
                    f_odds = round(_clamp((fct_payout / pub_fct[i][j]) * fct_skew, 2.0, 999.0), 1)
                    live_fct_odds[i][j] = f_odds
                    live_fct_ev[i][j] = round(fct_prob[i][j] * f_odds, 4)

    return {
        "horse_nos": horse_nos,
        "odds_source": "HKJC_LIVE" if (has_real_qin or has_real_fct) else "SYNTHETIC",
        "qin_prob": [[round(x, 6) for x in row] for row in qin_prob],
        "fct_prob": [[round(x, 6) for x in row] for row in fct_prob],
        "live_qin_odds": live_qin_odds,
        "live_fct_odds": live_fct_odds,
        "live_qin_ev": live_qin_ev,
        "live_fct_ev": live_fct_ev,
        "stern_params": {"l2": STERN_L2, "l3": STERN_L3, "l4": STERN_L4},
    }


def _fractional_kelly(prob: float, odds: float, kelly_mult: float, cap_fraction: float = 0.03) -> float:
    denom = max(odds - 1.0, 0.5)
    raw = (prob * odds - 1.0) / denom
    if raw <= 0:
        return 0.0
    return min(raw * kelly_mult, cap_fraction)


def select_strategy_and_optimize_portfolio(
    race: Dict[str, Any],
    runners: List[Dict[str, Any]],
    matrices: Dict[str, Any],
    config: Dict[str, Any],
) -> Dict[str, Any]:
    """Decouple Public Favorite from Value Anchor and run multi-bet Kelly optimizer."""
    mode = config["mode"]
    bankroll = float(config["bankroll_hkd"])
    kelly_mult = float(config["kelly_fraction_mult"])
    rebate_active = bool(config["rebate_active"])
    base_min_ev = float(config["min_ev"])
    effective_min_ev = base_min_ev - (0.03 if rebate_active else 0.0)

    n = len(runners)
    idx_by_no = {r["horse_no"]: i for i, r in enumerate(runners)}

    # Traditional approach (for direct comparison): Public Favorite 1B + 4 next p_final
    pub_fav = max(runners, key=lambda r: r["p_public"])
    trad_legs = sorted(
        [r for r in runners if r["horse_no"] != pub_fav["horse_no"]],
        key=lambda r: -r["p_final"],
    )[:4]
    pub_idx = idx_by_no[pub_fav["horse_no"]]
    trad_qin_evs: List[float] = []
    trad_combos = []
    for leg in trad_legs:
        li = idx_by_no[leg["horse_no"]]
        ev = matrices["live_qin_ev"][pub_idx][li]
        od = matrices["live_qin_odds"][pub_idx][li]
        if ev is not None:
            trad_qin_evs.append(ev)
            trad_combos.append({
                "pair": f"{min(pub_fav['horse_no'], leg['horse_no'])}-{max(pub_fav['horse_no'], leg['horse_no'])}",
                "odds": od,
                "ev": ev,
            })
    trad_avg_qin_ev = round(sum(trad_qin_evs) / len(trad_qin_evs), 4) if trad_qin_evs else 0.0

    # Explicit Fade-Favorite check
    fav_ratio = pub_fav["p_model"] / max(pub_fav["p_public"], 1e-4)
    fade_reasons_zh: List[str] = []
    fade_reasons_en: List[str] = []
    if pub_fav["expected_value"] < 0.92:
        fade_reasons_zh.append(f"大熱獨贏 EV 僅 {pub_fav['expected_value']:.2f}（< 0.92）")
        fade_reasons_en.append(f"Public fav win EV is {pub_fav['expected_value']:.2f} (< 0.92)")
    if fav_ratio < 0.68:
        fade_reasons_zh.append(f"模型/彩池比 {fav_ratio:.2f}（明顯過熱）")
        fade_reasons_en.append(f"Model/market ratio {fav_ratio:.2f} (overbet)")
    fade_favorite = bool(fade_reasons_zh)

    # Value Anchor selection (exclude overbet public favorite when fading!)
    anchor_candidates = [
        r for r in runners
        if (not fade_favorite or r["horse_no"] != pub_fav["horse_no"])
        and r.get("p_place", 0.0) >= 0.24
        and r["expected_value"] >= 0.94
    ]
    if anchor_candidates:
        value_anchor = max(
            anchor_candidates,
            key=lambda r: (r["expected_value"] * 0.65) + (r.get("p_place", 0.0) * 0.55),
        )
        strategy_type = "FADE_FAV_VALUE_ANCHOR" if fade_favorite else "VALUE_ANCHOR"
    else:
        value_anchor = None
        strategy_type = "ANCHORLESS_PORTFOLIO"

    # Candidate tickets across WIN, QIN, FCT
    candidates: List[Dict[str, Any]] = []
    for r in runners:
        ev = r["expected_value"]
        if ev >= effective_min_ev and r["p_final"] >= 0.05:
            odds = float(r["tote_odds"])
            kf = _fractional_kelly(r["p_final_exact"], odds, kelly_mult, cap_fraction=0.03)
            candidates.append({
                "pool": "WIN",
                "selection": f"#{r['horse_no']}",
                "horse_nos": [r["horse_no"]],
                "label": f"#{r['horse_no']} {r['horse_name_zh']}",
                "label_en": f"#{r['horse_no']} {r['horse_name']}",
                "prob": round(r["p_final_exact"], 4),
                "odds": odds,
                "ev": round(ev, 4),
                "kelly_fraction": round(kf, 4),
                "raw_stake": _round_hk_stake(kf * bankroll),
                "score": ev * math.sqrt(max(r["p_final_exact"], 0.001)),
                "uses_faded_fav": fade_favorite and r["horse_no"] == pub_fav["horse_no"],
            })

    # QIN (unordered pairs i < j)
    for i in range(n):
        for j in range(i + 1, n):
            ev = matrices["live_qin_ev"][i][j]
            od = matrices["live_qin_odds"][i][j]
            pr = matrices["qin_prob"][i][j]
            if ev is None or od is None or pr < 0.025:
                continue
            if fade_favorite and (i == pub_idx or j == pub_idx) and ev < effective_min_ev + 0.08:
                continue
            if ev >= effective_min_ev:
                kf = _fractional_kelly(pr, od, kelly_mult * 0.75, cap_fraction=0.025)
                ra, rb = runners[i], runners[j]
                h_pair = sorted([ra["horse_no"], rb["horse_no"]])
                candidates.append({
                    "pool": "QIN",
                    "selection": f"{h_pair[0]}-{h_pair[1]}",
                    "horse_nos": h_pair,
                    "label": f"#{h_pair[0]}+#{h_pair[1]} {ra['horse_name_zh']} / {rb['horse_name_zh']}",
                    "label_en": f"#{h_pair[0]}+#{h_pair[1]} {ra['horse_name']} / {rb['horse_name']}",
                    "prob": round(pr, 4),
                    "odds": od,
                    "ev": round(ev, 4),
                    "kelly_fraction": round(kf, 4),
                    "raw_stake": _round_hk_stake(kf * bankroll),
                    "score": ev * math.sqrt(max(pr, 0.001)) * 1.05,
                    "uses_faded_fav": fade_favorite and (i == pub_idx or j == pub_idx),
                })

    # FCT (ordered pairs i -> j) — require stronger EV due to higher variance
    fct_min_ev = effective_min_ev + 0.05
    for i in range(n):
        for j in range(n):
            if i == j:
                continue
            ev = matrices["live_fct_ev"][i][j]
            od = matrices["live_fct_odds"][i][j]
            pr = matrices["fct_prob"][i][j]
            if ev is None or od is None or pr < 0.018:
                continue
            if fade_favorite and (i == pub_idx or j == pub_idx) and ev < fct_min_ev + 0.08:
                continue
            if ev >= fct_min_ev:
                kf = _fractional_kelly(pr, od, kelly_mult * 0.5, cap_fraction=0.015)
                ra, rb = runners[i], runners[j]
                candidates.append({
                    "pool": "FCT",
                    "selection": f"{ra['horse_no']}>{rb['horse_no']}",
                    "horse_nos": [ra["horse_no"], rb["horse_no"]],
                    "label": f"#{ra['horse_no']}→#{rb['horse_no']} {ra['horse_name_zh']} / {rb['horse_name_zh']}",
                    "label_en": f"#{ra['horse_no']}→#{rb['horse_no']} {ra['horse_name']} / {rb['horse_name']}",
                    "prob": round(pr, 4),
                    "odds": od,
                    "ev": round(ev, 4),
                    "kelly_fraction": round(kf, 4),
                    "raw_stake": _round_hk_stake(kf * bankroll),
                    "score": ev * math.sqrt(max(pr, 0.001)),
                    "uses_faded_fav": fade_favorite and (i == pub_idx or j == pub_idx),
                })

    # Keep up to 6 diverse top actionable tickets (avoid stacking identical horse pairs across QIN + FCT)
    candidates = [c for c in candidates if c["raw_stake"] >= 10.0]
    candidates.sort(key=lambda c: -c["score"])
    selected: List[Dict[str, Any]] = []
    seen_pairs: set[Tuple[int, ...]] = set()
    for c in candidates:
        key = tuple(sorted(c["horse_nos"]))
        if c["pool"] == "FCT" and key in seen_pairs:
            continue
        selected.append(c)
        seen_pairs.add(key)
        if len(selected) >= 6:
            break

    # Assign stakes depending on execution mode
    is_live_armed = mode in ("Mode B", "T-2m Lock")
    for t in selected:
        t["preview_stake_hkd"] = t["raw_stake"]
        t["stake_hkd"] = t["raw_stake"] if is_live_armed else 0.0
        t["status"] = "ARMED" if is_live_armed else "WATCHLIST"

    if not selected:
        decision_status = "PASS"
        strategy_type = "PASS_NO_EDGE"
    elif is_live_armed:
        decision_status = "GO"
    else:
        decision_status = "WATCHLIST"

    avg_portfolio_ev = round(sum(t["ev"] for t in selected) / len(selected), 4) if selected else 0.0
    total_preview_stake = round(sum(t["preview_stake_hkd"] for t in selected), 0)
    total_armed_stake = round(sum(t["stake_hkd"] for t in selected), 0)

    # Annotate runner roles clearly (never auto-labeling overbet public fav as BANKER!)
    anchor_no = value_anchor["horse_no"] if value_anchor else None
    leg_nos = []
    for t in selected:
        for hn in t["horse_nos"]:
            if hn != anchor_no and hn not in leg_nos:
                leg_nos.append(hn)
    leg_nos = leg_nos[:4]

    for r in runners:
        tags = []
        if r["horse_no"] == pub_fav["horse_no"]:
            r["is_public_fav"] = True
            if fade_favorite:
                tags.append("FADED_FAV")
        else:
            r["is_public_fav"] = False
        if r["horse_no"] == anchor_no:
            r["role"] = "VALUE_ANCHOR"
        elif r["horse_no"] in leg_nos:
            r["role"] = f"EV_LEG_{leg_nos.index(r['horse_no']) + 1}"
        elif fade_favorite and r["horse_no"] == pub_fav["horse_no"]:
            r["role"] = "FADED_FAV"
        else:
            r["role"] = None
        r["tags"] = tags

        # Individual win Kelly info
        if r["expected_value"] >= effective_min_ev:
            kf = _fractional_kelly(r["p_final_exact"], float(r["tote_odds"]), kelly_mult, 0.03)
            r["kelly_fraction"] = round(kf, 4)
            r["stake_hkd"] = _round_hk_stake(kf * bankroll) if is_live_armed else 0.0
        else:
            r["kelly_fraction"] = 0.0
            r["stake_hkd"] = 0.0

    # Strip internal float field before JSON output
    for r in runners:
        r.pop("p_final_exact", None)

    return {
        "decision_status": decision_status,
        "strategy_type": strategy_type,
        "fade_favorite": fade_favorite,
        "fade_reasons_zh": fade_reasons_zh,
        "fade_reasons_en": fade_reasons_en,
        "public_favorite": {
            "horse_no": pub_fav["horse_no"],
            "horse_name": pub_fav["horse_name"],
            "horse_name_zh": pub_fav["horse_name_zh"],
            "tote_odds": pub_fav["tote_odds"],
            "p_public": pub_fav["p_public"],
            "p_model": pub_fav["p_model"],
            "expected_value": pub_fav["expected_value"],
            "model_vs_market_ratio": pub_fav["model_vs_market_ratio"],
        },
        "value_anchor": (
            {
                "horse_no": value_anchor["horse_no"],
                "horse_name": value_anchor["horse_name"],
                "horse_name_zh": value_anchor["horse_name_zh"],
                "tote_odds": value_anchor["tote_odds"],
                "p_final": value_anchor["p_final"],
                "p_place": value_anchor.get("p_place"),
                "expected_value": value_anchor["expected_value"],
            }
            if value_anchor
            else None
        ),
        "comparison": {
            "traditional_banker_avg_qin_ev": trad_avg_qin_ev,
            "traditional_combos": trad_combos,
            "turfedge_portfolio_avg_ev": avg_portfolio_ev,
            "ev_uplift": round(avg_portfolio_ev - trad_avg_qin_ev, 4) if selected else 0.0,
        },
        "effective_min_ev": round(effective_min_ev, 4),
        "portfolio_tickets": selected,
        "total_preview_stake_hkd": total_preview_stake,
        "total_armed_stake_hkd": total_armed_stake,
        "has_steam": any(r.get("steam_tag") == "STEAM" for r in runners),
    }


def evaluate_meeting(
    raw_meeting: Dict[str, Any],
    config: Dict[str, Any],
    custom_overlays: Optional[Dict[Tuple[int, int], Dict[str, float]]] = None,
) -> Dict[str, Any]:
    """Run full two-stage pipeline across all races and enforce daily capital cap."""
    mode = config.get("mode", "Mode B")
    daily_cap = float(config.get("daily_cap_hkd", 2500.0))
    bankroll = float(config.get("bankroll_hkd", 10000.0))
    rebate_active = bool(config.get("rebate_active", False))
    min_ev = float(config.get("min_ev", 1.06))
    intraday_map = config.get(
        "intraday_bias",
        {
            "Turf": {"theta_rail": 0.0, "theta_pace": 0.0},
            "AWT": {"theta_rail": 0.0, "theta_pace": 0.0},
        },
    )

    evaluated_races: List[Dict[str, Any]] = []
    for raw_race in raw_meeting["races"]:
        race_no = raw_race["race_no"]
        surface = raw_race["surface"]
        bias = intraday_map.get(surface, {"theta_rail": 0.0, "theta_pace": 0.0})

        runners_copy = []
        for r in raw_race["runners"]:
            rc = dict(r)
            if custom_overlays and (race_no, rc["horse_no"]) in custom_overlays:
                ov = custom_overlays[(race_no, rc["horse_no"])]
                if "tote_odds" in ov:
                    rc["tote_odds"] = ov["tote_odds"]
                if "aus_odds" in ov:
                    rc["aus_odds"] = ov["aus_odds"]
                if "base_form_vs_par" in ov:
                    rc["base_form_vs_par"] = ov["base_form_vs_par"]
                rc["custom_override"] = True
            runners_copy.append(rc)

        overseas_coverage = sum(1 for r in runners_copy if r.get("aus_odds")) / max(len(runners_copy), 1)
        weights = compute_dynamic_weights(raw_race, mode, overseas_coverage)

        stage1_runners = score_stage1(runners_copy, raw_race, bias)
        stage2_runners, hkausdiff = fuse_stage2(
            stage1_runners,
            raw_race,
            weights,
            mode,
            rebate_active,
            min_ev,
        )

        # Decaying Stern on final probabilities & public probabilities
        p_final_vec = [r["p_final_exact"] for r in stage2_runners]
        p_public_vec = [r["p_public"] for r in stage2_runners]
        stern_final = compute_decaying_stern(p_final_vec)
        stern_public = compute_decaying_stern(p_public_vec)

        for idx, r in enumerate(stage2_runners):
            r["p_top2"] = stern_final["p_top2"][idx]
            r["p_top3"] = stern_final["p_top3"][idx]
            r["p_place"] = stern_final["p_top3"][idx]

        matrices = _build_exotic_matrices(stage2_runners, stern_final, stern_public, raw_race)
        strategy = select_strategy_and_optimize_portfolio(raw_race, stage2_runners, matrices, config)

        evaluated_races.append({
            "race_no": race_no,
            "race_name": raw_race["race_name"],
            "race_name_zh": raw_race["race_name_zh"],
            "post_time_hkt": raw_race["post_time_hkt"],
            "venue": raw_race["venue"],
            "class": raw_race["class"],
            "class_zh": raw_race["class_zh"],
            "rating_band": raw_race["rating_band"],
            "distance": raw_race["distance"],
            "surface": surface,
            "surface_zh": raw_race["surface_zh"],
            "rail_config": raw_race["rail_config"],
            "going": raw_race["going"],
            "going_zh": raw_race["going_zh"],
            "penetrometer": raw_race["penetrometer"],
            "clegg_hammer": raw_race["clegg_hammer"],
            "wind_kph": raw_race["wind_kph"],
            "pace_regime": raw_race["pace_regime"],
            "pace_regime_zh": raw_race["pace_regime_zh"],
            "straight_m": raw_race["straight_m"],
            "track_width_m": raw_race["track_width_m"],
            "pool_investments": raw_race.get("pool_investments") or {},
            "odds_last_update": raw_race.get("odds_last_update"),
            "weights": weights,
            "intraday_bias": bias,
            "hkausdiff": hkausdiff,
            "strategy": strategy,
            "runners": stage2_runners,
            "exotic_matrix": matrices,
        })

    # Enforce meeting-level daily capital cap proportionally across armed stakes
    raw_daily_armed = sum(r["strategy"]["total_armed_stake_hkd"] for r in evaluated_races)
    cap_scale = 1.0
    cap_applied = False
    if raw_daily_armed > daily_cap > 0:
        cap_scale = daily_cap / raw_daily_armed
        cap_applied = True
        for r in evaluated_races:
            new_total = 0.0
            for t in r["strategy"]["portfolio_tickets"]:
                raw_scaled = t["stake_hkd"] * cap_scale
                scaled = float(int(raw_scaled // 10) * 10)
                t["stake_hkd"] = scaled
                new_total += scaled
            r["strategy"]["total_armed_stake_hkd"] = round(new_total, 0)

    final_daily_armed = sum(r["strategy"]["total_armed_stake_hkd"] for r in evaluated_races)
    fade_count = sum(1 for r in evaluated_races if r["strategy"]["fade_favorite"])
    pass_count = sum(1 for r in evaluated_races if r["strategy"]["decision_status"] == "PASS")
    steam_count = sum(1 for r in evaluated_races if r["strategy"]["has_steam"])
    total_pool_hkd = sum(
        sum((r.get("pool_investments") or {}).values())
        for r in evaluated_races
    )

    return {
        "engine_version": "TurfEdge Quant v2.2 (Live HKJC + Dynamic Benter + Decaying Stern)",
        "data_mode": raw_meeting.get("data_mode", "OFFLINE_SEED"),
        "meeting_date": raw_meeting["meeting_date"],
        "venue": raw_meeting["venue"],
        "venue_zh": raw_meeting["venue_zh"],
        "rail_summary": raw_meeting["rail_summary"],
        "telemetry": raw_meeting["telemetry"],
        "config": {
            "mode": mode,
            "bankroll_hkd": bankroll,
            "daily_cap_hkd": daily_cap,
            "kelly_fraction_mult": float(config.get("kelly_fraction_mult", 0.25)),
            "rebate_active": rebate_active,
            "min_ev": min_ev,
            "intraday_bias": intraday_map,
        },
        "meeting_summary": {
            "total_races": len(evaluated_races),
            "fade_favorite_races": fade_count,
            "pass_races": pass_count,
            "steam_races": steam_count,
            "total_armed_stake_hkd": round(final_daily_armed, 0),
            "raw_armed_before_cap_hkd": round(raw_daily_armed, 0),
            "daily_cap_utilization": round(final_daily_armed / max(daily_cap, 1.0), 3),
            "daily_cap_scaled": cap_applied,
            "cap_scale_factor": round(cap_scale, 3),
            "live_pool_total_hkd": round(total_pool_hkd, 0),
        },
        "source_status": raw_meeting["source_status"],
        "races": evaluated_races,
    }
