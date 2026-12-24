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

        # 1. Base form vs class par (+ calibrated real HKJC 400m/200m sectional bonus)
        base_form_raw = float(r.get("base_form_vs_par", 0.0))
        speed_fig_out = r.get("speed_figure_s2_peak3")
        has_prior_sf_out = bool(r.get("has_prior_speed_figure"))
        ap = r.get("advanced_profile")
        if ap and int(ap.get("sectional_runs") or 0) >= 1:
            f400_vs = float(ap.get("avg_final_400m_vs_field") or 0.0)
            e400_vs = float(ap.get("avg_early_400m_vs_field") or 0.0)
            fat = float(ap.get("avg_last_200m_fatigue") if ap.get("avg_last_200m_fatigue") is not None else 0.55)
            sec_adj = max(-3.2, min(3.8, f400_vs * 2.2 + e400_vs * 0.85 - max(-0.5, min(0.8, fat - 0.55)) * 1.0))
            base_form_raw += sec_adj
            speed_fig_out = round(50.0 + sec_adj * 6.5, 1)
            has_prior_sf_out = True
        base_form = round(base_form_raw, 2)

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
        out["has_prior_speed_figure"] = has_prior_sf_out
        out["speed_figure_s2_peak3"] = speed_fig_out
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
    """Exact pairwise Forecast, Quinella, Quinella Place, Top-2, and Top-3 under Decaying Stern."""
    n = len(p_list)
    fct_prob = [[0.0] * n for _ in range(n)]
    qin_prob = [[0.0] * n for _ in range(n)]
    qpl_prob = [[0.0] * n for _ in range(n)]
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

            # 3rd place extension for top-3 (Place & Quinella Place probabilities)
            denom3 = max(sum_l3 - p_l3[i] - p_l3[j], 1e-12)
            for k in range(n):
                if k == i or k == j:
                    continue
                prob_ijk = prob_ij * (p_l3[k] / denom3)
                p_top3[k] += prob_ijk
                qpl_prob[i][j] += prob_ijk
                qpl_prob[j][i] += prob_ijk
                qpl_prob[i][k] += prob_ijk
                qpl_prob[k][i] += prob_ijk
                qpl_prob[j][k] += prob_ijk
                qpl_prob[k][j] += prob_ijk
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
        "qpl_prob": qpl_prob,
        "p_top2": p_top2,
        "p_top3": p_top3,
    }


def _exact_order4_prob(
    p_list: List[float],
    p_l2: List[float],
    sum_l2: float,
    p_l3: List[float],
    sum_l3: float,
    p_l4: List[float],
    sum_l4: float,
    a: int,
    b: int,
    c: int,
    d: int,
) -> float:
    d2 = max(sum_l2 - p_l2[a], 1e-12)
    d3 = max(sum_l3 - p_l3[a] - p_l3[b], 1e-12)
    d4 = max(sum_l4 - p_l4[a] - p_l4[b] - p_l4[c], 1e-12)
    return p_list[a] * (p_l2[b] / d2) * (p_l3[c] / d3) * (p_l4[d] / d4)


def _calc_trio_hit_prob(p_list: List[float], banker_idx: int, leg_idxs: List[int]) -> float:
    n = len(p_list)
    leg_set = set(leg_idxs)
    p_l2 = [max(p, 1e-9) ** STERN_L2 for p in p_list]
    sum_l2 = sum(p_l2)
    p_l3 = [max(p, 1e-9) ** STERN_L3 for p in p_list]
    sum_l3 = sum(p_l3)
    hit = 0.0
    for i in range(n):
        d2 = max(sum_l2 - p_l2[i], 1e-12)
        for j in range(n):
            if j == i:
                continue
            p_ij = p_list[i] * (p_l2[j] / d2)
            d3 = max(sum_l3 - p_l3[i] - p_l3[j], 1e-12)
            for m in range(n):
                if m == i or m == j:
                    continue
                if i != banker_idx and j != banker_idx and m != banker_idx:
                    continue
                leg_hits = int(i in leg_set) + int(j in leg_set) + int(m in leg_set)
                if leg_hits >= 2:
                    hit += p_ij * (p_l3[m] / d3)
    return _clamp(hit, 0.0, 1.0)


def _compute_pool_stats(
    p_list: List[float],
    stern: Dict[str, Any],
    matrices: Dict[str, Any],
    banker_idx: int,
    leg_idxs: List[int],
) -> Dict[str, Any]:
    n = len(p_list)
    k = len(leg_idxs)
    leg_set = set(leg_idxs)
    p_l2 = [max(p, 1e-9) ** STERN_L2 for p in p_list]
    sum_l2 = sum(p_l2)
    p_l3 = [max(p, 1e-9) ** STERN_L3 for p in p_list]
    sum_l3 = sum(p_l3)
    p_l4 = [max(p, 1e-9) ** STERN_L4 for p in p_list]
    sum_l4 = sum(p_l4)

    qin_hit = sum(stern["qin_prob"][banker_idx][li] for li in leg_idxs)
    qin_odds = [matrices["live_qin_odds"][banker_idx][li] for li in leg_idxs if matrices["live_qin_odds"][banker_idx][li] is not None]
    qin_best_ev = max((matrices["live_qin_ev"][banker_idx][li] for li in leg_idxs if matrices["live_qin_ev"][banker_idx][li] is not None), default=0.0)

    qpl_exp = sum(stern["qpl_prob"][banker_idx][li] for li in leg_idxs)
    qpl_odds = [matrices["live_qpl_odds"][banker_idx][li] for li in leg_idxs if matrices["live_qpl_odds"][banker_idx][li] is not None]
    qpl_best_ev = max((matrices["live_qpl_ev"][banker_idx][li] for li in leg_idxs if matrices["live_qpl_ev"][banker_idx][li] is not None), default=0.0)

    fct_hit = sum(stern["fct_prob"][banker_idx][li] for li in leg_idxs)
    fct_odds = [matrices["live_fct_odds"][banker_idx][li] for li in leg_idxs if matrices["live_fct_odds"][banker_idx][li] is not None]
    fct_best_ev = max((matrices["live_fct_ev"][banker_idx][li] for li in leg_idxs if matrices["live_fct_ev"][banker_idx][li] is not None), default=0.0)

    qpl_any_hit = 0.0
    tri_hit = 0.0
    tce_first_hit = 0.0
    for i in range(n):
        d2 = max(sum_l2 - p_l2[i], 1e-12)
        for j in range(n):
            if j == i:
                continue
            p_ij = p_list[i] * (p_l2[j] / d2)
            d3 = max(sum_l3 - p_l3[i] - p_l3[j], 1e-12)
            for m in range(n):
                if m == i or m == j:
                    continue
                if i != banker_idx and j != banker_idx and m != banker_idx:
                    continue
                leg_hits = int(i in leg_set) + int(j in leg_set) + int(m in leg_set)
                if leg_hits == 0:
                    continue
                p_ijk = p_ij * (p_l3[m] / d3)
                qpl_any_hit += p_ijk
                if leg_hits >= 2:
                    tri_hit += p_ijk
                    if i == banker_idx:
                        tce_first_hit += p_ijk

    ff_hit = 0.0
    qtt_first_hit = 0.0
    ff_combos = (k * (k - 1) * (k - 2)) // 6 if k >= 3 else 0
    qtt_combos = k * (k - 1) * (k - 2) if k >= 3 else 0
    if k >= 3:
        for a in range(k):
            la = leg_idxs[a]
            for b in range(k):
                if b == a:
                    continue
                lb = leg_idxs[b]
                for c in range(k):
                    if c == a or c == b:
                        continue
                    lc = leg_idxs[c]
                    qtt_first_hit += _exact_order4_prob(p_list, p_l2, sum_l2, p_l3, sum_l3, p_l4, sum_l4, banker_idx, la, lb, lc)
                    if a < b < c:
                        s4 = (banker_idx, la, lb, lc)
                        for p0 in range(4):
                            for p1 in range(4):
                                if p1 == p0:
                                    continue
                                for p2 in range(4):
                                    if p2 == p0 or p2 == p1:
                                        continue
                                    p3 = 6 - p0 - p1 - p2
                                    ff_hit += _exact_order4_prob(p_list, p_l2, sum_l2, p_l3, sum_l3, p_l4, sum_l4, s4[p0], s4[p1], s4[p2], s4[p3])

    tri_combos = (k * (k - 1)) // 2 if k >= 2 else 0
    tce_combos = k * (k - 1) if k >= 2 else 0
    avg = lambda xs: round(sum(xs) / len(xs), 2) if xs else None

    return {
        "QIN": {"combos": k, "hit_prob": round(_clamp(qin_hit, 0, 1), 4), "min_avg_odds_plus5": round(1.05 * k / qin_hit, 1) if qin_hit > 1e-6 else None, "live_avg_odds": avg(qin_odds), "best_live_ev": round(qin_best_ev, 4), "takeout_pct": 17.5},
        "QPL": {"combos": k, "hit_prob": round(_clamp(qpl_any_hit, 0, 1), 4), "min_avg_odds_plus5": round(1.05 * k / qpl_exp, 1) if qpl_exp > 1e-6 else None, "live_avg_odds": avg(qpl_odds), "best_live_ev": round(qpl_best_ev, 4), "takeout_pct": 17.5},
        "FCT": {"combos": k, "hit_prob": round(_clamp(fct_hit, 0, 1), 4), "min_avg_odds_plus5": round(1.05 * k / fct_hit, 1) if fct_hit > 1e-6 else None, "live_avg_odds": avg(fct_odds), "best_live_ev": round(fct_best_ev, 4), "takeout_pct": 19.5},
        "TRI": {"combos": tri_combos, "hit_prob": round(_clamp(tri_hit, 0, 1), 4), "breakeven_10": round(10 * tri_combos / tri_hit) if tri_hit > 1e-6 else None, "target_plus5_10": round(10.5 * tri_combos / tri_hit) if tri_hit > 1e-6 else None, "takeout_pct": 23.0},
        "TCE": {"combos": tce_combos, "hit_prob": round(_clamp(tce_first_hit, 0, 1), 4), "breakeven_10": round(10 * tce_combos / tce_first_hit) if tce_first_hit > 1e-6 else None, "target_plus5_10": round(10.5 * tce_combos / tce_first_hit) if tce_first_hit > 1e-6 else None, "takeout_pct": 25.0},
        "FF": {"combos": ff_combos, "hit_prob": round(_clamp(ff_hit, 0, 1), 4), "breakeven_10": round(10 * ff_combos / ff_hit) if ff_hit > 1e-6 else None, "target_plus5_10": round(10.5 * ff_combos / ff_hit) if ff_hit > 1e-6 else None, "takeout_pct": 25.0},
        "QTT": {"combos": qtt_combos, "hit_prob": round(_clamp(qtt_first_hit, 0, 1), 4), "breakeven_10": round(10 * qtt_combos / qtt_first_hit) if qtt_first_hit > 1e-6 else None, "target_plus5_10": round(10.5 * qtt_combos / qtt_first_hit) if qtt_first_hit > 1e-6 else None, "takeout_pct": 25.5},
    }


