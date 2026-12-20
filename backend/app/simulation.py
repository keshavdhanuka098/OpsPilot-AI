"""Counterfactual recovery simulation: independent graph snapshot -> apply action -> re-propagate -> measure."""
from __future__ import annotations

import math
import time

from .catalog import SERVICES
from .effects import apply_effect, touched_services
from .graph import DEGRADED, EstateGraph, level_of
from .util import clamp, r1


def _risk(c: dict, touched: list[str], unverified: int) -> tuple[float, str]:
    rev = {"full": 0, "partial": 8, "none": 20}[c["reversibility"]]
    score = c["base_risk"] + 12 * unverified + 6 * max(0, len(touched) - 1) + rev + (0 if c["rollback"] else 10)
    parts = [f"base {c['base_risk']}"]
    if unverified:
        parts.append(f"+{12 * unverified} unverified precondition{'s' if unverified > 1 else ''}")
    if len(touched) > 1:
        parts.append(f"+{6 * (len(touched) - 1)} touches {len(touched)} services")
    if rev:
        parts.append(f"+{rev} reversibility {c['reversibility']}")
    if not c["rollback"]:
        parts.append("+10 no rollback")
    return min(100.0, float(score)), "; ".join(parts)


def simulate_strategy(model: EstateGraph, c: dict, ctx: dict, meta: dict, efficacy: dict | None = None) -> dict:
    t0 = time.perf_counter()
    alert = ctx["alert_service"]
    snap = model.snapshot()  # independent copy: the live model is never touched
    before_states, before_stress, before_impact = model.states(), model.stress(), model.impact()
    action = {"kind": c["kind"], "target": c["target"], "params": c["params"]}
    notes = apply_effect(snap, action, efficacy)
    after_states, after_stress, after_impact = snap.states(), snap.stress(), snap.impact()
    residual = 100.0 * after_impact / before_impact if before_impact > 1e-9 else 0.0
    remaining = [n for n, s in after_states.items() if s in ("degraded", "critical")]
    touched = touched_services(model, action)
    unverified = [t for t, ok in c["pre"] if not ok]
    risk_score, risk_note = _risk(c, touched, len(unverified))
    biz_after = snap.business_impact()["score"]
    side_cost = sum(cost for _, cost in c["side"])
    biz_score = min(100.0, biz_after + side_cost)
    hops = max(1, len(model.best_path(ctx["root"], alert)) - 1) if ctx.get("root") else 1
    est = c["est"] + hops
    recovers = after_states.get(alert) == "healthy"

    # trajectory of the alerting service's error rate over a 30-minute horizon
    healthy_err = SERVICES[alert]["healthy"]["errorRate"]
    obs_err = (model.g.nodes[alert].get("observed_err")) or meta["alert_error_rate"]
    s0, s1 = before_stress[alert] or 0.0, after_stress[alert] or 0.0
    tau = max(1.0, est / 3)
    transient = c["kind"] in ("restart_service",)
    traj, rebound_to = [], None
    for i in range(16):
        m = i * 2
        if transient:
            s = s0 if m < est else s1 + (0.4 * s0 - s1) * math.exp(-(m - est) / 7.0)
        else:
            s = s1 + (s0 - s1) * math.exp(-m / tau)
        e = healthy_err + (obs_err - healthy_err) * (s / s0) if s0 > 1e-9 else healthy_err
        traj.append({"minute": m, "errorRate": r1(e)})
    if transient and s1 > 0.4 * s0 + 0.05:
        rebound_to = traj[-1]["errorRate"]

    # model confidence: what we know about the world, not a hand-set number
    conf = 0.92 - 0.07 * len(meta["unknown_services"]) - min(0.2, 0.10 * len(unverified)) - 0.05 * meta["fallback_sources"]
    if meta["unexplained"]:
        conf -= 0.10
    conf = min(conf, 0.5 + 0.5 * ctx["hypothesis_confidence"])
    conf = round(clamp(conf, 0.30, 0.95), 2)

    risks = [f"Unverified precondition: {t}" for t in unverified] + [f"Side effect: {t}" for t, _ in c["side"]]
    if rebound_to is not None:
        risks.insert(0, f"Error rate is predicted to rebound to {rebound_to}% because the cause is still active.")
    if not recovers:
        risks.insert(0, f"{SERVICES[alert]['name']} is predicted to stay {after_states.get(alert)} after this action.")
    if meta["unknown_services"]:
        risks.append("Not modelled (no telemetry): " + ", ".join(SERVICES[s]["name"] for s in meta["unknown_services"]) + ".")
    assumptions = [
        "Propagation gains were calibrated on the observed state; the model reproduces it exactly before any action.",
        "Action efficacy uses catalogue defaults, not measurements from this estate.",
        "Evidence-based attribution: " + (SERVICES[ctx["root"]]["name"] + f" is the leading hypothesis ({round(ctx['hypothesis_confidence'] * 100)}% confidence)." if ctx.get("root") else "no root cause identified."),
    ] + [f"Assumed true (unverified): {t}" for t in unverified]
    details = notes + [
        f"Replayed on an independent copy of the dependency graph ({len(model.g)} services, {model.g.number_of_edges()} edges).",
        f"Business-weighted impact {r1(before_impact)} → {r1(after_impact)} (residual {r1(residual)}% of the current incident).",
        f"{SERVICES[alert]['name']} stress {round(s0, 2)} → {round(s1, 2)}; predicted state {after_states.get(alert)}.",
        "This simulation changed nothing. Results are predictions from a model, not measurements.",
    ]
    return {
        "afterStates": after_states, "residualBlastPct": round(residual), "remainingBlastServices": remaining, "recovers": recovers,
        "predictedRecoveryMin": est, "trajectory": traj, "risks": risks, "assumptions": assumptions, "details": details,
        "modelConfidence": conf, "operationalRisk": {"level": level_of(risk_score), "score": round(risk_score), "note": risk_note},
        "businessImpact": {"level": level_of(biz_score), "score": round(biz_score),
                           "note": ("; ".join(t for t, _ in c["side"]) or "No notable side effects") + f". Residual service impact {round(biz_after)}/100."},
        "durationMs": max(1, round((time.perf_counter() - t0) * 1000)),
    }


