"""Predictive Recovery Intelligence: a deterministic consequence, cascade and trade-off analysis for recovery strategies.

It EXTENDS the existing recovery simulator instead of replacing it. Everything numeric is computed here, in plain
Python and NetworkX, from the incident's fitted ``EstateGraph`` and the candidate strategies the platform already
generated and policy-checked:

* the *expected* scenario is exactly ``app.simulation.simulate_strategy`` (same numbers the Recovery page already shows);
* *best* and *worst* re-run that same simulator with documented perturbations (efficacy, edge gains, timing);
* the action's footprint (immediate and secondary consequences, cascades, problem transfer) is read off the graph.

No LLM is imported or called here. A language model may only narrate the finished result (see
``llm.explain_comparison``) and cannot change any number, score or ranking. Same input gives byte-identical output.

EVERY figure is a SIMULATED ESTIMATE from a model with documented assumptions (``ASSUMPTIONS``), never a guaranteed outcome.
Nothing is executed.
"""
from __future__ import annotations

import hashlib
import json
import math
import statistics

import networkx as nx

from app.catalog import SERVICES
from app.effects import DEFAULT_EFFICACY, SHED_FRACTION, apply_effect
from app.graph import DEGRADED, EstateGraph, level_of, state_of
from app.simulation import simulate_strategy
from app.util import clamp

ENGINE_VERSION = "predictive-1.0"
DISCLAIMER = ("Simulated estimates, not guaranteed outcomes. Every figure comes from a model of this estate calibrated on current telemetry, "
              "with the assumptions listed below. Nothing was executed and nothing is claimed to have recovered.")

SCENARIOS = ("best", "expected", "worst")
HORIZON_MIN = 30

# ---- scenario definitions (ASSUMPTIONS; see ASSUMPTIONS below). Expected == the existing simulator, unchanged.
GAP_CLOSED = 0.5            # best case: the action closes half of the remaining gap to full efficacy
WORST_EFFICACY = 0.5        # worst case: the action achieves half of its catalogue efficacy
GAIN = {"best": 0.90, "expected": 1.0, "worst": 1.15}   # multiplier on calibrated edge gains (worst capped at the catalogue maximum)
TIME = {"best": (0.75, 0), "expected": (1.0, 0), "worst": (1.6, 3)}   # (multiplier on estimated minutes, + minutes per unverified precondition)
WORST_SCALE_FACTOR = 1.25   # worst case for a capacity action whose headroom is unverified

# ---- action footprint (ASSUMPTIONS)
TRANSIENT = {"restart_service": 0.60, "scale_resource": 0.30}   # stress added to a restarted service while it restarts
DEFER_M = 0.35              # share of the problem treated as moved in time when a service is suspended and its work deferred
CAUSE_M = 0.50              # share treated as 'masked, not removed' while the root fault stays active
SIDE_DOMAIN_MIN = 20        # catalogue side effects at or above this cost are treated as risk moved to another domain
MOVE = 0.05                 # stress change counted as real
CASCADE_DELTA = 0.10        # extra stress on a service that counts as a cascade
TRANSFER_DETECT = 25        # transfer severity (0-100) at or above this is flagged as the problem being moved

WEIGHTS = dict(effectiveness=0.30, safety=0.30, impact=0.25, reversibility=0.15)
PROFILES = {
    "balanced": WEIGHTS,
    "safety_first": dict(effectiveness=0.20, safety=0.50, impact=0.20, reversibility=0.10),
    "effectiveness_first": dict(effectiveness=0.50, safety=0.20, impact=0.20, reversibility=0.10),
    "impact_first": dict(effectiveness=0.20, safety=0.20, impact=0.50, reversibility=0.10),
    "reversibility_first": dict(effectiveness=0.20, safety=0.20, impact=0.20, reversibility=0.40),
}
REV_SCORE = {"full": 100, "partial": 55, "none": 10}

