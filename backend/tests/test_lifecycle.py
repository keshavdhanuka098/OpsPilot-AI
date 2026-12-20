"""Complete lifecycle, failure handling, abstention, rollback, persistence, WebSocket."""
import hashlib
import hmac
import json
import time

import pytest

from app.config import Settings
from app.scenarios import SCENARIOS


def approve_and_execute(api, iid, det, strategy_id=None):
    sid = strategy_id or next(s["id"] for s in det["strategies"] if s["recommended"])
    ap = next((a for a in det["approvals"] if a["strategyId"] == sid), None)
    if ap is None:
        ap = api.post("/api/approvals", {"incidentId": iid, "strategyId": sid, "decision": "request"}).json()
    assert api.post("/api/approvals", {"approvalId": ap["id"], "decision": "approve"}).status_code == 200
    r = api.post("/api/recovery/execute", {"incidentId": iid, "strategyId": sid, "approvalId": ap["id"]})
    assert r.status_code == 200, r.text
    return api.wait(iid, until=("resolved", "failed", "escalated")), ap


def test_full_lifecycle_happy_path(api):
    iid, det = api.run("pool-exhaustion")
    assert det["incident"]["status"] == "awaiting_approval"
    assert det["incident"]["rootCauseId"] == "inventory-sync"
    # all 8 agents exist; the first five ran, with structured IO
    runs = {r["agentId"]: r for r in api.get(f"/api/incidents/{iid}/workflow").json()["runs"]}
    assert len(runs) == 8
    for a in ("sentinel", "dependency", "root-cause", "confidence", "strategist", "simulation"):
        assert runs[a]["status"] == "completed", a
        assert runs[a]["input"] != "—" and runs[a]["output"]
    assert runs["execution"]["status"] == "awaiting_approval"
    # evidence is derived and structured
    ev = api.get(f"/api/incidents/{iid}/evidence").json()
    stances = {i["stance"] for i in ev["evidence"]}
    assert stances == {"supporting", "contradicting", "missing"}
    assert ev["confidence"]["decision"] == "proceed" and ev["confidence"]["overall"] >= 0.6
    assert abs(sum(f["delta"] for f in ev["confidence"]["factors"]) - ev["confidence"]["overall"]) < 0.02
    # graph analysis
    g = det["graph"]
    assert g["rootCauseId"] == "inventory-sync" and "checkout" in g["affectedIds"] and "payment-gateway" not in g["affectedIds"]
    assert g["analysis"]["criticalPaths"][0]["path"][0] == "inventory-sync"
    # strategies compared, one recommended, one blocked, with an explanation
    assert len(det["strategies"]) >= 3
    assert sum(s["recommended"] for s in det["strategies"]) == 1
    assert any(s["safety"]["status"] == "blocked" for s in det["strategies"])
    assert "scores" in det["recommendationRationale"]
    assert det["simulations"] and all("assumptions" in s and s["trajectory"] for s in det["simulations"])
    fin, ap = approve_and_execute(api, iid, det)
    assert fin["incident"]["status"] == "resolved"
    ex = fin["execution"]
    assert ex["status"] == "completed" and ex["mode"] == "simulated" and "no real infrastructure" in ex["notice"].lower()
    assert ex["verification"]["passed"] and all(s["status"] == "ok" for s in ex["steps"])
    assert all(s["state"] == "healthy" for s in fin["graph"]["services"])
    rep = api.get(f"/api/reports/{iid}").json()
    for k in ("executiveSummary", "timeline", "rootCause", "evidence", "affectedServices", "strategies", "approvals", "execution", "verification", "lessons"):
        assert rep[k] not in (None, [], {}), k
    assert rep["approvals"][0]["decidedBy"] == "dev-operator"
    assert api.get(f"/api/incidents/{iid}/audit").json()["chainOk"]
    # memory recorded; history is context only
    mem = {m["id"]: m for m in api.get("/api/memory").json()}
    assert mem[iid]["outcome"] == "resolved" and mem[iid]["source"] == "recorded"
    sim = api.get(f"/api/memory/{iid}/similar").json()
    assert sim and all("not evidence" in s["caveat"] for s in sim)