def _build_exotic_matrices(
    runners: List[Dict[str, Any]],
    stern_final: Dict[str, Any],
    stern_public: Dict[str, Any],
    race: Dict[str, Any],
) -> Dict[str, Any]:
    """Compute realistic market QIN/QPL/FCT dividends and true EV matrices."""
    n = len(runners)
    horse_nos = [r["horse_no"] for r in runners]
    qin_prob = stern_final["qin_prob"]
    qpl_prob = stern_final["qpl_prob"]
    fct_prob = stern_final["fct_prob"]
    pub_qin = stern_public["qin_prob"]
    pub_qpl = stern_public["qpl_prob"]
    pub_fct = stern_public["fct_prob"]

    # Realistic HKJC pool takeout: QIN 17.5%, QPL 17.5%, FCT 19.5%
    qin_payout = 0.825
    qpl_payout = 0.825
    fct_payout = 0.805
    noise_seed = int(race.get("race_no", 1)) * 17

    live_qin_odds: List[List[Optional[float]]] = [[None] * n for _ in range(n)]
    live_qpl_odds: List[List[Optional[float]]] = [[None] * n for _ in range(n)]
    live_fct_odds: List[List[Optional[float]]] = [[None] * n for _ in range(n)]
    live_qin_ev: List[List[Optional[float]]] = [[None] * n for _ in range(n)]
    live_qpl_ev: List[List[Optional[float]]] = [[None] * n for _ in range(n)]
    live_fct_ev: List[List[Optional[float]]] = [[None] * n for _ in range(n)]

    real_qin = race.get("real_qin_odds") or {}
    real_qpl = race.get("real_qpl_odds") or {}
    real_fct = race.get("real_fct_odds") or {}
    has_real_qin = len(real_qin) > 0
    has_real_qpl = len(real_qpl) > 0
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

            if has_real_qpl:
                qp_odds = real_qpl.get(f"{a_no}-{b_no}")
                if qp_odds is not None and qp_odds > 0:
                    live_qpl_odds[i][j] = round(float(qp_odds), 1)
                    live_qpl_ev[i][j] = round(qpl_prob[i][j] * float(qp_odds), 4)
            else:
                a, b = min(i, j), max(i, j)
                qp_hash = ((a * 19 + b * 37 + noise_seed) % 25) - 12
                qp_skew = 1.0 + qp_hash * 0.010
                if pub_qpl[i][j] > 1e-6:
                    qp_odds = round(_clamp((qpl_payout / pub_qpl[i][j]) * qp_skew, 1.2, 199.0), 1)
                    live_qpl_odds[i][j] = qp_odds
                    live_qpl_ev[i][j] = round(qpl_prob[i][j] * qp_odds, 4)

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
        "odds_source": "HKJC_LIVE" if (has_real_qin or has_real_qpl or has_real_fct) else "SYNTHETIC",
        "qin_prob": [[round(x, 6) for x in row] for row in qin_prob],
        "qpl_prob": [[round(x, 6) for x in row] for row in qpl_prob],
        "fct_prob": [[round(x, 6) for x in row] for row in fct_prob],
        "live_qin_odds": live_qin_odds,
        "live_qpl_odds": live_qpl_odds,
        "live_fct_odds": live_fct_odds,
        "live_qin_ev": live_qin_ev,
        "live_qpl_ev": live_qpl_ev,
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


def compute_intraday_form_summary(
    finished_results: List[Dict[str, Any]],
    before_race_no: Optional[int] = None,
) -> Dict[str, Any]:
    """Compute strictly causal intraday jockey/trainer O/E form (Actual - Market Expected)."""
    eligible = [
        r for r in finished_results
        if before_race_no is None or int(r.get("race_no", 999)) < before_race_no
    ]

    def _new_acc(name: str) -> Dict[str, Any]:
        return {
            "name": name,
            "rides": 0,
            "wins": 0,
            "seconds": 0,
            "thirds": 0,
            "fourths": 0,
            "actual_score": 0.0,
            "expected_score": 0.0,
        }

    j_acc: Dict[str, Dict[str, Any]] = {}
    t_acc: Dict[str, Dict[str, Any]] = {}

    for res in eligible:
        valid = [f for f in (res.get("finishers") or []) if f.get("pos") is not None and int(f["pos"]) >= 1]
        if not valid:
            continue
        inv_arr = [
            1.0 / float(f["win_odds"]) if f.get("win_odds") and float(f["win_odds"]) > 1.0 else 0.0
            for f in valid
        ]
        inv_sum = sum(inv_arr)
        fallback_p = 1.0 / max(len(valid), 1)
        for i, f in enumerate(valid):
            pos = int(f["pos"])
            p_win = (inv_arr[i] / inv_sum) if (inv_sum > 0 and inv_arr[i] > 0) else fallback_p
            actual = 1.0 if pos == 1 else (0.45 if pos == 2 else (0.25 if pos == 3 else (0.10 if pos == 4 else 0.0)))
            expected = p_win * 1.80

            jn = str(f.get("jockey_zh") or "").strip()
            if jn:
                a = j_acc.setdefault(jn, _new_acc(jn))
                a["rides"] += 1
                if pos == 1:
                    a["wins"] += 1
                elif pos == 2:
                    a["seconds"] += 1
                elif pos == 3:
                    a["thirds"] += 1
                elif pos == 4:
                    a["fourths"] += 1
                a["actual_score"] += actual
                a["expected_score"] += expected

            tn = str(f.get("trainer_zh") or "").strip()
            if tn:
                a = t_acc.setdefault(tn, _new_acc(tn))
                a["rides"] += 1
                if pos == 1:
                    a["wins"] += 1
                elif pos == 2:
                    a["seconds"] += 1
                elif pos == 3:
                    a["thirds"] += 1
                elif pos == 4:
                    a["fourths"] += 1
                a["actual_score"] += actual
                a["expected_score"] += expected

    def _finalize(acc: Dict[str, Dict[str, Any]], mult: float, cap: float) -> Dict[str, Dict[str, Any]]:
        out: Dict[str, Dict[str, Any]] = {}
        for k, a in acc.items():
            surplus = a["actual_score"] - a["expected_score"]
            pts = _clamp((surplus / (a["rides"] + 5.0)) * mult, -cap, cap)
            out[k] = {
                **a,
                "actual_score": round(a["actual_score"], 3),
                "expected_score": round(a["expected_score"], 3),
                "surplus": round(surplus, 3),
                "form_pts": round(pts, 2),
            }
        return out

    jockeys = _finalize(j_acc, 4.5, 1.2)
    trainers = _finalize(t_acc, 5.2, 1.5)

    def _top(m: Dict[str, Dict[str, Any]]) -> List[Dict[str, Any]]:
        return sorted(
            [s for s in m.values() if s["rides"] >= 1 and (abs(s["form_pts"]) >= 0.15 or s["wins"] > 0)],
            key=lambda s: (s["form_pts"], s["wins"]),
            reverse=True,
        )[:4]

    top_j = _top(jockeys)
    top_t = _top(trainers)

    def _fmt(arr: List[Dict[str, Any]]) -> str:
        return " · ".join(f"{s['name']} {s['form_pts']:+.2f}" for s in arr[:2])

    return {
        "finished_races": len(eligible),
        "jockeys": jockeys,
        "trainers": trainers,
        "top_jockeys": top_j,
        "top_trainers": top_t,
        "note_zh": (
            "尚無當日完場賽果，騎練手風暫為 0.00"
            if not eligible
            else f"今日手風（已完成 {len(eligible)} 場）：騎師 {_fmt(top_j) or '平穩'} · 練馬師 {_fmt(top_t) or '平穩'}"
        ),
        "note_en": (
            "No finished races yet (neutral O/E form)"
            if not eligible
            else f"Intraday O/E ({len(eligible)} races): J {_fmt(top_j) or 'flat'} · T {_fmt(top_t) or 'flat'}"
        ),
    }