ASSUMPTIONS = [
    f"Expected case = the existing recovery simulator, unchanged. Best case closes {round(GAP_CLOSED * 100)}% of the gap to full action efficacy, lowers calibrated propagation gains by "
    f"{round((1 - GAIN['best']) * 100)}% and shortens estimated time by {round((1 - TIME['best'][0]) * 100)}%.",
    f"Worst case keeps {round(WORST_EFFICACY * 100)}% of the catalogue efficacy, raises propagation gains by {round((GAIN['worst'] - 1) * 100)}% (never above the catalogue maximum), "
    f"multiplies estimated time by {TIME['worst'][0]} (+{TIME['worst'][1]} min per unverified precondition) and assumes unverified capacity headroom is only {WORST_SCALE_FACTOR}x.",
    "Action efficacy values are catalogue defaults (app/effects.py), not measurements from this estate.",
    f"Restarts add {round(TRANSIENT['restart_service'] * 100)}% transient stress to the restarted service; rolling restarts add {round(TRANSIENT['scale_resource'] * 100)}% to each dependant (documented assumptions).",
    "Customer impact is the predicted share of failed or rejected requests on customer-facing services (services nothing else depends on). Request volumes are not available, so customer COUNTS are not estimated.",
    "Problem transfer combines graph-computed stress shifts with catalogue side effects. Side effects outside the dependency model (for example stale reads) are flagged but not quantified beyond the catalogue cost.",
    f"Recovery means the alerting service returns to the healthy state within a {HORIZON_MIN}-minute horizon; a slower recovery is reported as 'beyond the horizon', not as recovery.",
    "Best and worst are bounds: customer figures in the best case never exceed the expected case and in the worst case never fall below it.",
    "Services without telemetry are not modelled; their state is never invented.",
]


# ------------------------------------------------------------------------------------------------ helpers
def normalise_weights(w: dict | None) -> dict:
    """Validate and normalise ranking weights. Raises ``ValueError`` with an actionable message."""
    if w is None:
        return dict(WEIGHTS)
    if not isinstance(w, dict):
        raise ValueError("weights must be an object")
    extra = sorted(set(w) - set(WEIGHTS))
    if extra:
        raise ValueError(f"unknown weight(s): {', '.join(map(str, extra))}; expected {', '.join(WEIGHTS)}")
    missing = sorted(set(WEIGHTS) - set(w))
    if missing:
        raise ValueError(f"missing weight(s): {', '.join(missing)}")
    out = {}
    for k in WEIGHTS:
        v = w[k]
        if isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(v) or v < 0:
            raise ValueError(f"weight '{k}' must be a finite number >= 0")
        out[k] = float(v)
    s = sum(out.values())
    if s <= 0:
        raise ValueError("at least one weight must be greater than 0")
    return {k: round(v / s, 4) for k, v in out.items()}


def _efficacy(scen: str) -> dict:
    if scen == "expected":
        return dict(DEFAULT_EFFICACY)
    if scen == "best":
        return {k: v + GAP_CLOSED * (1 - v) for k, v in DEFAULT_EFFICACY.items()}
    return {k: v * WORST_EFFICACY for k, v in DEFAULT_EFFICACY.items()}


def _perturb(model: EstateGraph, mult: float) -> EstateGraph:
    """Independent copy with every calibrated edge gain scaled. Stored node stress is kept, so 'before' stays the observed state."""
    snap = model.snapshot()
    for a, b, d in snap.g.edges(data=True):
        d["k"] = min(d["max_gain"], d["k"] * mult) if mult > 1 else d["k"] * mult
    return snap


def _scenario_candidate(c: dict, scen: str) -> dict:
    unver = sum(1 for _, ok in c["pre"] if not ok)
    mult, extra = TIME[scen]
    est = c["est"] if scen == "expected" else max(1, round(c["est"] * mult + extra * unver))
    params = dict(c.get("params") or {})
    if scen == "worst" and c["kind"] == "scale_resource" and unver:
        params["factor"] = min(float(params.get("factor", 2.0)), WORST_SCALE_FACTOR)
    return {**c, "est": est, "params": params}


def _customer_facing(model: EstateGraph, alert: str) -> list[str]:
    g = model.g
    cf = [n for n in g if g.out_degree(n) == 0 and g.nodes[n]["role"] == "service"]
    return cf or [alert]


def _nm(n: str) -> str:
    return SERVICES[n]["name"] if n in SERVICES else n


def _transmission(model: EstateGraph, a: str, b: str) -> float:
    path = model.best_path(a, b)
    return round(math.prod(model.g[x][y]["k"] for x, y in zip(path, path[1:])), 3) if len(path) > 1 else (1.0 if a == b else 0.0)


# ------------------------------------------------------------------------------------------------ do-nothing reference
def _do_nothing(model: EstateGraph, ctx: dict, meta: dict, scen: str) -> dict:
    snap = _perturb(model, GAIN[scen])
    snap.propagate()
    before_imp = model.impact() or 1e-9
    alert = ctx["alert_service"]
    s0, s1 = model.stress()[alert] or 0.0, snap.stress()[alert] or 0.0
    healthy = SERVICES[alert]["healthy"]["errorRate"]
    err = healthy + (meta["alert_error_rate"] - healthy) * (s1 / s0) if s0 > 1e-9 else healthy
    return dict(residualPct=round(100.0 * snap.impact() / before_imp), businessScore=snap.business_impact()["score"], failedPct=round(err, 1),
                affected=sorted(n for n, s in snap.states().items() if s in ("degraded", "critical")), stress=snap.stress())