def test_low_confidence_abstains_and_requests_evidence(api):
    iid, det = api.run("payment-timeouts")
    assert det["incident"]["status"] == "abstained" and det["incident"]["abstained"]
    assert det["strategies"] == [] and det["incident"]["rootCauseId"] is None
    ev = api.get(f"/api/incidents/{iid}/evidence").json()
    c = ev["confidence"]
    assert c["decision"] == "abstain" and c["overall"] < c["threshold"] and c["abstainReason"]
    assert len(c["requiredEvidence"]) >= 2 and any("Payment Gateway" in x for x in c["requiredEvidence"])
    assert any(i["stance"] == "missing" and i["weight"] >= 0.8 for i in ev["evidence"])
    assert ev["hypotheses"][0]["id"] == "h-undetermined"
    runs = {r["agentId"]: r for r in api.get(f"/api/incidents/{iid}/workflow").json()["runs"]}
    assert runs["dependency"]["status"] == "failed" and runs["dependency"]["retryCount"] >= 3
    assert runs["strategist"]["status"] == "idle" and runs["execution"]["status"] == "idle"
    # nothing can be executed or approved on an abstained incident
    assert api.post("/api/approvals", {"incidentId": iid, "strategyId": "x", "decision": "request"}).status_code == 404
    assert api.get(f"/api/reports/{iid}").json()["outcome"] == "abstained"
    assert {m["id"]: m for m in api.get("/api/memory").json()}[iid]["outcome"] == "abstained"


def test_tool_failures_are_retried_and_confidence_recalculated(api):
    iid_base, _ = api.run("pool-exhaustion")
    base = api.get(f"/api/incidents/{iid_base}/evidence").json()["confidence"]["overall"]
    iid, det = api.run("pool-flaky-tools")
    assert det["incident"]["status"] == "awaiting_approval"
    runs = {r["agentId"]: r for r in api.get(f"/api/incidents/{iid}/workflow").json()["runs"]}
    rc = runs["root-cause"]
    logs = [t for t in rc["toolsCalled"] if t["name"] == "query_logs"]
    assert [t["status"] for t in logs[:3]] == ["retrying", "retrying", "ok"] or any(t["status"] == "retrying" for t in logs)
    assert rc["retryCount"] >= 2 and any(e["recovered"] for e in rc["errors"])
    dep = runs["dependency"]
    assert any("via replica" in t["args"] for t in dep["toolsCalled"]) and any("unavailable" in t["result"] for t in dep["toolsCalled"])
    assert any(e["recovered"] and "replica" in e["message"] for e in dep["errors"])
    ev = api.get(f"/api/incidents/{iid}/evidence").json()
    assert ev["confidence"]["overall"] < base  # degraded source penalty
    assert any(f["label"].startswith("Degraded evidence") for f in ev["confidence"]["factors"])


def test_missing_decisive_evidence_changes_the_decision(api):
    iid, det = api.run("pool-traces-down")
    ev = api.get(f"/api/incidents/{iid}/evidence").json()
    assert any(i["stance"] == "missing" and "ownership" in i["title"].lower() for i in ev["evidence"])
    assert ev["confidence"]["overall"] < 0.8
    assert det["incident"]["status"] in ("abstained", "awaiting_approval")  # either is principled; it must never be certain
    assert ev["confidence"]["overall"] < 0.83


def test_blackout_stops_and_asks_for_a_human(api):
    iid, det = api.run("telemetry-blackout")
    assert det["incident"]["status"] == "abstained"
    c = api.get(f"/api/incidents/{iid}/evidence").json()["confidence"]
    assert "A4" in c["abstainReason"] or "A6" in c["abstainReason"]
    runs = {r["agentId"]: r for r in api.get(f"/api/incidents/{iid}/workflow").json()["runs"]}
    assert runs["dependency"]["retryCount"] >= 10  # real retries recorded