def _parse_last6_positions(last6: str) -> List[int]:
    if not last6:
        return []
    import re
    tokens = [tok.strip() for tok in re.split(r"[/\s,;-]+", str(last6).upper()) if tok.strip()]
    out: List[int] = []
    for tok in tokens:
        if tok.isdigit():
            n = int(tok)
            if 1 <= n <= 16:
                out.append(n)
        elif tok in ("PU", "UR", "FE", "DNF"):
            out.append(12)
    return out


def _median_num(vals: List[float], fallback: float) -> float:
    if not vals:
        return fallback
    s = sorted(vals)
    mid = len(s) // 2
    return float(s[mid]) if len(s) % 2 == 1 else (float(s[mid - 1]) + float(s[mid])) / 2.0


def _pos_score_value(pos: int) -> float:
    if pos == 1:
        return 1.0
    if pos == 2:
        return 0.82
    if pos == 3:
        return 0.68
    if pos == 4:
        return 0.52
    if pos == 5:
        return 0.38
    if pos == 6:
        return 0.28
    if pos <= 9:
        return 0.15
    return 0.02


def _is_front_style(grp: str) -> bool:
    return grp in ("Lead", "Stalk")


def _is_purton_or_chadwick(r: Dict[str, Any]) -> bool:
    jz = str(r.get("jockey_zh") or "")
    je = str(r.get("jockey") or "").lower()
    return ("潘頓" in jz) or ("蔡明紹" in jz) or ("purton" in je) or ("chadwick" in je)


def detect_draw_cliff(
    finished_results: Optional[List[Dict[str, Any]]],
    before_race_no: int,
    track_bucket: str,
) -> Dict[str, Any]:
    """Detect >=2 consecutive finished races in same bucket with inner (1-3) or outer (9+) top-3 shutout."""
    none_info = {
        "status": "NONE",
        "streak": 0,
        "bucket": track_bucket,
        "penalty_pts": 0.0,
        "note_zh": "無明顯檔位斷層",
        "note_en": "No draw cliff detected",
    }
    if not finished_results:
        return none_info

    eligible = []
    for res in finished_results:
        if int(res.get("race_no", 999)) >= before_race_no:
            continue
        is_str = (
            str(res.get("venue") or "").upper() == "ST"
            and res.get("surface") == "Turf"
            and int(res.get("distance") or 0) == 1000
        )
        bucket = "Turf_Straight" if is_str else str(res.get("surface") or "Turf")
        if bucket != track_bucket:
            continue
        valid = [f for f in (res.get("finishers") or []) if f.get("pos") is not None and int(f["pos"]) >= 1]
        if len(valid) >= 6:
            eligible.append((int(res.get("race_no", 0)), valid))
    eligible.sort(key=lambda x: x[0])

    if len(eligible) < 2:
        return none_info

    inner_shutout = 0
    for _, valid in reversed(eligible):
        has_inner = any(f.get("draw") is not None and 1 <= int(f["draw"]) <= 3 for f in valid)
        if not has_inner:
            continue
        top3 = [f for f in valid if int(f["pos"]) <= 3]
        inner_hit = any(f.get("draw") is not None and 1 <= int(f["draw"]) <= 3 for f in top3)
        if not inner_hit:
            inner_shutout += 1
        else:
            break

    outer_shutout = 0
    for _, valid in reversed(eligible):
        has_outer = any(f.get("draw") is not None and int(f["draw"]) >= 9 for f in valid)
        if not has_outer:
            continue
        top3 = [f for f in valid if int(f["pos"]) <= 3]
        outer_hit = any(f.get("draw") is not None and int(f["draw"]) >= 9 for f in top3)
        if not outer_hit:
            outer_shutout += 1
        else:
            break

    if inner_shutout >= 2:
        return {
            "status": "INNER_DEAD",
            "streak": inner_shutout,
            "bucket": track_bucket,
            "penalty_pts": -1.75,
            "note_zh": f"連續 {inner_shutout} 場 1–3 檔斷層全滅（強制扣 1.75 分並剔出膽位）",
            "note_en": f"{inner_shutout}-race inner-draw (1-3) shutout cliff (-1.75 pts, banker excluded)",
        }
    if outer_shutout >= 2:
        return {
            "status": "OUTER_DEAD",
            "streak": outer_shutout,
            "bucket": track_bucket,
            "penalty_pts": -1.75,
            "note_zh": f"連續 {outer_shutout} 場外檔（9+ 檔）斷層全滅（強制扣 1.75 分並剔出膽位）",
            "note_en": f"{outer_shutout}-race outer-draw (9+) shutout cliff (-1.75 pts, banker excluded)",
        }
    return none_info


