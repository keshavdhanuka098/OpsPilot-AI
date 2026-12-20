"""Documented baselines. Deliberately simple, what an alert-driven runbook does without OpsPilot.

B1  "page-owner":   blames the service that paged (the alerting service) and restarts it. No graph, no evidence.
B2  "hottest-node": blames the service with the highest observed stress and restarts it. Uses telemetry but no
                    dependency reasoning, no abstention, no hypotheses.
Neither baseline has a policy engine, approvals, retries or an alternate source: an action it proposes is executed.
Baselines act in the SAME simulated world as OpsPilot, so recovery numbers are directly comparable.
"""
from __future__ import annotations

from app.catalog import SERVICE_ORDER, SERVICES
from app.effects import apply_effect
from app.graph import EstateGraph, state_of, stress_from_metrics
from app.scenarios import SCENARIOS
from app.telemetry import SimWorld


def observed(sc):
    return {n: stress_from_metrics(SERVICES[n]["healthy"], sc.metrics_now.get(n)) for n in SERVICE_ORDER}


def blame(sc, kind: str) -> str:
    obs = observed(sc)
    if kind == "page-owner":
        return sc.alert["service"]
    known = {n: v for n, v in obs.items() if v is not None}
    return max(SERVICE_ORDER, key=lambda n: known.get(n, -1))


def run(sc, kind: str) -> dict:
    root = blame(sc, kind)
    g = EstateGraph.from_catalog()
    g.fit(observed(sc))
    world = SimWorld(sc, g)  # no attribution: the baseline does not know the fault kind
    apply_effect(world.graph, dict(kind="restart_service", target=root, params={}), world.efficacy)
    after = {n: state_of(v) for n, v in world.stress().items()}
    ok = after[sc.alert["service"]] == "healthy"
    return dict(root=root, recovered=ok, would_abstain=False)