def test_approval_rejection_blocks_execution(api):
    iid, det = api.run("pool-exhaustion")
    ap = det["approvals"][0]
    r = api.post("/api/approvals", {"approvalId": ap["id"], "decision": "reject", "note": "not now"}).json()
    assert r["status"] == "rejected" and r["note"] == "not now"
    assert api.get(f"/api/incidents/{iid}").json()["incident"]["status"] == "escalated"
    ex = api.post("/api/recovery/execute", {"incidentId": iid, "strategyId": ap["strategyId"], "approvalId": ap["id"]})
    assert ex.status_code == 403
    assert api.post("/api/approvals", {"approvalId": ap["id"], "decision": "approve"}).status_code == 409  # already decided


def test_failed_recovery_is_detected_and_rolled_back(api):
    iid, det = api.run("pool-hidden-cause")
    before = {s["id"]: s["state"] for s in det["graph"]["services"]}
    fin, _ = approve_and_execute(api, iid, det)
    ex = fin["execution"]
    assert ex["status"] == "rolled_back" and not ex["verification"]["passed"]
    assert ex["rollback"]["attempted"] and ex["rollback"]["verified"]
    assert {s["id"]: s["state"] for s in fin["graph"]["services"]} == before  # state restored
    assert fin["incident"]["status"] == "failed"
    rep = api.get(f"/api/reports/{iid}").json()
    assert rep["outcome"] == "rolled_back" and "Treat the diagnosis as incomplete" in " ".join(rep["lessons"])
    assert {m["id"]: m for m in api.get("/api/memory").json()}[iid]["outcome"] == "rolled_back"


def test_step_failure_triggers_rollback(api):
    iid, det = api.run("pool-drain-fails")
    fin, _ = approve_and_execute(api, iid, det)
    ex = fin["execution"]
    assert ex["status"] == "rolled_back" and "timeout" in ex["failureReason"]
    assert [s["status"] for s in ex["steps"]][:3] == ["ok", "ok", "failed"]
    assert ex["rollback"]["steps"] and ex["rollback"]["verified"]
    assert all(s["state"] in ("critical", "degraded") for s in fin["graph"]["services"] if s["id"] in ("checkout", "database-pool"))


def test_failed_step_without_rollback_escalates(api, monkeypatch):
    monkeypatch.setitem(SCENARIOS["pool-drain-fails"].world, "step_failures", {"Promote read routing": "timeout"})
    iid, det = api.run("pool-drain-fails")
    fin, _ = approve_and_execute(api, iid, det, "isolate-and-failover-inventory-sync")
    ex = fin["execution"]
    assert ex["status"] == "failed" and ex["rollback"]["attempted"] is False and "manual" in ex["rollback"]["note"].lower()
    assert fin["incident"]["status"] == "failed"


def test_websocket_lifecycle_and_reconnect(make_api):
    api, plat = make_api(step_delay_s=0.05)
    r = api.post("/api/incidents/simulate", {"scenarioId": "pool-exhaustion"})
    iid = r.json()["id"]
    seen = set()
    with api.c.websocket_connect(f"/ws/incidents/{iid}") as ws:
        assert ws.receive_json()["type"] == "hello"
        deadline = time.time() + 30
        while time.time() < deadline:
            m = ws.receive_json()
            seen.add(m["type"])
            if m["type"] == "incident" and m["incident"]["status"] == "awaiting_approval":
                break
    assert {"agent", "graph", "incident"} <= seen
    deadline = time.time() + 2
    while plat.hub.subscriber_count(iid) and time.time() < deadline:
        time.sleep(0.02)
    assert plat.hub.subscriber_count(iid) == 0  # disconnect cleans up
    with api.c.websocket_connect(f"/ws/incidents/{iid}") as ws2:  # reconnect picks up current state
        hello = ws2.receive_json()
        assert hello["type"] == "hello" and hello["status"] == "awaiting_approval"
    with pytest.raises(Exception):
        with api.c.websocket_connect("/ws/incidents/INC-9999"):
            pass