def _evaluate_race_six_d(
    runners: List[Dict[str, Any]],
    raw_race: Dict[str, Any],
    telemetry: Dict[str, Any],
    is_straight: bool,
    draw_cliff: Dict[str, Any],
    config: Dict[str, Any],
) -> Dict[str, Any]:
    """Strictly blind 6D 12-point scoring first; post-reveal overlay & flags never alter dims/total_12/blind_rank."""
    import re

    field_size = max(len(runners), 1)
    med_rtg = _median_num([float(r["official_rating"]) for r in runners if (r.get("official_rating") or 0) > 0], 52.0)
    med_wt = _median_num([float(r["wt"]) for r in runners if (r.get("wt") or 0) > 0], 125.0)
    front_cnt = sum(
        1.0 if r.get("style_group") == "Lead" else (0.5 if r.get("style_group") == "Stalk" else 0.0)
        for r in runners
    )
    pace_env = "SLOW" if front_cnt <= 2.2 else ("FAST" if front_cnt >= 4.2 else "NORMAL")
    wind_regime = str((telemetry or {}).get("wind_regime") or "CALM")
    wind_kph = float((telemetry or {}).get("wind_kph") if (telemetry or {}).get("wind_kph") is not None else (raw_race.get("wind_kph") or 0.0))
    humidity_pct = (telemetry or {}).get("humidity_pct")
    surface = str(raw_race.get("surface") or "Turf")
    distance = int(raw_race.get("distance") or 0)

    # === STAGE 1 (STRICTLY BLIND): ZERO READS OF ODDS / p_public / p_final / EV ===
    blind_items: List[Dict[str, Any]] = []
    for r in runners:
        positions = _parse_last6_positions(str(r.get("last_6_runs") or ""))
        recent3 = list(reversed(positions[-3:]))
        if len(recent3) == 1:
            form_ratio = _pos_score_value(recent3[0])
        elif len(recent3) == 2:
            form_ratio = 0.62 * _pos_score_value(recent3[0]) + 0.38 * _pos_score_value(recent3[1])
        elif len(recent3) >= 3:
            form_ratio = (
                0.50 * _pos_score_value(recent3[0])
                + 0.30 * _pos_score_value(recent3[1])
                + 0.20 * _pos_score_value(recent3[2])
            )
        else:
            form_ratio = 0.32

        rtg = float(r.get("official_rating") or med_rtg)
        rtg_part = _clamp((rtg - med_rtg) * 0.045, -0.40, 0.55)
        base_part = _clamp(float(r["stage1_components"]["base_form_vs_par"]) * 0.14, -0.50, 0.70)
        rtg_drop = 0.15 if float(r.get("rating_delta") or 0) < 0 else 0.0
        d1 = round(_clamp(0.45 + form_ratio * 1.45 + rtg_part + base_part + rtg_drop, 0.0, 3.0), 2)

        # D2: Pace + Empirical/Static Track + HKO Wind/Humidity + Draw Cliff
        grp = str(r.get("style_group") or "Mid")
        d2_raw = 1.45
        if pace_env == "SLOW":
            d2_raw += 0.45 if grp == "Lead" else (0.25 if grp == "Stalk" else (-0.05 if grp == "Mid" else -0.35))
        elif pace_env == "FAST":
            d2_raw += 0.40 if grp == "Closer" else (0.15 if grp == "Mid" else (-0.05 if grp == "Stalk" else -0.35))
        else:
            d2_raw += 0.15 if grp == "Stalk" else (0.10 if grp == "Lead" else (0.05 if grp == "Mid" else 0.0))

        intraday = r["intraday_adj_breakdown"]
        d2_raw += _clamp((float(intraday["live_rail_adj"]) + float(intraday["live_pace_adj"])) * 0.35, -0.75, 0.75)
        d2_raw += _clamp(float(intraday["static_spatial"]) * 0.15, -0.30, 0.30)

        draw_no = int(r.get("draw") or 1)
        if surface == "Turf" and wind_kph >= 8.0:
            if wind_regime == "HEADWIND":
                d2_raw += 0.25 if grp == "Closer" else (0.10 if grp == "Mid" else (-0.25 if grp == "Lead" else 0.0))
            elif wind_regime == "TAILWIND":
                d2_raw += 0.25 if grp == "Lead" else (0.12 if grp == "Stalk" else (-0.20 if grp == "Closer" else 0.0))
            elif wind_regime == "CROSSWIND":
                d2_raw += 0.08 if 1 <= draw_no <= 4 else -0.08

        heavy_stayer_wet = (
            humidity_pct is not None
            and float(humidity_pct) >= 80.0
            and distance >= 1600
            and float(r.get("horse_weight") or 0) >= 1150.0
        )
        if heavy_stayer_wet:
            d2_raw -= 0.30

        anti_bias_excluded = (
            (draw_cliff["status"] == "INNER_DEAD" and 1 <= draw_no <= 3)
            or (draw_cliff["status"] == "OUTER_DEAD" and draw_no >= 9)
        )
        if anti_bias_excluded:
            d2_raw += float(draw_cliff["penalty_pts"])
        d2 = round(_clamp(d2_raw, 0.0, 3.0), 2)

        # D3: Trial / Trackwork / Gear / Conditional Body Weight
        d3_raw = 0.85
        bt_pos_str = str((r.get("advanced_profile") or {}).get("bt_pos") or "")
        bt_m = re.match(r"^(\d+)", bt_pos_str)
        if bt_m:
            bt_pos = int(bt_m.group(1))
            if bt_pos == 1:
                d3_raw += 0.42
            elif bt_pos == 2:
                d3_raw += 0.28
            elif bt_pos == 3:
                d3_raw += 0.18
            elif bt_pos <= 5:
                d3_raw += 0.08

        gear_str = str(r.get("gear") or "")
        if re.search(r"(B1|CP1|V1|BO1)", gear_str):
            d3_raw += 0.25
        elif re.search(r"(B2|CP2|V2)", gear_str):
            d3_raw += 0.12
        elif re.search(r"(B-|CP-|V-)", gear_str):
            d3_raw += 0.08

        days = int(r.get("days_since_last_run") or 0)
        if 14 <= days <= 35:
            d3_raw += 0.22
        elif 35 < days <= 60:
            d3_raw += 0.06
        elif days > 90:
            d3_raw -= 0.30
        elif days == 0:
            d3_raw -= 0.15

        last2_dd = len(positions) >= 2 and positions[-1] >= 10 and positions[-2] >= 10
        last_top4 = len(positions) >= 1 and positions[-1] <= 4
        bwd = float(r.get("body_weight_delta") or 0)
        weight_signal = "NORMAL"
        if bwd <= -20 and last2_dd:
            weight_signal = "HEALTH_DROP"
            d3_raw -= 0.55
        elif bwd <= -20 and last_top4:
            weight_signal = "TRIMMED_FIT"
            d3_raw += 0.12
        elif bwd >= 25:
            d3_raw -= 0.12

        vet = r.get("vet_summary") or {}
        if vet.get("epistaxis_prior"):
            d3_raw -= 0.45
        elif vet.get("ihr_within_180d"):
            d3_raw -= 0.25
        d3_raw += _clamp(float(r.get("drafting_incident_adj") or 0.0) * 0.15, -0.15, 0.25)
        d3 = round(_clamp(d3_raw, 0.0, 2.0), 2)

        # D4: Jockey/Trainer Combination & Causal Intraday O/E Form
        j_form = float(intraday.get("jockey_form_adj") or 0.0)
        t_form = float(intraday.get("trainer_form_adj") or 0.0)
        # Note: in backend evaluate_meeting, connection_surface_delta already had j_adj + t_adj added in runners_copy,
        # so subtract j_form + t_form to avoid double-counting and match worker/src/quantEngine.ts exactly!
        base_conn = float(r.get("connection_surface_delta") or 0.0) - j_form - t_form
        d4_base = 0.85 + _clamp(base_conn * 0.28, -0.35, 0.65)
        d4_form = _clamp((j_form + t_form) * 0.45, -0.55, 0.65)
        claim = int(r.get("claim_lbs") or 0)
        claim_bonus = 0.18 if claim >= 7 else (0.12 if claim >= 5 else (0.06 if claim >= 2 else 0.0))
        d4 = round(_clamp(d4_base + d4_form + claim_bonus, 0.0, 2.0), 2)

        # D5: Going + Distance / Surface Affinity
        orth_going = float(r["orthogonal_residuals"]["resid_going"])
        d5 = round(
            _clamp(
                0.50 + _clamp((float(r.get("resid_dist") or 0.0) + float(r.get("resid_surface") or 0.0) + orth_going) * 0.16, -0.45, 0.48),
                0.0,
                1.0,
            ),
            2,
        )

        # D6: Weight + Draw
        norm_draw = (draw_no - 1) / max(field_size - 1, 1)
        wt_adv = _clamp((med_wt - float(r.get("wt") or med_wt)) * 0.025, -0.22, 0.22)
        draw_adv = (norm_draw - 0.35) * 0.40 if is_straight else (0.48 - norm_draw) * 0.42
        d6 = round(_clamp(0.50 + wt_adv + draw_adv, 0.0, 1.0), 2)

        total_12 = round(d1 + d2 + d3 + d4 + d5 + d6, 2)
        qual_tier = "HIGH" if (total_12 >= 7.5 and d1 >= 1.5) else ("MEDIUM" if total_12 >= 5.5 else "LOW")

        ev_parts = [
            f"近績{d1:.1f}",
            f"步跑{d2:.1f}{'(斷層扣分)' if anti_bias_excluded else ''}",
            f"狀態{d3:.1f}{'(暴跌警)' if weight_signal == 'HEALTH_DROP' else ('(收身)' if weight_signal == 'TRIMMED_FIT' else '')}",
            f"騎練{d4:.1f}",
            f"地途{d5:.1f}",
            f"磅檔{d6:.1f}",
        ]
        if heavy_stayer_wet:
            ev_parts.append("高濕重磅長途")

        blind_items.append({
            "r": r,
            "dims": {
                "form_class": d1,
                "pace_track_weather": d2,
                "trial_gear_fitness": d3,
                "jockey_trainer": d4,
                "going_distance": d5,
                "weight_draw": d6,
            },
            "total_12": total_12,
            "qual_tier": qual_tier,
            "anti_bias_excluded": anti_bias_excluded,
            "weight_signal": weight_signal,
            "evidence_zh": " · ".join(ev_parts),
        })

    # Sort strictly by blind 6D score (NO odds!)
    blind_ordered = sorted(
        blind_items,
        key=lambda it: (
            -it["total_12"],
            -it["dims"]["form_class"],
            -it["dims"]["pace_track_weather"],
            int(it["r"]["horse_no"]),
        ),
    )
    blind_rank_by_no = {int(it["r"]["horse_no"]): idx + 1 for idx, it in enumerate(blind_ordered)}

    # === STAGE 2 (POST-REVEAL): NEVER MODIFIES dims / total_12 / blind_rank ===
    cls_str = f"{raw_race.get('class', '')} {raw_race.get('class_zh', '')}"
    strict_reasons: List[str] = []
    if surface == "AWT":
        strict_reasons.append("全天候泥地")
    if distance >= 1800:
        strict_reasons.append("長途 ≥1800m")
    if re.search(r"Class [12]|第一班|第二班|Group|分級", cls_str, re.IGNORECASE):
        strict_reasons.append("高班／分級賽")
    if re.search(r"Griffin|新馬|Restricted|條件限制", cls_str, re.IGNORECASE):
        strict_reasons.append("新馬／條件限制")
    is_strict = len(strict_reasons) > 0

    top1_score = blind_ordered[0]["total_12"] if blind_ordered else 0.0
    third_score = blind_ordered[2]["total_12"] if len(blind_ordered) > 2 else top1_score
    fourth_score = blind_ordered[3]["total_12"] if len(blind_ordered) > 3 else third_score
    margin_gap_1_3 = round(top1_score - third_score, 2)
    margin_gap_1_4 = round(top1_score - fourth_score, 2)
    margin_tier = "ADVANTAGE" if margin_gap_1_3 >= 1.5 else ("TIGHT" if margin_gap_1_4 <= 0.5 else "BALANCED")

    def _model_ev(u: Dict[str, Any]) -> float:
        return float(u.get("p_model") or 0.0) * max(float(u.get("tote_odds") or 0.0), 1.0)

    viable_val = [u for u in runners if float(u.get("p_model") or 0.0) >= 0.055 and 0.0 < float(u.get("tote_odds") or 0.0) <= 45.0]
    val_pool = viable_val if len(viable_val) >= 5 else runners
    value_top3_set = {
        int(u["horse_no"])
        for u in sorted(val_pool, key=lambda u: (_model_ev(u), float(u.get("p_model") or 0.0)), reverse=True)[:3]
    }

    exclude_pc = bool(config.get("exclude_purton_chadwick", False))
    top1 = blind_ordered[0] if blind_ordered else None
    opinion_banker_no: Optional[int] = None
    opinion_reason_zh: Optional[str] = None
    official_banker_no: Optional[int] = None

    def _passes_qual(it: Dict[str, Any]) -> bool:
        return it["qual_tier"] == "HIGH" if is_strict else it["qual_tier"] != "LOW"

    if top1:
        top1_odds = float(top1["r"].get("tote_odds") or 0.0)
        top1_pc = exclude_pc and _is_purton_or_chadwick(top1["r"])
        top1_overheat = 0.0 < top1_odds <= 3.0
        if top1_pc or top1["anti_bias_excluded"] or top1_overheat or not _passes_qual(top1):
            opinion_banker_no = int(top1["r"]["horse_no"])
            if top1_pc:
                opinion_reason_zh = "香港盤騎師限制（潘頓／蔡明紹）"
            elif top1["anti_bias_excluded"]:
                opinion_reason_zh = "逆當日檔位斷層（強制剔出膽位）"
            elif top1_overheat:
                opinion_reason_zh = f"獨贏 {top1_odds:.1f} 倍（≤3.0 過熱，唔作正式膽）"
            else:
                opinion_reason_zh = "嚴審賽事質素未過閘"

            for cand in blind_ordered[:4]:
                cno = int(cand["r"]["horse_no"])
                if cno == int(top1["r"]["horse_no"]):
                    continue
                if cand["anti_bias_excluded"]:
                    continue
                if exclude_pc and _is_purton_or_chadwick(cand["r"]):
                    continue
                if float(cand["r"].get("tote_odds") or 0.0) > 3.0 and _passes_qual(cand):
                    official_banker_no = cno
                    break
        else:
            official_banker_no = int(top1["r"]["horse_no"])

    primary_item = (
        next((it for it in blind_ordered if int(it["r"]["horse_no"]) == official_banker_no), None)
        or next((it for it in blind_ordered if int(it["r"]["horse_no"]) == opinion_banker_no), None)
        or top1
    )

    knife_cands = [
        it for it in blind_ordered[:5]
        if int(it["r"]["horse_no"]) not in (official_banker_no, opinion_banker_no) and it["qual_tier"] != "LOW"
    ]
    knife_fb = knife_cands if knife_cands else [
        it for it in blind_ordered[:5]
        if int(it["r"]["horse_no"]) != official_banker_no and it["qual_tier"] != "LOW"
    ]

    knife_no: Optional[int] = None
    knife_complementary = False
    if knife_fb and primary_item:
        p_front = _is_front_style(str(primary_item["r"].get("style_group") or "Mid"))

        def _knife_score(it: Dict[str, Any]) -> float:
            comp = _is_front_style(str(it["r"].get("style_group") or "Mid")) != p_front
            return it["total_12"] + (0.35 if comp else 0.0) - (1.5 if it["anti_bias_excluded"] else 0.0)

        best_k = max(knife_fb, key=_knife_score)
        knife_no = int(best_k["r"]["horse_no"])
        knife_complementary = _is_front_style(str(best_k["r"].get("style_group") or "Mid")) != p_front

    smart_place_nos: List[int] = []
    dual_resonance_nos: List[int] = []
    drift_by_no: Dict[int, bool] = {}
    mode = str(config.get("mode") or "Mode B")
    lock_win = ((raw_race.get("pre_race_lock") or {}).get("final_odds") or {}).get("win") or {}

    for it in blind_ordered:
        r = it["r"]
        hno = int(r["horse_no"])
        br = blind_rank_by_no.get(hno, 99)
        t_odds = float(r.get("tote_odds") or 0.0)
        p_odds = r.get("place_odds")
        smart_place = t_odds >= 6.0 and p_odds is not None and 0.0 < float(p_odds) <= 2.0
        ref_odds = float(lock_win.get(str(hno)) or r.get("t30_odds") or r.get("open_odds") or t_odds)
        late_drift_5 = mode != "Mode A" and ref_odds > 1.05 and (t_odds / ref_odds) > 1.0526
        dual_res = br <= 3 and hno in value_top3_set

        if smart_place:
            smart_place_nos.append(hno)
        if dual_res:
            dual_resonance_nos.append(hno)
        drift_by_no[hno] = late_drift_5

        if hno == official_banker_no:
            role = "OFFICIAL_BANKER"
        elif hno == opinion_banker_no:
            role = "OPINION_BANKER"
        elif hno == knife_no:
            role = "COMPLEMENTARY_KNIFE"
        elif smart_place:
            role = "SMART_PLACE_LEG"
        elif br <= 3:
            role = "FOCUS3"
        else:
            role = "NONE"

        r["six_d"] = {
            "dims": it["dims"],
            "total_12": it["total_12"],
            "blind_rank": br,
            "qual_tier": it["qual_tier"],
            "anti_bias_excluded": it["anti_bias_excluded"],
            "smart_place_flag": smart_place,
            "late_drift_5pct": late_drift_5,
            "dual_resonance": dual_res,
            "six_d_role": role,
            "weight_signal": it["weight_signal"],
            "evidence_zh": it["evidence_zh"],
        }

    stake_anchor = (
        next((it for it in blind_ordered if int(it["r"]["horse_no"]) == official_banker_no), None)
        or next((it for it in blind_ordered if int(it["r"]["horse_no"]) == knife_no), None)
    )
    anchor_odds = float(stake_anchor["r"].get("tote_odds") or 0.0) if stake_anchor else 0.0
    if margin_gap_1_3 >= 1.2 and anchor_odds >= 4.5:
        overlay_tier = "HIGH"
    elif (margin_gap_1_4 <= 0.8 and 3.1 <= anchor_odds <= 4.2) or (0.0 < anchor_odds <= 3.0):
        overlay_tier = "LOW"
    else:
        overlay_tier = "MEDIUM"

    banker_drift = official_banker_no is not None and bool(drift_by_no.get(official_banker_no))
    knife_drift = knife_no is not None and bool(drift_by_no.get(knife_no))
    drift_warning_zh: Optional[str] = None
    if banker_drift or knife_drift:
        names = []
        if banker_drift:
            names.append(f"正式膽 #{official_banker_no}")
        if knife_drift:
            names.append(f"刀 #{knife_no}")
        drift_warning_zh = f"{'、'.join(names)} 回飛 >5%（減注唔換馬）"

    if official_banker_no is None and knife_no is None:
        structure, suggested_stake = "PASS", 0
    elif margin_tier == "TIGHT" and overlay_tier == "LOW":
        structure, suggested_stake = "PASS", 0
    elif official_banker_no is not None and knife_no is not None:
        if margin_tier == "TIGHT":
            structure, suggested_stake = "knife", 20
        else:
            structure, suggested_stake = "knife+banker", 40
    elif official_banker_no is not None:
        structure, suggested_stake = "banker", 20
    else:
        structure, suggested_stake = "knife", 20

    if suggested_stake > 0 and (overlay_tier == "LOW" or banker_drift or knife_drift):
        suggested_stake = max(10, int(round((suggested_stake * 0.5) / 10.0) * 10))

    focus3_nos = [int(it["r"]["horse_no"]) for it in blind_ordered[:3]]
    focus3_winner_hit: Optional[bool] = None
    structure_hole_zh: Optional[str] = None
    off_top4 = (raw_race.get("official_result") or {}).get("top4") or []
    if off_top4:
        winner_no = int(off_top4[0])
        top3_set = {int(x) for x in off_top4[:3]}
        top4_set = {int(x) for x in off_top4[:4]}
        focus3_winner_hit = winner_no in focus3_nos
        banker_item = next((it for it in blind_ordered if int(it["r"]["horse_no"]) == official_banker_no), None)
        banker_hit = official_banker_no is not None and official_banker_no == winner_no
        knife_top3 = knife_no is not None and knife_no in top3_set
        opinion_top3 = opinion_banker_no is not None and opinion_banker_no in top3_set
        if not banker_hit and not knife_top3:
            if banker_item and banker_item["anti_bias_excluded"]:
                structure_hole_zh = "逆當日跑道偏差"
            elif opinion_top3 and knife_no is not None and knife_no not in top4_set:
                structure_hole_zh = "意見膽中／入但次選飛"
            elif margin_tier == "TIGHT" and suggested_stake >= 40:
                structure_hole_zh = "混戰場未縮注"
            elif official_banker_no is not None and official_banker_no in top3_set and knife_no is not None and knife_no not in top4_set:
                structure_hole_zh = "有膽冇腳"
            elif not focus3_winner_hit:
                structure_hole_zh = "Focus3 漏頭馬"

    return {
        "margin_gap_1_3": margin_gap_1_3,
        "margin_gap_1_4": margin_gap_1_4,
        "margin_tier": margin_tier,
        "overlay_tier": overlay_tier,
        "structure": structure,
        "suggested_stake_hkd": suggested_stake,
        "strict_gate_reasons_zh": strict_reasons,
        "official_banker_no": official_banker_no,
        "opinion_banker_no": opinion_banker_no,
        "opinion_reason_zh": opinion_reason_zh,
        "knife_no": knife_no,
        "knife_complementary": knife_complementary,
        "smart_place_nos": smart_place_nos,
        "dual_resonance_nos": dual_resonance_nos,
        "focus3_nos": focus3_nos,
        "drift_warning_zh": drift_warning_zh,
        "draw_cliff": draw_cliff,
        "focus3_winner_hit": focus3_winner_hit,
        "structure_hole_zh": structure_hole_zh,
    }