# ------------------------------------------------------------------------------------------------ one scenario of one strategy
def _customer(model: EstateGraph, snap: EstateGraph, c: dict, r: dict, ctx: dict, meta: dict) -> dict:
    alert = ctx["alert_service"]
    rows = []
    for n in _customer_facing(model, alert):
        healthy = SERVICES[n]["healthy"]["errorRate"]
        if n == alert:
            errs = [p["errorRate"] for p in r["trajectory"]]
            avg, end = statistics.mean(errs), errs[-1]
        else:   # no trajectory for it: use the steady after-state (error term of the stress mapping, 12 pts = full stress)
            end = avg = healthy + 12.0 * (snap.stress()[n] or 0.0)
        rejected = SHED_FRACTION * 100 if (c["kind"] == "shed_load" and c["target"] == n) else 0.0
        rows.append(dict(service=n, name=_nm(n), avgFailedPct=round(avg, 1), endFailedPct=round(end, 1), rejectedPct=round(rejected, 1),
                         userFailurePct=round(min(100.0, avg + rejected), 1)))
    worst = max(rows, key=lambda x: x["userFailurePct"])
    return dict(services=rows, userFailurePct=worst["userFailurePct"], rejectedPct=worst["rejectedPct"])


def _bound_customer(scen: dict) -> None:
    """Best and worst are BOUNDS: the customer figure of the best case never exceeds the expected one, nor the worst case's fall below it.
    (The existing simulator's transient-restart curve is sampled on a 2-minute grid, so a later start can otherwise average marginally lower.)"""
    exp = scen["expected"]["customer"]
    by = {r["service"]: r for r in exp["services"]}
    for k, fn in (("best", min), ("worst", max)):
        c = scen[k]["customer"]
        for row in c["services"]:
            for f in ("avgFailedPct", "endFailedPct", "userFailurePct"):
                row[f] = fn(row[f], by[row["service"]][f])
        c["userFailurePct"] = max(r["userFailurePct"] for r in c["services"])


def _run(model: EstateGraph, c: dict, ctx: dict, meta: dict, scen: str) -> tuple[dict, EstateGraph]:
    base = _perturb(model, GAIN[scen]) if scen != "expected" else model
    cs = _scenario_candidate(c, scen)
    eff = _efficacy(scen)
    r = simulate_strategy(base, cs, ctx, meta, eff)
    snap = base.snapshot()
    apply_effect(snap, {"kind": c["kind"], "target": c["target"], "params": cs["params"]}, eff)
    within = bool(r["recovers"]) and r["predictedRecoveryMin"] <= HORIZON_MIN     # a recovery slower than the horizon is not counted as one
    out = dict(recovers=within, beyondHorizon=bool(r["recovers"]) and not within, recoveryMin=r["predictedRecoveryMin"] if within else None, estimatedMin=r["predictedRecoveryMin"],
               residualPct=r["residualBlastPct"], affected=sorted(r["remainingBlastServices"]), afterStates=r["afterStates"],
               stress={n: s for n, s in snap.stress().items()}, businessScore=r["businessImpact"]["score"], businessLevel=r["businessImpact"]["level"],
               operationalRisk=r["operationalRisk"], modelConfidence=r["modelConfidence"], trajectory=r["trajectory"],
               customer=_customer(model, snap, c, r, ctx, meta))
    return out, snap


# ------------------------------------------------------------------------------------------------ footprint: cascade, transfer, consequences
def _cascade(model: EstateGraph, exp_snap: EstateGraph, c: dict, scen_out: dict, dn: dict) -> dict:
    """Extra damage the action itself could cause: a transient outage while it runs, and harm relative to doing nothing."""
    kind = c["kind"]
    after, weights = exp_snap.stress(), {n: model.g.nodes[n]["weight"] for n in model.g}
    spec = TRANSIENT.get(kind)
    origins = [c["target"]] if kind == "restart_service" else model.direct_dependents(c["target"]) if kind == "scale_resource" else []
    induced: dict[str, dict] = {}
    for o in origins:
        t = exp_snap.snapshot()
        own = t.g.nodes[o]["own"]
        t.g.nodes[o]["own"] = own + spec * (1 - own)
        t.propagate()
        for n, s in t.stress().items():
            if n == o or s is None or after.get(n) is None:
                continue
            d = s - after[n]
            if d >= CASCADE_DELTA and d > induced.get(n, {}).get("delta", 0):
                path = model.best_path(o, n)
                induced[n] = dict(service=n, name=_nm(n), origin=o, delta=round(d, 3), stressBefore=round(after[n], 3), stressPeak=round(s, 3),
                                  depth=len(path) - 1, path=path, crossesIntoDegraded=after[n] < DEGRADED <= s)
    worst_harm = {}
    for n, s in scen_out["worst"]["stress"].items():
        base = dn["worst"]["stress"].get(n)
        if s is not None and base is not None and s - base >= CASCADE_DELTA:
            worst_harm[n] = dict(service=n, name=_nm(n), stressIfInaction=round(base, 3), stressWorstCase=round(s, 3), delta=round(s - base, 3))
    score = min(100.0, 100.0 * sum(weights[n] * max(induced.get(n, {}).get("delta", 0), worst_harm.get(n, {}).get("delta", 0))
                                   for n in set(induced) | set(worst_harm)))
    return dict(score=round(score), level=level_of(score), actionInduced=sorted(induced.values(), key=lambda x: (-x["delta"], x["service"])),
                worstCaseHarm=sorted(worst_harm.values(), key=lambda x: (-x["delta"], x["service"])),
                unit="100 = the business-critical service failing outright")


