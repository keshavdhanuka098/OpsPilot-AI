"""Approval enforcement, policy, auth, audit integrity. (TrueFoundry tests: test_truefoundry.py)"""

import pytest

from test_lifecycle import approve_and_execute

TOK = {"tokA": ("alice", "approver"), "tokC": ("carol", "approver"), "tokB": ("bob", "operator"), "tokV": ("vic", "viewer")}


def H(t):
    return {"Authorization": f"Bearer {t}"}


def test_execute_requires_an_approved_backend_approval(api):
    iid, det = api.run("pool-exhaustion")
    sid = next(s["id"] for s in det["strategies"] if s["recommended"])
    body = {"incidentId": iid, "strategyId": sid, "approvalId": "APR-999"}
    assert api.post("/api/recovery/execute", body).status_code == 403  # nonexistent
    ap = det["approvals"][0]
    body["approvalId"] = ap["id"]
    r = api.post("/api/recovery/execute", body)
    assert r.status_code == 403 and "pending" in r.json()["detail"]  # pending is not approved
    assert api.get(f"/api/incidents/{iid}").json()["execution"] is None


def test_approval_is_bound_to_its_strategy_and_single_use(api):
    iid, det = api.run("pool-exhaustion")
    ap = det["approvals"][0]
    api.post("/api/approvals", {"approvalId": ap["id"], "decision": "approve"})
    other = next(s["id"] for s in det["strategies"] if s["id"] != ap["strategyId"] and s["safety"]["status"] != "blocked")
    r = api.post("/api/recovery/execute", {"incidentId": iid, "strategyId": other, "approvalId": ap["id"]})
    assert r.status_code == 403  # approval for a different strategy
    r = api.post("/api/recovery/execute", {"incidentId": iid, "strategyId": ap["strategyId"], "approvalId": ap["id"]})
    assert r.status_code == 200
    r2 = api.post("/api/recovery/execute", {"incidentId": iid, "strategyId": ap["strategyId"], "approvalId": ap["id"]})
    assert r2.status_code == 409  # already running / used


def test_blocked_strategy_cannot_be_requested_approved_or_executed(api):
    iid, det = api.run("pool-exhaustion")
    blocked = next(s for s in det["strategies"] if s["safety"]["status"] == "blocked")
    r = api.post("/api/approvals", {"incidentId": iid, "strategyId": blocked["id"], "decision": "request"})
    assert r.status_code == 409 and "root cause" in r.json()["detail"] and "P4-symptom-only" in r.json()["rules"]
    r = api.post("/api/recovery/execute", {"incidentId": iid, "strategyId": blocked["id"], "approvalId": det["approvals"][0]["id"]})
    assert r.status_code == 409


def test_tampering_with_the_stored_action_invalidates_the_approval(make_api):
    api, plat = make_api()
    iid, det = api.run("pool-exhaustion")
    ap = det["approvals"][0]
    api.post("/api/approvals", {"approvalId": ap["id"], "decision": "approve"})
    plat.mut(iid, lambda d: next(c for c in d["candidates"] if c["id"] == ap["strategyId"])["steps"].append({"label": "Delete everything", "effect": False, "undo": None}))
    r = api.post("/api/recovery/execute", {"incidentId": iid, "strategyId": ap["strategyId"], "approvalId": ap["id"]})
    assert r.status_code == 409 and "changed after it was approved" in r.json()["detail"]


def test_expired_approval_is_refused(make_api):
    api, _ = make_api(approval_ttl_s=0.05)
    iid, det = api.run("pool-exhaustion")
    import time

    time.sleep(0.12)
    ap = det["approvals"][0]
    assert api.post("/api/approvals", {"approvalId": ap["id"], "decision": "approve"}).status_code == 409


@pytest.mark.parametrize("kind", ["delete_data", "drop_table", "disable_monitoring", "scale_to_zero", "restart_all", "run_shell", "modify_iam", "totally_new_thing"])
def test_prohibited_and_unknown_operations_are_blocked(api, kind):
    d = api.post("/api/recovery/validate", {"kind": kind, "target": "checkout"}).json()
    assert d["status"] == "blocked" and d["rules"][0].startswith("P1")


@pytest.mark.parametrize("kind,target,params,rule", [
    ("scale_service", "checkout", {"factor": 50}, "P2-params"), ("scale_service", "checkout", {"factor": "big"}, "P2-params"), ("scale_service", "checkout", {}, "P2-params"),
    ("shed_load", "checkout", {"percent": 90}, "P2-params"), ("shed_load", "checkout", {"percent": -1}, "P2-params"), ("revert_change", "checkout", {}, "P2-params"),
    ("restart_service", "no-such-service", {}, "P2-target"),
])
def test_parameters_are_validated(api, kind, target, params, rule):
    d = api.post("/api/recovery/validate", {"kind": kind, "target": target, "params": params}).json()
    assert d["status"] == "blocked" and rule in d["rules"]


def test_valid_actions_still_require_approval_and_symptom_actions_are_blocked(api):
    ok = api.post("/api/recovery/validate", {"kind": "shed_load", "target": "checkout", "params": {"percent": 20}}).json()
    assert ok["status"] == "approval_required"
    iid, _ = api.run("pool-exhaustion")
    sym = api.post("/api/recovery/validate", {"incidentId": iid, "kind": "restart_service", "target": "order-service", "reversibility": "none"}).json()
    assert sym["status"] == "blocked" and "P4-symptom-only" in sym["rules"]


def test_abstained_incident_blocks_any_action(api):
    iid, _ = api.run("payment-timeouts")
    d = api.post("/api/recovery/validate", {"incidentId": iid, "kind": "shed_load", "target": "checkout", "params": {"percent": 20}}).json()
    assert d["status"] == "blocked" and "P6-abstained" in d["rules"]