def test_empty_database(api):
    d = api.get("/api/dashboard").json()
    assert d["metrics"]["activeIncidents"] == 0 and d["incidents"] == [] and d["metrics"]["infrastructureHealthPct"] == 100
    assert all(s["state"] == "healthy" for s in d["services"])
    assert api.get("/api/dependencies").json()["incidentId"] is None
    rep = api.get("/api/reports/operations?from=2026-12-01&to=2026-12-07").json()
    assert len(rep["incidentFrequency"]) == 7 and sum(x["count"] for x in rep["incidentFrequency"]) == 0
    assert rep["rootCauseAccuracy"] == {"evaluated": 0, "correct": 0}
    assert len(api.get("/api/memory").json()) == 12
    assert api.get("/api/incidents/INC-0000").status_code == 404
    assert api.get("/api/reports/INC-0000").status_code == 404


def test_restart_persists_state_and_escalates_in_flight(tmp_path):
    from fastapi.testclient import TestClient
    from app.main import create_app
    from conftest import Api, make_settings

    s = make_settings(tmp_path)
    with TestClient(create_app(s)) as tc:
        a = Api(tc)
        iid, _ = a.run("pool-exhaustion")
    with TestClient(create_app(s)) as tc2:
        a2 = Api(tc2)
        assert a2.get(f"/api/incidents/{iid}").json()["incident"]["status"] == "awaiting_approval"  # persisted
        assert len(a2.get(f"/api/incidents/{iid}").json()["approvals"]) == 1
    slow = make_settings(tmp_path / "x" if (tmp_path / "x").mkdir() is None else tmp_path, step_delay_s=5.0, db_path=str(tmp_path / "slow.db"))
    with TestClient(create_app(slow)) as tc3:
        iid2 = Api(tc3).post("/api/incidents/simulate", {"scenarioId": "pool-exhaustion"}).json()["id"]
        time.sleep(0.2)
    with TestClient(create_app(slow)) as tc4:
        inc = Api(tc4).get(f"/api/incidents/{iid2}").json()["incident"]
        assert inc["status"] == "escalated"  # not silently resumed


def test_dashboard_with_incidents(api):
    iid, _ = api.run("pool-exhaustion")
    d = api.get("/api/dashboard").json()
    assert d["metrics"]["activeIncidents"] == 1 and d["metrics"]["criticalIncidents"] == 1
    assert d["metrics"]["infrastructureHealthPct"] < 100 and d["performance"] and len(d["performance"]) == 31
    assert any(n["title"].endswith("approval needed") for n in d["notifications"])
    assert d["agentActivity"] and d["activity"]


def test_operations_report_is_computed_from_real_runs(api):
    api.run("pool-exhaustion")
    api.run("payment-timeouts")
    today = time.strftime("%Y-%m-%d", time.gmtime())
    rep = api.get(f"/api/reports/operations?from={today}&to={today}").json()
    assert rep["incidentFrequency"][0]["count"] == 2
    assert rep["rootCauseAccuracy"] == {"evaluated": 2, "correct": 2}
    assert any(t["tool"] == "query_logs" or t["tool"] == "query_metrics" for t in rep["toolRecovery"])
    assert any(a["agentId"] == "dependency" and a["failures"] == 1 for a in rep["agentPerformance"])
    assert any("SYNTHETIC" in p for p in rep["provenance"])


def test_environments_without_adapter_are_refused(api):
    r = api.get("/api/dashboard", headers={"X-OpsPilot-Environment": "production"})
    assert r.status_code == 501 and "No telemetry adapter" in r.json()["detail"]
    r = api.post("/api/incidents/simulate", {"scenarioId": "pool-exhaustion"}, headers={"X-OpsPilot-Environment": "staging"})
    assert r.status_code == 501


def test_validation_errors_are_readable(api):
    r = api.post("/api/incidents/simulate", {})
    assert r.status_code == 422 and isinstance(r.json()["detail"], str)
    assert api.post("/api/incidents/simulate", {"scenarioId": "nope"}).status_code == 400