def _transfer(model: EstateGraph, exp_snap: EstateGraph, c: dict, ctx: dict, cascade: dict, dn_exp: dict) -> dict:
    """Does the action move the problem somewhere else (another service, customers, later, another domain) instead of removing it?"""
    g0, g1 = model.g, exp_snap.g
    root, items = ctx["root"], []
    for n in sorted(g1.nodes):
        s1, s0 = g1.nodes[n].get("stress"), dn_exp["stress"].get(n)
        if s1 is not None and s0 is not None and s1 - s0 >= MOVE:
            items.append(dict(type="stress_shift", to=[n], magnitude=round(min(1.0, s1 - s0), 3), source="computed", modelled=True,
                              text=f"Stress on {_nm(n)} rises from {s0:.2f} to {s1:.2f} compared with doing nothing."))
    for n in sorted(g1.nodes):
        if g1.nodes[n]["suspended"] and not g0.nodes[n]["suspended"]:
            items.append(dict(type="deferred_work", to=["later"], magnitude=DEFER_M, source="computed", modelled=True,
                              text=f"{_nm(n)} is suspended, so its work is deferred (a backlog builds) rather than removed."))
    own0, own1 = g0.nodes[root]["own"], g1.nodes[root]["own"]
    if own1 >= DEGRADED:
        items.append(dict(type="cause_persists", to=[root], magnitude=round(CAUSE_M * min(1.0, own1 / own0) if own0 > 1e-9 else CAUSE_M, 3), source="computed", modelled=True,
                          text=f"The root fault on {_nm(root)} stays active (strength {own1:.2f} of {own0:.2f}); relief is partial or temporary and pressure can return."))
    if c["kind"] == "shed_load":
        items.append(dict(type="customer_rejection", to=["customers"], magnitude=round(SHED_FRACTION, 3), source="computed", modelled=True,
                          text=f"{round(SHED_FRACTION * 100)}% of {_nm(c['target'])} requests are rejected on purpose, moving the problem from the platform to customers."))
    elif cascade["actionInduced"]:
        names = ", ".join(x["name"] for x in cascade["actionInduced"])
        items.append(dict(type="transient_cascade", to=[x["service"] for x in cascade["actionInduced"]], magnitude=round(min(1.0, cascade["score"] / 100), 3),
                          source="computed", modelled=True, text=f"While the action runs, extra stress spreads to {names}."))
    if c["kind"] != "shed_load":
        for text, cost in c["side"]:
            if cost >= SIDE_DOMAIN_MIN:
                items.append(dict(type="other_domain", to=["outside the dependency model"], magnitude=round(cost / 100, 3), source="assumption", modelled=False,
                                  text=f"{text} (catalogue cost {cost}; not modelled as a service)."))
    keep = 1.0
    for i in items:
        keep *= 1 - i["magnitude"]
    sev = round(100 * (1 - keep))
    to_services = sorted({s for i in items if i["type"] in ("stress_shift", "transient_cascade") for s in i["to"]})
    return dict(detected=sev >= TRANSFER_DETECT, severity=sev, level=level_of(sev), transfersToServices=to_services,
                transfersToCustomers=any(i["type"] == "customer_rejection" for i in items),
                movedInTime=any(i["type"] in ("deferred_work", "cause_persists") for i in items), items=items,
                note="Severity combines the items as independent shares (1 - product of the remainders); item magnitudes are assumptions (see ASSUMPTIONS).")