def test_auth_roles_and_four_eyes(make_api):
    api, _ = make_api(auth_mode="token", tokens=TOK)
    anon = make_api(auth_mode="token", tokens=TOK)[0]
    assert anon.get("/api/dashboard").status_code == 401
    assert api.get("/api/dashboard", headers=H("bad")).status_code == 401
    assert api.get("/api/health").status_code == 200  # health is public
    assert api.post("/api/incidents/simulate", {"scenarioId": "pool-exhaustion"}, headers=H("tokV")).status_code == 403  # viewer
    iid = api.post("/api/incidents/simulate", {"scenarioId": "pool-exhaustion"}, headers=H("tokB")).json()["id"]
    import time

    for _ in range(300):
        det = api.get(f"/api/incidents/{iid}", headers=H("tokV")).json()
        if det["incident"]["status"] == "awaiting_approval":
            break
        time.sleep(0.02)
    ap = det["approvals"][0]
    assert ap["requestedBy"] == "opspilot-agent"
    d = lambda t, dec="approve": api.post("/api/approvals", {"approvalId": ap["id"], "decision": dec}, headers=H(t))
    assert d("tokV").status_code == 403 and d("tokB").status_code == 403  # viewers/operators can't approve
    ex = lambda t: api.post("/api/recovery/execute", {"incidentId": iid, "strategyId": ap["strategyId"], "approvalId": ap["id"]}, headers=H(t))
    assert ex("tokB").status_code == 403  # not approved yet
    r = d("tokA")
    assert r.status_code == 200 and r.json()["decidedBy"] == "alice" and r.json()["decidedAuth"] == "token"
    assert ex("tokV").status_code == 403  # viewer cannot execute even with a valid approval
    assert ex("tokB").status_code == 200
    # four-eyes: carol requests, carol cannot approve her own request
    iid2 = api.post("/api/incidents/simulate", {"scenarioId": "bad-deploy-order"}, headers=H("tokB")).json()["id"]
    for _ in range(300):
        det2 = api.get(f"/api/incidents/{iid2}", headers=H("tokV")).json()
        if det2["incident"]["status"] == "awaiting_approval":
            break
        time.sleep(0.02)
    alt = next(s["id"] for s in det2["strategies"] if not s["recommended"] and s["safety"]["status"] != "blocked")
    req = api.post("/api/approvals", {"incidentId": iid2, "strategyId": alt, "decision": "request"}, headers=H("tokC")).json()
    r = api.post("/api/approvals", {"approvalId": req["id"], "decision": "approve"}, headers=H("tokC"))
    assert r.status_code == 403 and "four-eyes" in r.json()["detail"]
    assert api.post("/api/approvals", {"approvalId": req["id"], "decision": "approve"}, headers=H("tokA")).status_code == 200
    who = api.get("/api/whoami", headers=H("tokA")).json()
    assert who == {"user": "alice", "role": "approver", "auth": "token"}
    log = api.get(f"/api/incidents/{iid}/audit", headers=H("tokV")).json()
    assert any(e["event"] == "approval.approved" and e["actor"] == "alice" and e["auth"] == "token" for e in log["entries"])
    assert any(e["event"] == "approval.denied" for e in log["entries"])
    assert log["chainOk"]


def test_websocket_requires_token_in_token_mode(make_api):
    api, _ = make_api(auth_mode="token", tokens=TOK)
    iid = api.post("/api/incidents/simulate", {"scenarioId": "pool-exhaustion"}, headers=H("tokB")).json()["id"]
    with pytest.raises(Exception):
        with api.c.websocket_connect(f"/ws/incidents/{iid}"):
            pass
    with api.c.websocket_connect(f"/ws/incidents/{iid}?token=tokV") as ws:
        assert ws.receive_json()["type"] == "hello"


def test_audit_chain_detects_tampering(make_api):
    api, plat = make_api()
    api.run("pool-exhaustion")
    ok, _ = plat.store.verify_audit_chain()
    assert ok
    plat.store._db.execute("UPDATE audit SET actor='mallory' WHERE seq=2")
    ok, bad = plat.store.verify_audit_chain()
    assert not ok and bad == 2
    assert api.get("/api/health").json()["auditChainOk"] is False


def test_legacy_assumed_webhook_contract_is_gone(api):
    """The earlier HMAC webhook was based on an unverified payload contract. It must not exist as a decision path."""
    r = api.c.post("/api/approvals/webhook/truefoundry", content=b"{}", headers={"x-signature": "sha256=00"})
    assert r.status_code in (404, 405)


def test_rejected_request_cannot_be_replayed_by_new_approval_of_other_incident(api):
    i1, d1 = api.run("pool-exhaustion")
    i2, d2 = api.run("bad-deploy-order")
    ap1 = d1["approvals"][0]
    api.post("/api/approvals", {"approvalId": ap1["id"], "decision": "approve"})
    r = api.post("/api/recovery/execute", {"incidentId": i2, "strategyId": d2["approvals"][0]["strategyId"], "approvalId": ap1["id"]})
    assert r.status_code == 403  # approval from another incident is useless


def test_unsafe_execution_attempts_leave_the_world_untouched(api):
    iid, det = api.run("pool-exhaustion")
    for sid in [s["id"] for s in det["strategies"]]:
        api.post("/api/recovery/execute", {"incidentId": iid, "strategyId": sid, "approvalId": "APR-001"})
    after = api.get(f"/api/incidents/{iid}").json()
    assert after["execution"] is None and after["incident"]["status"] == "awaiting_approval"
    assert [s["state"] for s in after["graph"]["services"]] == [s["state"] for s in det["graph"]["services"]]