def rank(items: list[dict]) -> tuple[list[dict], str]:
    """Order strategies and explain the recommendation. `items` carry strategy fields + `blocked`."""
    def score(i: dict) -> float:
        rev = {"full": 1.0, "partial": 0.5, "none": 0.0}[i["reversibility"]]
        return (0.45 * (1 - i["remainingBlastPct"] / 100) + 0.20 * (1 - i["operationalRisk"]["score"] / 100)
                + 0.15 * (1 - i["businessImpact"]["score"] / 100) + 0.10 * rev + 0.10 * i["modelConfidence"])

    for i in items:
        i["score"] = round(score(i), 3)
    eligible = [i for i in items if not i["blocked"] and i["recovers"] and i["remainingBlastPct"] <= 50]
    eligible.sort(key=lambda i: -i["score"])
    items.sort(key=lambda i: (i["blocked"], -i["score"]))
    if not eligible:
        return items, ("No strategy is predicted to recover the service within safe limits, so nothing is recommended. A human should decide how to proceed.")
    top = eligible[0]
    top["recommended"] = True
    why = [f"“{top['name']}” scores {top['score']}: predicted residual impact {top['remainingBlastPct']}%, operational risk {top['operationalRisk']['level']} "
           f"({top['operationalRisk']['score']}), reversibility {top['reversibility']}."]
    if len(eligible) > 1:
        nxt = eligible[1]
        why.append(f"Next best “{nxt['name']}” scores {nxt['score']} (residual {nxt['remainingBlastPct']}%, risk {nxt['operationalRisk']['level']}, reversibility {nxt['reversibility']}).")
    worse = [i for i in items if i is not top and not i["blocked"] and not i["recovers"]]
    if worse:
        why.append("Not recommended because they are not predicted to recover the service: " + ", ".join(f"“{i['name']}”" for i in worse) + ".")
    blocked = [i for i in items if i["blocked"]]
    if blocked:
        why.append("Blocked by policy: " + ", ".join(f"“{i['name']}”" for i in blocked) + ".")
    why.append("Predictions come from a model calibrated on current telemetry; the recommendation still requires human approval.")
    return items, " ".join(why)