def _consequences(model: EstateGraph, exp: dict, exp_snap: EstateGraph, c: dict, cascade: dict, transfer: dict) -> dict:
    tgt, kind = c["target"], c["kind"]
    depth = model.depth_from(tgt)
    before, after = model.stress(), exp_snap.stress()
    imm, sec = [], []

    def add(phase, typ, n, direction, text, **kw):
        (imm if phase == "immediate" else sec).append(dict(phase=phase, type=typ, service=n, name=_nm(n) if n in SERVICES else n, direction=direction, text=text, **kw))

    for n in sorted(model.g.nodes, key=lambda x: (depth.get(x, 99), x)):
        b, a = before.get(n), after.get(n)
        if b is None or a is None or abs(a - b) < MOVE:
            continue
        d = depth.get(n)
        up = a < b
        text = (f"{_nm(n)} improves from {state_of(b)} to {state_of(a)} (stress {b:.2f} to {a:.2f})." if up
                else f"{_nm(n)} gets worse, from {state_of(b)} to {state_of(a)} (stress {b:.2f} to {a:.2f}).")
        add("immediate" if d is not None and d <= 1 else "secondary", "recovery" if up else "degradation", n, "improves" if up else "worsens", text,
            before=round(b, 3), after=round(a, 3), depth=d, source="computed")
    if kind == "restart_service":
        add("immediate", "disruption", tgt, "worsens", f"In-flight requests on {_nm(tgt)} are dropped while it restarts.", source="assumption", magnitude=TRANSIENT[kind])
    if kind == "scale_resource":
        for n in model.direct_dependents(tgt):
            add("immediate", "disruption", n, "worsens", f"{_nm(n)} is restarted as part of the rollout, adding transient latency.", source="assumption", magnitude=TRANSIENT[kind])
    for x in cascade["actionInduced"]:
        add("secondary", "cascade", x["service"], "worsens", f"Transient stress on {_nm(x['origin'])} reaches {x['name']} ({x['stressBefore']:.2f} to {x['stressPeak']:.2f}).",
            before=x["stressBefore"], after=x["stressPeak"], depth=x["depth"], source="computed")
    for text, cost in c["side"]:
        add("secondary", "side_effect", tgt, "worsens", text + ".", magnitude=round(cost / 100, 3), source="assumption")
    for i in transfer["items"]:
        if i["type"] == "cause_persists":
            add("secondary", "rebound_risk", i["to"][0], "worsens", i["text"], magnitude=i["magnitude"], source="computed")
    est = exp["estimatedMin"]
    return dict(immediate=imm, secondary=sec, windows=dict(immediateMin=[0, est], secondaryMin=[est, HORIZON_MIN]))


# ------------------------------------------------------------------------------------------------ dependency analysis
def dependency_analysis(model: EstateGraph, ctx: dict) -> dict:
    g, root, alert = model.g, ctx["root"], ctx["alert_service"]
    total_w = sum(d["weight"] for _, d in g.nodes(data=True)) or 1.0
    pr = nx.pagerank(g.reverse(copy=True), alpha=0.85)       # a provider many services rely on ranks high
    spof = set(nx.articulation_points(g.to_undirected()))
    st = model.states()
    services = []
    for n in sorted(g.nodes):
        down = model.downstream(n)
        services.append(dict(id=n, name=_nm(n), role=g.nodes[n]["role"], weight=g.nodes[n]["weight"], state=st[n], stress=g.nodes[n].get("stress"),
                             dependsOn=model.direct_dependencies(n), directDependents=model.direct_dependents(n), downstream=down, upstream=model.upstream(n),
                             pagerank=round(pr[n], 4), singlePointOfFailure=n in spof,
                             exposurePct=round(100 * sum(g.nodes[d]["weight"] for d in down) / total_w, 1)))
    cf = _customer_facing(model, alert)
    chains = []
    for n in model.downstream(root):
        path = model.best_path(root, n)
        chains.append(dict(service=n, name=_nm(n), depth=len(path) - 1, path=path, transmission=_transmission(model, root, n), state=st[n],
                           atRisk=st[n] == "healthy" and _transmission(model, root, n) >= 0.3))
    chains.sort(key=lambda x: (x["depth"], x["service"]))
    return dict(rootCause=root, alertService=alert, customerFacing=cf, services=services, cascadeChains=chains,
                atRisk=[x["service"] for x in chains if x["atRisk"]],
                criticalPaths=model.critical_paths(root, cf) if root in g else [],
                note="Cascade chains follow the strongest-transmission path from the root cause; transmission is the product of calibrated edge gains.")