def evaluate_meeting(
    raw_meeting: Dict[str, Any],
    config: Dict[str, Any],
    custom_overlays: Optional[Dict[Tuple[int, int], Dict[str, float]]] = None,
    empirical_bias: Optional[Dict[str, Any]] = None,
    finished_results: Optional[List[Dict[str, Any]]] = None,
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
    meeting_intraday_form = (
        compute_intraday_form_summary(finished_results)
        if finished_results
        else raw_meeting.get("intraday_form")
    )

    evaluated_races: List[Dict[str, Any]] = []
    p_finals_by_race: Dict[int, List[float]] = {}
    qin_by_race: Dict[int, List[List[float]]] = {}
    for raw_race in raw_meeting["races"]:
        race_no = raw_race["race_no"]
        surface = raw_race["surface"]
        is_straight = (
            str(raw_race.get("venue") or raw_meeting.get("venue") or "").upper() == "ST"
            and surface == "Turf"
            and int(raw_race.get("distance") or 0) == 1000
        )
        track_bucket = "Turf_Straight" if is_straight else surface
        manual_bias = intraday_map.get(surface, {"theta_rail": 0.0, "theta_pace": 0.0})
        emp_surf = (
            ((empirical_bias or {}).get("Turf_Straight") or (empirical_bias or {}).get("Turf") or {})
            if is_straight
            else ((empirical_bias or {}).get(surface) or {})
        )
        bias = {
            "theta_rail": round(_clamp(float(manual_bias.get("theta_rail", 0.0)) + float(emp_surf.get("theta_rail", 0.0)), -1.0, 1.0), 3),
            "theta_pace": round(_clamp(float(manual_bias.get("theta_pace", 0.0)) + float(emp_surf.get("theta_pace", 0.0)), -1.0, 1.0), 3),
        }
        race_form = compute_intraday_form_summary(finished_results, before_race_no=race_no) if finished_results else None
        draw_cliff = detect_draw_cliff(finished_results, race_no, track_bucket)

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
            if race_form:
                j_adj = float((race_form["jockeys"].get(str(rc.get("jockey_zh") or "").strip()) or {}).get("form_pts", 0.0))
                t_adj = float((race_form["trainers"].get(str(rc.get("trainer_zh") or "").strip()) or {}).get("form_pts", 0.0))
                rc["connection_surface_delta"] = round(float(rc.get("connection_surface_delta", 0.0)) + j_adj + t_adj, 2)
                rc["_j_form_adj"] = j_adj
                rc["_t_form_adj"] = t_adj
            rc["_track_bucket"] = track_bucket
            runners_copy.append(rc)

        overseas_coverage = sum(1 for r in runners_copy if r.get("aus_odds")) / max(len(runners_copy), 1)
        weights = compute_dynamic_weights(raw_race, mode, overseas_coverage)

        stage1_runners = score_stage1(runners_copy, raw_race, bias)
        for sr in stage1_runners:
            sr["intraday_adj_breakdown"]["jockey_form_adj"] = round(float(sr.pop("_j_form_adj", 0.0)), 2)
            sr["intraday_adj_breakdown"]["trainer_form_adj"] = round(float(sr.pop("_t_form_adj", 0.0)), 2)
            sr["intraday_adj_breakdown"]["track_bucket"] = str(sr.pop("_track_bucket", track_bucket))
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
        p_finals_by_race[race_no] = p_final_vec
        qin_by_race[race_no] = stern_final["qin_prob"]

        for idx, r in enumerate(stage2_runners):
            r["p_top2"] = stern_final["p_top2"][idx]
            r["p_top3"] = stern_final["p_top3"][idx]
            r["p_place"] = stern_final["p_top3"][idx]
            po = r.get("place_odds")
            r["place_ev"] = round(stern_final["p_top3"][idx] * float(po), 4) if (po is not None and float(po) > 0) else None

        matrices = _build_exotic_matrices(stage2_runners, stern_final, stern_public, raw_race)
        strategy = select_strategy_and_optimize_portfolio(raw_race, stage2_runners, matrices, config)
        six_d_summary = _evaluate_race_six_d(
            stage2_runners,
            raw_race,
            raw_meeting.get("telemetry") or {},
            is_straight,
            draw_cliff,
            config,
        )

        ranked_p = sorted(enumerate(stage2_runners), key=lambda pair: p_final_vec[pair[0]], reverse=True)
        b_idx, banker_r = ranked_p[0]
        leg_scored = sorted(
            [
                (idx, r, p_final_vec[idx] * (1.0 + 0.12 * _clamp(r["expected_value"] - 1.0, -0.25, 0.35)))
                for idx, r in enumerate(stage2_runners)
                if r["horse_no"] != banker_r["horse_no"]
            ],
            key=lambda x: x[2],
            reverse=True,
        )[: min(4, max(0, len(stage2_runners) - 1))]
        race_deployment = {
            "banker_no": banker_r["horse_no"],
            "leg_nos": [x[1]["horse_no"] for x in leg_scored],
            "value_banker_no": (
                strategy["value_anchor"]["horse_no"]
                if strategy.get("fade_favorite") and strategy.get("value_anchor")
                else None
            ),
            "pools": _compute_pool_stats(p_final_vec, stern_final, matrices, b_idx, [x[0] for x in leg_scored]),
        }

        hist_count = sum(1 for r in stage2_runners if r.get("style_source") == "HKJC_HISTORY")
        if hist_count >= max(3, (len(stage2_runners) + 1) // 2):
            front_cnt = sum(
                1.0 if r.get("style_group") == "Lead" else (0.5 if r.get("style_group") == "Stalk" else 0.0)
                for r in stage2_runners
            )
            if front_cnt <= 2.2:
                pace_en, pace_zh = "Measured Pace: Slow (Few Leaders)", "實測步速：慢步速（前領稀少）"
            elif front_cnt >= 4.2:
                pace_en, pace_zh = "Measured Pace: Fast (Hot Early Speed)", "實測步速：偏快步速（前段競爭烈）"
            else:
                pace_en, pace_zh = "Measured Pace: Normal", "實測步速：正常步速"
        else:
            pace_en, pace_zh = raw_race["pace_regime"], raw_race["pace_regime_zh"]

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
            "pace_regime": pace_en,
            "pace_regime_zh": pace_zh,
            "straight_m": raw_race["straight_m"],
            "track_width_m": raw_race["track_width_m"],
            "pool_investments": raw_race.get("pool_investments") or {},
            "odds_last_update": raw_race.get("odds_last_update"),
            "race_status": raw_race.get("race_status", "UPCOMING"),
            "minutes_to_post": raw_race.get("minutes_to_post"),
            "pre_race_lock": raw_race.get("pre_race_lock"),
            "official_result": raw_race.get("official_result"),
            "result_evaluation": raw_race.get("result_evaluation"),
            "restored_from_archive": bool(raw_race.get("restored_from_archive", False)),
            "weights": weights,
            "intraday_bias": bias,
            "hkausdiff": hkausdiff,
            "strategy": strategy,
            "runners": stage2_runners,
            "exotic_matrix": matrices,
            "deployment": race_deployment,
            "six_d_summary": six_d_summary,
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

    # Full-meeting multi-race deployment (Six Up, Triple Trio, Double Trio, Treble, Doubles, Value Watchlist)
    race_map = {r["race_no"]: r for r in evaluated_races}
    all_rnos = sorted(race_map.keys())
    nr = len(all_rnos)
    raw_sched = raw_meeting.get("pool_schedule") or {}
    six_up_nos = [x for x in (raw_sched.get("six_up") or (all_rnos[-6:] if nr >= 6 else list(all_rnos))) if x in race_map]
    tt_nos = [
        x
        for x in (
            raw_sched.get("triple_trio")
            or ([5, 6, 7] if nr >= 11 else ([4, 5, 6] if nr >= 8 else all_rnos[-3:]))
        )
        if x in race_map
    ]
    dt_pairs = [
        [x for x in p if x in race_map]
        for p in (
            raw_sched.get("double_trio")
            or ([[all_rnos[1 + i * 2], all_rnos[2 + i * 2]] for i in range((nr - 2) // 2)] if nr >= 6 else ([all_rnos[-2:]] if nr >= 2 else []))
        )
    ]
    dt_pairs = [p for p in dt_pairs if len(p) == 2]
    tbl_sets = [
        [x for x in p if x in race_map]
        for p in (
            raw_sched.get("treble")
            or ([all_rnos[2:5], all_rnos[-3:]] if nr >= 9 else ([all_rnos[-3:]] if nr >= 3 else []))
        )
    ]
    tbl_sets = [p for p in tbl_sets if len(p) == 3]
    dbl_pairs = [[all_rnos[i], all_rnos[i + 1]] for i in range(max(0, nr - 1))]

    def _to_pick(u: Dict[str, Any]) -> Dict[str, Any]:
        return {
            "horse_no": u["horse_no"],
            "horse_name": u["horse_name"],
            "horse_name_zh": u["horse_name_zh"],
            "tote_odds": u["tote_odds"],
            "place_odds": u.get("place_odds"),
            "p_final": u["p_final"],
            "p_top2": u["p_top2"],
            "p_top3": u["p_top3"],
            "expected_value": u["expected_value"],
            "is_faded_fav": "FADED_FAV" in (u.get("tags") or []),
            "draw": u["draw"],
            "six_d_total": (u.get("six_d") or {}).get("total_12"),
        }

    six_up_legs = []
    compact_combos = 1
    compact_hit = 1.0
    std_combos = 1
    std_hit = 1.0
    six_d_combos = 1
    six_d_hit = 1.0
    for idx, no in enumerate(six_up_nos):
        race = race_map[no]
        by_top2 = sorted(race["runners"], key=lambda u: u["p_top2"], reverse=True)
        b = by_top2[0]
        bk = by_top2[1] if len(by_top2) > 1 else by_top2[0]
        dark_cands = [u for u in race["runners"] if u["horse_no"] not in (b["horse_no"], bk["horse_no"]) and u["p_top2"] >= 0.12]
        dh = max(dark_cands, key=lambda u: u["expected_value"], default=(by_top2[2] if len(by_top2) > 2 else None))
        b_i = next(i for i, u in enumerate(race["runners"]) if u["horse_no"] == b["horse_no"])
        k_i = next(i for i, u in enumerate(race["runners"]) if u["horse_no"] == bk["horse_no"])
        overlap = qin_by_race[no][b_i][k_i] if b_i != k_i else 0.0
        pair_hit = b["p_top2"] if b["horse_no"] == bk["horse_no"] else _clamp(b["p_top2"] + bk["p_top2"] - overlap, 0.0, 1.0)
        is_single = b["p_top2"] >= 0.44
        cpicks = [b["horse_no"]] if (is_single or b["horse_no"] == bk["horse_no"]) else [b["horse_no"], bk["horse_no"]]
        chit = b["p_top2"] if len(cpicks) == 1 else pair_hit
        std_combos *= 1 if b["horse_no"] == bk["horse_no"] else 2
        std_hit *= pair_hit

        by_six_d = sorted(
            race["runners"],
            key=lambda u: (
                -float((u.get("six_d") or {}).get("total_12") or 0.0),
                int((u.get("six_d") or {}).get("blind_rank") or 99),
            ),
        )
        sd1 = by_six_d[0]
        sd2 = by_six_d[1] if len(by_six_d) > 1 else sd1
        sd1_i = next(i for i, u in enumerate(race["runners"]) if u["horse_no"] == sd1["horse_no"])
        sd2_i = next(i for i, u in enumerate(race["runners"]) if u["horse_no"] == sd2["horse_no"])
        sd_overlap = qin_by_race[no][sd1_i][sd2_i] if sd1_i != sd2_i else 0.0
        sd_pair_hit = sd1["p_top2"] if sd1["horse_no"] == sd2["horse_no"] else _clamp(sd1["p_top2"] + sd2["p_top2"] - sd_overlap, 0.0, 1.0)
        six_d_combos *= 1 if sd1["horse_no"] == sd2["horse_no"] else 2
        six_d_hit *= sd_pair_hit

        six_up_legs.append({
            "leg_no": idx + 1, "race_no": no, "race_name_zh": race["race_name_zh"], "race_name": race["race_name"],
            "distance": race["distance"], "surface": race["surface"], "rail_config": race["rail_config"], "post_time_hkt": race["post_time_hkt"],
            "banker": _to_pick(b), "backup": _to_pick(bk), "dark_horse": _to_pick(dh) if dh else None,
            "pair_top2_prob": round(pair_hit, 4), "compact_pick_nos": cpicks, "compact_hit_prob": round(chit, 4),
            "six_d_pair": [_to_pick(sd1), _to_pick(sd2)],
            "six_d_pair_top2_prob": round(sd_pair_hit, 4),
        })

    if sum(1 for leg in six_up_legs if len(leg["compact_pick_nos"]) == 1) < 2 and len(six_up_legs) >= 4:
        for leg in sorted(six_up_legs, key=lambda l: l["banker"]["p_top2"], reverse=True)[:2]:
            leg["compact_pick_nos"] = [leg["banker"]["horse_no"]]
            leg["compact_hit_prob"] = round(leg["banker"]["p_top2"], 4)

    for leg in six_up_legs:
        compact_combos *= len(leg["compact_pick_nos"])
        compact_hit *= leg["compact_hit_prob"]

    def _build_trio_leg(no: int, leg_no: Optional[int] = None) -> Dict[str, Any]:
        race = race_map[no]
        by_top3 = sorted(race["runners"], key=lambda u: u["p_top3"], reverse=True)
        b = by_top3[0]
        lrs = list(by_top3[1 : min(5, len(by_top3))])
        draw_cliff = (race.get("six_d_summary") or {}).get("draw_cliff") or {"status": "NONE"}
        theta_rail = float((race.get("intraday_bias") or {}).get("theta_rail") or 0.0)
        anti_stack_note_zh: Optional[str] = None

        if lrs:
            def _promote_leg(cand: Dict[str, Any]) -> None:
                nonlocal lrs
                filtered = [lr for lr in lrs if lr["horse_no"] != cand["horse_no"]]
                lrs = ([cand] + filtered)[: min(4, max(0, len(by_top3) - 1))]

            if (theta_rail <= -0.15 or draw_cliff.get("status") == "INNER_DEAD") and int(b["draw"]) <= 4 and int(lrs[0]["draw"]) <= 4:
                mid_outer = next((u for u in by_top3 if u["horse_no"] != b["horse_no"] and int(u["draw"]) >= 5), None)
                if mid_outer:
                    _promote_leg(mid_outer)
                    anti_stack_note_zh = "外檔偏差防疊：雙膽已納入中／外檔實力馬"
            elif theta_rail < 0.25 and 1 <= int(b["draw"]) <= 2 and 1 <= int(lrs[0]["draw"]) <= 2:
                non_inner = next((u for u in by_top3 if u["horse_no"] != b["horse_no"] and int(u["draw"]) >= 4), None)
                if non_inner:
                    _promote_leg(non_inner)
                    anti_stack_note_zh = "防疊檔：未確認極利內欄，已避免 1–2 檔同作雙膽"

        smart_cands = sorted(
            [u for u in race["runners"] if (u.get("six_d") or {}).get("smart_place_flag")],
            key=lambda u: float((u.get("six_d") or {}).get("total_12") or 0.0),
            reverse=True,
        )
        selected_set = {b["horse_no"]} | {lr["horse_no"] for lr in lrs}
        smart_place_included = any(sc["horse_no"] in selected_set for sc in smart_cands)
        if not smart_place_included and smart_cands and len(lrs) >= 4:
            lrs = lrs[:-1] + [smart_cands[0]]
            smart_place_included = True

        b_i = next(i for i, u in enumerate(race["runners"]) if u["horse_no"] == b["horse_no"])
        l_is = [next(i for i, u in enumerate(race["runners"]) if u["horse_no"] == lr["horse_no"]) for lr in lrs]
        lhit = _calc_trio_hit_prob(p_finals_by_race[no], b_i, l_is) if len(l_is) >= 2 else 0.0
        lcombos = (len(l_is) * (len(l_is) - 1)) // 2 if len(l_is) >= 2 else 0
        out = {
            "race_no": no, "race_name_zh": race["race_name_zh"], "race_name": race["race_name"],
            "class_zh": race["class_zh"], "class": race["class"], "distance": race["distance"],
            "surface": race["surface"], "rail_config": race["rail_config"], "post_time_hkt": race["post_time_hkt"],
            "banker": _to_pick(b), "legs": [_to_pick(x) for x in lrs], "combos": lcombos, "trio_hit_prob": round(lhit, 4),
            "anti_stack_note_zh": anti_stack_note_zh,
            "smart_place_included": smart_place_included,
        }
        if leg_no is not None:
            out["leg_no"] = leg_no
        return out

    tt_legs = [_build_trio_leg(no, i + 1) for i, no in enumerate(tt_nos)]
    tt_combos = 1
    tt_hit = 1.0
    for l in tt_legs:
        tt_combos *= max(1, l["combos"])
        tt_hit *= l["trio_hit_prob"]

    dt_items = []
    for idx, pair in enumerate(dt_pairs):
        legs = [_build_trio_leg(no) for no in pair]
        combos = max(1, legs[0]["combos"]) * max(1, legs[1]["combos"])
        jhit = legs[0]["trio_hit_prob"] * legs[1]["trio_hit_prob"]
        dt_items.append({"pool_no": idx + 1, "races": pair, "legs": legs, "combos": combos, "cost_10_hkd": combos * 10, "flexi_unit_hkd": 3, "flexi_total_hkd": max(100, combos * 3), "joint_hit_prob": round(jhit, 4), "is_top_pick": False})
    if dt_items:
        max(dt_items, key=lambda x: x["joint_hit_prob"])["is_top_pick"] = True

    def _build_win_leg(no: int) -> Dict[str, Any]:
        race = race_map[no]
        top2 = sorted(race["runners"], key=lambda u: u["p_final"], reverse=True)[:2]
        return {"race_no": no, "race_name_zh": race["race_name_zh"], "distance": race["distance"], "surface": race["surface"], "picks": [_to_pick(x) for x in top2], "combined_win_prob": round(_clamp(sum(x["p_final"] for x in top2), 0, 1), 4)}

    treble_items = []
    for idx, tri in enumerate(tbl_sets):
        legs = [_build_win_leg(no) for no in tri]
        combos = 1
        jw = 1.0
        for l in legs:
            combos *= len(l["picks"])
            jw *= l["combined_win_prob"]
        treble_items.append({"pool_no": idx + 1, "races": tri, "legs": legs, "combos": combos, "cost_10_hkd": combos * 10, "joint_win_prob": round(jw, 4)})

    all_dbl = []
    for pair in dbl_pairs:
        legs = [_build_win_leg(no) for no in pair]
        combos = len(legs[0]["picks"]) * len(legs[1]["picks"])
        jw = legs[0]["combined_win_prob"] * legs[1]["combined_win_prob"]
        all_dbl.append({"races": pair, "legs": legs, "combos": combos, "cost_10_hkd": combos * 10, "joint_win_prob": round(jw, 4), "is_final_double": bool(all_rnos and pair[1] == all_rnos[-1])})
    top_dbl = sorted(all_dbl, key=lambda x: x["joint_win_prob"], reverse=True)[:3]
    final_dbl = next((d for d in all_dbl if d["is_final_double"]), None)
    if final_dbl and not any(d["races"] == final_dbl["races"] for d in top_dbl):
        top_dbl.append(final_dbl)
    top_dbl.sort(key=lambda x: x["races"][0])

    watchlist = []
    for race in evaluated_races:
        mx = race["exotic_matrix"]
        for i, u in enumerate(race["runners"]):
            best_qpl_ev = None
            best_qpl_odds = None
            best_partner = None
            for j in range(len(race["runners"])):
                if i == j:
                    continue
                ev = mx["live_qpl_ev"][i][j]
                if ev is not None and (best_qpl_ev is None or ev > best_qpl_ev):
                    best_qpl_ev = ev
                    best_qpl_odds = mx["live_qpl_odds"][i][j]
                    best_partner = mx["horse_nos"][j]
            bev = max(u["expected_value"], u.get("place_ev") or 0.0)
            watchlist.append({
                "race_no": race["race_no"], "horse_no": u["horse_no"], "horse_name": u["horse_name"], "horse_name_zh": u["horse_name_zh"],
                "tote_odds": u["tote_odds"], "place_odds": u.get("place_odds"), "p_final": u["p_final"], "p_place": u["p_place"],
                "ih_index_v1": u["ih_index_v1"], "win_ev": u["expected_value"], "place_ev": u.get("place_ev"),
                "best_qpl_partner_no": best_partner, "best_qpl_odds": best_qpl_odds, "best_qpl_ev": best_qpl_ev,
                "best_ev": round(bev, 4), "verdict": "PLAY" if bev >= min_ev else "WATCH",
            })
    watchlist.sort(key=lambda x: x["best_ev"], reverse=True)
    compact_unit = 2 if compact_combos >= 50 else 10
    std_flexi = max(100, std_combos * 2)
    six_d_flexi = max(100, six_d_combos * 2)

    return {
        "engine_version": "TurfEdge Quant v5.0 (Dual Engine: 6D Blind 12pt + Value Dark-Horse + Edge Resilience)",
        "data_mode": raw_meeting.get("data_mode", "OFFLINE_SEED"),
        "meeting_date": raw_meeting["meeting_date"],
        "venue": raw_meeting["venue"],
        "venue_zh": raw_meeting["venue_zh"],
        "rail_summary": raw_meeting["rail_summary"],
        "advanced_coverage": raw_meeting.get("advanced_coverage"),
        "empirical_bias": empirical_bias if empirical_bias is not None else raw_meeting.get("empirical_bias"),
        "intraday_form": meeting_intraday_form,
        "telemetry": raw_meeting["telemetry"],
        "config": {
            "mode": mode,
            "bankroll_hkd": bankroll,
            "daily_cap_hkd": daily_cap,
            "kelly_fraction_mult": float(config.get("kelly_fraction_mult", 0.25)),
            "rebate_active": rebate_active,
            "min_ev": min_ev,
            "exclude_purton_chadwick": bool(config.get("exclude_purton_chadwick", False)),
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
        "meeting_deployment": {
            "schedule_source": raw_sched.get("source", "DERIVED"),
            "six_up": {
                "races": six_up_nos, "legs": six_up_legs,
                "compact": {"combos": compact_combos, "cost_10_hkd": compact_combos * 10, "flexi_unit_hkd": compact_unit, "flexi_total_hkd": compact_combos * compact_unit, "joint_hit_prob": round(compact_hit, 5)},
                "standard_2x6": {"combos": std_combos, "cost_10_hkd": std_combos * 10, "flexi_unit_hkd": round(std_flexi / max(std_combos, 1), 2), "flexi_total_hkd": std_flexi, "joint_hit_prob": round(std_hit, 5)},
                "six_d_2x6": {"combos": six_d_combos, "cost_10_hkd": six_d_combos * 10, "flexi_unit_hkd": round(six_d_flexi / max(six_d_combos, 1), 2), "flexi_total_hkd": six_d_flexi, "joint_hit_prob": round(six_d_hit, 5)},
            },
            "triple_trio": {"races": tt_nos, "legs": tt_legs, "total_combos": tt_combos, "cost_10_hkd": tt_combos * 10, "flexi_unit_hkd": 2, "flexi_total_hkd": max(100, tt_combos * 2), "joint_hit_prob": round(tt_hit, 6)},
            "double_trio": dt_items,
            "treble": treble_items,
            "doubles": top_dbl,
            "value_watchlist": watchlist[:10],
        },
        "source_status": raw_meeting["source_status"],
        "races": evaluated_races,
    }
