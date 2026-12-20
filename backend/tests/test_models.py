"""Graph engine, simulation and tool-runner unit tests."""
import asyncio
import time

import pytest

from app.catalog import SERVICES, SERVICE_ORDER
from app.errors import PermissionDenied
from app.graph import EstateGraph, state_of, stress_from_metrics
from app.scenarios import SCENARIOS


def fitted(sid="pool-exhaustion", root="inventory-sync", kind="config"):
    sc = SCENARIOS[sid]
    g = EstateGraph.from_catalog()
    g.fit({n: stress_from_metrics(SERVICES[n]["healthy"], sc.metrics_now.get(n)) for n in SERVICE_ORDER})
    if root:
        g.attribute(root, kind)
    return g, sc


def test_model_reproduces_observation_exactly():
    sc = SCENARIOS["pool-exhaustion"]
    obs = {n: stress_from_metrics(SERVICES[n]["healthy"], sc.metrics_now.get(n)) for n in SERVICE_ORDER}
    g, _ = fitted()
    for n, v in obs.items():
        assert abs(g.stress()[n] - v) < 1e-3, n


def test_snapshots_are_independent():
    g, _ = fitted()
    before = dict(g.stress())
    snap = g.snapshot()
    snap.suspend("inventory-sync")
    snap.scale_own("inventory-sync", 0)
    snap.propagate()
    assert g.stress() == before and snap.stress() != before


def test_blast_radius_and_paths():
    g, _ = fitted()
    b = g.blast("inventory-sync")
    assert b["directDependencies"] == [] and b["directDependents"] == ["database-pool"]
    assert set(b["downstream"]) == {"database-pool", "inventory-api", "order-service", "checkout"}
    assert "payment-gateway" not in b["affected"] and set(b["affected"]) == {"inventory-sync", "database-pool", "inventory-api", "order-service", "checkout"}
    paths = g.critical_paths("inventory-sync", ["checkout"])
    assert paths[0]["path"][-1] == "checkout" and paths[0]["transmission"] > 0
    assert g.direct_dependencies("checkout") == ["order-service", "payment-gateway"]
    assert g.business_impact()["businessCriticalAffected"][0] == "checkout"


def test_unknown_telemetry_stays_unknown_and_is_not_invented():
    g, _ = fitted("payment-timeouts", root=None)
    assert g.states()["payment-gateway"] == "unknown"
    assert "payment-gateway" in g.blast()["unknown"] and "payment-gateway" not in g.blast()["affected"]


def test_symptom_restart_predicts_no_improvement_but_cause_fix_does():
    from app.effects import apply_effect

    g, _ = fitted()
    s = g.snapshot()
    apply_effect(s, dict(kind="restart_service", target="order-service", params={}))
    assert s.states() == g.states()  # nothing changes: the cause is upstream
    s2 = g.snapshot()
    apply_effect(s2, dict(kind="revert_change", target="inventory-sync", params={"change_ref": "x", "change_kind": "config"}))
    assert s2.states()["checkout"] == "healthy" and g.states()["checkout"] == "critical"  # original untouched


def test_wrong_fault_kind_is_not_claimed_to_help():
    from app.effects import apply_effect

    g, _ = fitted("bad-deploy-order", "order-service", "deploy")
    s = g.snapshot()
    apply_effect(s, dict(kind="scale_service", target="order-service", params={"factor": 2}))
    assert s.states() == g.states()  # a code defect is not a capacity problem


def test_large_graph_scales():
    g = EstateGraph.synthetic(2000)
    nodes = g.nodes()
    obs = {n: (0.9 if n == "n3" else None) for n in nodes}
    for n in g.downstream("n3")[:300]:
        obs[n] = 0.5
    for n in nodes:
        if obs[n] is None:
            obs[n] = 0.0
    t = time.perf_counter()
    g.fit(obs)
    snap = g.snapshot()
    snap.scale_own("n3", 0.1)
    snap.propagate()
    b = g.blast("n3")
    path = g.best_path("n3", g.downstream("n3")[-1])
    paths = g.critical_paths("n3", g.downstream("n3")[-3:])
    assert time.perf_counter() - t < 5
    assert len(b["downstream"]) > 100 and path and paths
    assert snap.impact() <= g.impact()


def test_tool_acl_blocks_agents_from_foreign_tools(make_api):
    api, plat = make_api()
    iid, _ = api.run("pool-exhaustion")
    run = plat.runner(iid)
    with pytest.raises(PermissionDenied):
        asyncio.get_event_loop_policy().new_event_loop().run_until_complete(run.call("sentinel", "apply_step", {"incidentId": iid, "label": "x"}))
    with pytest.raises(PermissionDenied):
        asyncio.get_event_loop_policy().new_event_loop().run_until_complete(run.call("simulation", "query_logs", {"service": "checkout"}))
    assert any(e["event"] == "tool.denied" for e in plat.store.audit_rows(iid))


def test_only_the_execution_agent_may_write():
    from app.catalog import AGENTS

    writers = [a["id"] for a in AGENTS if {"apply_step", "rollback_step"} & set(a["tools"])]
    assert writers == ["execution"]


def test_write_tools_are_never_auto_retried(make_api, monkeypatch):
    api, plat = make_api()
    monkeypatch.setitem(SCENARIOS["pool-drain-fails"].world, "step_failures", {"Pause new work": "timeout"})
    iid, det = api.run("pool-drain-fails")
    from test_lifecycle import approve_and_execute

    fin, _ = approve_and_execute(api, iid, det)
    steps = [t for t in plat.doc(iid)["runs"]["execution"]["toolsCalled"] if t["name"] == "apply_step"]
    failed = [t for t in steps if t["status"] in ("error", "retrying")]
    assert len(failed) == 1 and failed[0]["status"] == "error"  # one attempt only, no 'retrying'