# ------------------------------------------------------------------------------------------------ scoring and ranking
def _scores(c: dict, sc: dict, cascade: dict, transfer: dict, dn: dict, cause_removed: bool) -> dict:
    e, w = sc["expected"], sc["worst"]
    speed = 0.0 if not e["recovers"] else max(0.0, 100 * (1 - e["recoveryMin"] / HORIZON_MIN))
    cause = 100.0 if cause_removed else 0.0
    effectiveness = 0.35 * (100 if e["recovers"] else 0) + 0.20 * (100 if w["recovers"] else 0) + 0.25 * speed + 0.20 * cause
    regret = min(100.0, max(0.0, (w["residualPct"] - dn["worst"]["residualPct"]) * 2))
    risk = 0.35 * e["operationalRisk"]["score"] + 0.25 * cascade["score"] + 0.25 * transfer["severity"] + 0.15 * regret
    safety = 0.0 if c["policy"]["status"] == "blocked" else 100 - risk
    rev = REV_SCORE[c["reversibility"]] * (1.0 if c["rollback"] else 0.7)
    service_idx = 0.7 * e["businessScore"] + 0.3 * w["businessScore"]
    base_f = max(dn["expected"]["failedPct"], 1.0)
    cust_idx = min(100.0, 100 * (0.7 * e["customer"]["userFailurePct"] + 0.3 * w["customer"]["userFailurePct"]) / base_f)
    impact = 100 - (0.5 * service_idx + 0.5 * cust_idx)
    return dict(effectiveness=round(clamp(effectiveness, 0, 100), 1), safety=round(clamp(safety, 0, 100), 1), reversibility=round(rev, 1),
                impact=round(clamp(impact, 0, 100), 1),
                detail=dict(speed=round(speed, 1), causeAddressed=cause, operationalRisk=e["operationalRisk"]["score"], cascadeRisk=cascade["score"],
                            transferSeverity=transfer["severity"], worstCaseRegret=round(regret, 1), serviceImpactIndex=round(service_idx, 1),
                            customerImpactIndex=round(cust_idx, 1), riskIndex=round(risk, 1)))


def _composite(s: dict, w: dict) -> float:
    return round(sum(w[k] * s[k] for k in w), 2)


def _eligibility(c: dict, sc: dict, dn: dict, alert: str) -> list[str]:
    why = []
    if c["policy"]["status"] == "blocked":
        why.append(c["policy"]["reason"])
    if not sc["expected"]["recovers"]:
        why.append(f"Not predicted to return {_nm(alert)} to healthy in the expected case (residual impact {sc['expected']['residualPct']}%).")
    if sc["worst"]["residualPct"] > dn["worst"]["residualPct"] + 5:
        why.append("In the worst case it leaves the estate worse than doing nothing.")
    return why


def _rank(rows: list[dict], weights: dict) -> list[dict]:
    for r in rows:
        r["scores"]["composite"] = _composite(r["scores"], weights)
    order = sorted(rows, key=lambda r: (bool(r["policy"]["status"] == "blocked"), not r["eligible"], -r["scores"]["composite"], r["id"]))
    for i, r in enumerate(order, 1):
        r["rank"] = i
    return order


def _sensitivity(rows: list[dict], weights: dict) -> dict:
    out = []
    for name, w in {**PROFILES, "custom": weights}.items():
        el = [r for r in rows if r["eligible"]]
        top = max(el, key=lambda r: (_composite(r["scores"], w), r["id"]), default=None)
        out.append(dict(profile=name, weights=w, topChoice=top["id"] if top else None))
    seen, uniq = set(), []
    for p in out:                       # 'custom' duplicates 'balanced' when the caller used the defaults
        k = json.dumps(p["weights"], sort_keys=True)
        if k not in seen:
            seen.add(k)
            uniq.append(p)
    return dict(profiles=uniq)


def _explain(rows: list[dict], rec: dict | None, alert: str, partial: dict | None) -> tuple[str, list[dict]]:
    if rec is None:
        txt = (f"No strategy is predicted to return {_nm(alert)} to healthy within {HORIZON_MIN} minutes in the expected case without making things worse, so none is recommended. "
               "A human should decide how to proceed.")
        if partial:
            txt += (f" '{partial['name']}' is shown as a partial mitigation only (NOT a recovery): it is predicted to remove about {100 - partial['scenarios']['expected']['residualPct']}% "
                    "of the current impact.")
        return txt + " " + DISCLAIMER, []
    comps = []
    for alt in rows:
        if alt is rec:
            continue
        rs, as_ = rec["scores"], alt["scores"]
        d_r, d_a = rs["detail"], as_["detail"]
        pairs = [("operational risk", d_r["operationalRisk"], d_a["operationalRisk"], True), ("cascade risk", d_r["cascadeRisk"], d_a["cascadeRisk"], True),
                 ("problem-transfer severity", d_r["transferSeverity"], d_a["transferSeverity"], True),
                 ("worst-case regret versus doing nothing", d_r["worstCaseRegret"], d_a["worstCaseRegret"], True),
                 ("reversibility", rs["reversibility"], as_["reversibility"], False)]
        better, worse = [], []
        for label, a, b, lower in pairs:
            diff = (b - a) if lower else (a - b)
            if diff >= 1:
                better.append((diff, f"{label} {a:g} vs {b:g}" if lower else f"{label} score {a:g} vs {b:g}"))
            elif diff <= -1:
                worse.append((-diff, f"{label} {a:g} vs {b:g}" if lower else f"{label} score {a:g} vs {b:g}"))
        better = [t for _, t in sorted(better, reverse=True)[:3]]
        worse = [t for _, t in sorted(worse, reverse=True)[:2]]
        blocked = alt["policy"]["status"] == "blocked"
        safer = blocked or rs["safety"] >= as_["safety"]
        if blocked:
            text = f"'{alt['name']}' is blocked by safety policy and cannot be approved; '{rec['name']}' passes it."
        elif safer:
            text = f"'{rec['name']}' is safer than '{alt['name']}' (safety {rs['safety']:g} vs {as_['safety']:g})" + (": " + "; ".join(better) if better else "") + "."
            if alt["ineligibleReasons"]:
                text += " It is also ineligible: " + " ".join(alt["ineligibleReasons"])
        else:
            text = (f"'{alt['name']}' scores higher on safety ({as_['safety']:g} vs {rs['safety']:g}) but '{rec['name']}' is recommended because it is the better overall trade-off"
                    + (f"; the alternative is ineligible: {' '.join(alt['ineligibleReasons'])}" if alt["ineligibleReasons"] else "") + ".")
        if worse and not blocked:
            text += " Where the alternative is stronger: " + "; ".join(worse) + "."
        comps.append(dict(versus=alt["id"], versusName=alt["name"], saferThanAlternative=bool(safer), safetyRecommended=rs["safety"], safetyAlternative=as_["safety"],
                          advantages=better, tradeOffs=worse, text=text))
    e = rec["scenarios"]["expected"]
    head = (f"'{rec['name']}' ranks first (composite {rec['scores']['composite']:g}): expected recovery in {e['recoveryMin']} min "
            f"(best {rec['scenarios']['best']['recoveryMin'] if rec['scenarios']['best']['recoveryMin'] is not None else 'n/a'}, worst "
            f"{rec['scenarios']['worst']['recoveryMin'] if rec['scenarios']['worst']['recoveryMin'] is not None else 'not within the horizon'}), "
            f"residual impact {e['residualPct']}%, safety {rec['scores']['safety']:g}, reversibility {rec['reversibility']}{'' if rec['rollbackAvailable'] else ' without rollback'}.")
    return head + " " + " ".join(x["text"] for x in comps) + " " + DISCLAIMER, comps


# ------------------------------------------------------------------------------------------------ public entry point
def analyze(model: EstateGraph, candidates: list[dict], ctx: dict, meta: dict, *, weights: dict | None = None, incident_id: str = "") -> dict:
    """Analyse ``candidates`` (the platform's policy-checked strategies) on ``model`` (the incident's fitted graph).

    Pure: ``model`` and ``candidates`` are never mutated. Raises ``ValueError`` for fewer than three strategies or bad weights.
    """
    if len(candidates) < 3:
        raise ValueError("at least three strategies are needed to compare")
    if not ctx.get("root"):
        raise ValueError("no root cause was identified, so recovery outcomes cannot be predicted")
    w = normalise_weights(weights)
    alert = ctx["alert_service"]
    dn = {s: _do_nothing(model, ctx, meta, s) for s in SCENARIOS}
    rows = []
    for c in sorted(candidates, key=lambda x: x["id"]):
        scen, snaps = {}, {}
        for s in SCENARIOS:
            scen[s], snaps[s] = _run(model, c, ctx, meta, s)
        _bound_customer(scen)
        casc = _cascade(model, snaps["expected"], c, scen, dn)
        trans = _transfer(model, snaps["expected"], c, ctx, casc, dn["expected"])
        rn = snaps["expected"].g.nodes[ctx["root"]]
        cause_removed = rn["own"] < DEGRADED and not rn["suspended"]
        scores = _scores(c, scen, casc, trans, dn, cause_removed)
        why = _eligibility(c, scen, dn, alert)
        for s in SCENARIOS:
            scen[s].pop("stress")
        rows.append(dict(id=c["id"], kind=c["kind"], target=c["target"], name=c["name"], action=c["action"], summary=c["summary"], steps=[s["label"] for s in c["steps"]],
                         reversibility=c["reversibility"], rollbackAvailable=c["rollback"], rollbackNote=c["rollback_note"],
                         preconditions=[dict(text=t, verified=bool(ok)) for t, ok in c["pre"]], policy=c["policy"], scenarios=scen,
                         consequences=_consequences(model, scen["expected"], snaps["expected"], c, casc, trans), cascade=casc, transfer=trans,
                         causeRemoved=cause_removed, scores=scores, eligible=not why, ineligibleReasons=why, recommended=False, partialMitigation=False))
    order = _rank(rows, w)
    rec = next((r for r in order if r["eligible"]), None)
    partial = None
    if rec:
        rec["recommended"] = True
    else:
        cand = [r for r in order if r["policy"]["status"] != "blocked" and 100 - r["scenarios"]["expected"]["residualPct"] >= 40]
        partial = max(cand, key=lambda r: (r["scores"]["composite"], r["id"]), default=None)
        if partial:
            partial["partialMitigation"] = True
    sens = _sensitivity(rows, w)
    wins = [p for p in sens["profiles"] if rec and p["topChoice"] == rec["id"]]
    explanation, comps = _explain(order, rec, alert, partial)
    out = dict(
        kind="simulated_estimate", guaranteed=False, executed=False, engineVersion=ENGINE_VERSION, incidentId=incident_id, disclaimer=DISCLAIMER,
        alertService=alert, rootCause=ctx["root"], hypothesisConfidence=ctx.get("hypothesis_confidence"), horizonMin=HORIZON_MIN,
        scenarioDefinitions=dict(
            best=f"Action works better than catalogue assumptions (efficacy gap closed {round(GAP_CLOSED * 100)}%), gains x{GAIN['best']}, time x{TIME['best'][0]}.",
            expected="The existing recovery simulator with catalogue defaults, unchanged.",
            worst=f"Action achieves {round(WORST_EFFICACY * 100)}% of its efficacy, gains x{GAIN['worst']} (capped), time x{TIME['worst'][0]} (+{TIME['worst'][1]} min per unverified precondition)."),
        baseline=dict(label="Do nothing", scenarios={s: {k: v for k, v in dn[s].items() if k != "stress"} for s in SCENARIOS}),
        dependencyAnalysis=dependency_analysis(model, ctx),
        strategies=order,
        ranking=dict(weights=w, defaultWeights=WEIGHTS, order=[r["id"] for r in order], recommended=rec["id"] if rec else None,
                     bestPartialMitigation=partial["id"] if partial else None,
                     margin=round(rec["scores"]["composite"] - next((r["scores"]["composite"] for r in order if r is not rec and r["eligible"]), 0), 2) if rec else None,
                     sensitivity=dict(sens, stability=round(len(wins) / len(sens["profiles"]), 2) if rec else None,
                                      note="Share of weight profiles (balanced, safety-first, effectiveness-first, impact-first, reversibility-first and yours) under which the recommendation stays first."),
                     explanation=explanation, comparisons=comps,
                     dimensions=dict(effectiveness="recovery in the expected and worst case, speed, and whether the root cause is removed",
                                     safety="100 minus operational risk, cascade risk, problem-transfer severity and worst-case regret; 0 if blocked by policy",
                                     reversibility="how fully the action can be undone (full 100, partial 55, none 10; x0.7 without rollback)",
                                     impact="100 minus predicted service impact and customer failure rate (relative to doing nothing)")),
        assumptions=ASSUMPTIONS)
    out["reproducibilityHash"] = hashlib.sha256(json.dumps(out, sort_keys=True, default=str).encode()).hexdigest()[:16]
    return out


def llm_facts(a: dict) -> dict:
    """The only data an LLM is shown: finished numbers. It cannot alter them (see ``llm.explain_comparison``)."""
    rec = a["ranking"]["recommended"]
    return dict(
        recommended=rec, partial=a["ranking"]["bestPartialMitigation"], horizonMin=a["horizonMin"], disclaimer=a["disclaimer"],
        strategies=[dict(id=s["id"], name=s["name"], rank=s["rank"], eligible=s["eligible"], blocked=s["policy"]["status"] == "blocked", reasons=s["ineligibleReasons"],
                         composite=s["scores"]["composite"], safety=s["scores"]["safety"], effectiveness=s["scores"]["effectiveness"], impact=s["scores"]["impact"],
                         reversibility=s["scores"]["reversibility"], recoveryMin={k: s["scenarios"][k]["recoveryMin"] for k in SCENARIOS},
                         residualPct={k: s["scenarios"][k]["residualPct"] for k in SCENARIOS}, cascadeRisk=s["cascade"]["score"], transferSeverity=s["transfer"]["severity"],
                         transfers=[i["type"] for i in s["transfer"]["items"]]) for s in a["strategies"]])
