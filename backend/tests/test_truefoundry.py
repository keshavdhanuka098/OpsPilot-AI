"""TrueFoundry MCP Tool Approval integration - UNIT/INTEGRATION tests against a MOCKED gateway.

`FakeGateway` reproduces only what TrueFoundry documents (https://www.truefoundry.com/docs/ai-gateway/mcp/mcp-tool-approval):
  * a gated tools/call is held and returns a successful result with _meta.approval_status="pending" + _meta.approval_request_id;
  * repeat calls by the same requester for the same tool reuse the pending request (regardless of arguments);
  * after approval the retried call runs the tool and the result carries _meta.approval_status="approved" (count-based, once);
  * after a denial/expiry the next call raises a NEW request.
It forwards released calls to OpsPilot's REAL /mcp endpoint in-process. Passing these tests proves OpsPilot's side of the contract
and its safety checks; it does NOT prove that a real TrueFoundry tenant behaves identically. See docs/TRUEFOUNDRY_LIVE_TEST.md.
"""
from __future__ import annotations

import json
import threading
import time

import httpx
import pytest
from fastapi.testclient import TestClient

from app.main import create_app
from app.platform import Platform
from conftest import Api, make_settings

MCP_TOKEN = "m" * 40
GW_TOKEN = "gw-secret-token-not-for-browsers"
GW_URL = "https://gateway.example.test/mcp/opspilot"
TOK = {"tokOp": ("bob", "operator"), "tokAp": ("alice", "approver"), "tokV": ("vic", "viewer")}
TF = dict(approval_backend="truefoundry", auth_mode="token", tokens=TOK, mcp_server_token=MCP_TOKEN, truefoundry_mcp_url=GW_URL, truefoundry_token=GW_TOKEN,
          truefoundry_poll_s=0.02, truefoundry_timeout_s=1.0, truefoundry_max_failures=3, tf_assert_once_validity=True, tf_assert_requester_not_approver=True)


def H(t):
    return {"Authorization": f"Bearer {t}"}


class FakeGateway(httpx.AsyncBaseTransport):
    def __init__(self):
        self.lock = threading.Lock()
        self.calls: list[dict] = []   # every JSON-RPC message received (with headers)
        self.app = None
        self.n = 0
        self.pending_id: str | None = None
        self.grants = 0
        self.fail: str | None = None        # "timeout" | "http500"
        self.fail_times = 10**9
        self.gated = True                   # False = approval policy missing: calls pass straight through
        self.explicit_status: str | None = None  # make the gateway answer with an explicit non-pending status
        self.bare_success = False           # answer every tools/call with a plain success and NO approval metadata
        self.statuses: dict[str, str] = {}

    # ---- human actions in the (fake) TrueFoundry UI
    def approve(self, rid: str | None = None):
        with self.lock:
            rid = rid or self.pending_id
            assert rid and self.statuses.get(rid) == "pending", f"nothing to approve ({rid})"
            self.statuses[rid] = "approved"
            self.grants += 1
            self.pending_id = None
            return rid

    def deny(self):
        with self.lock:
            rid = self.pending_id
            self.statuses[rid] = "denied"
            self.pending_id = None
            return rid

    def tool_calls(self):
        return [c for c in self.calls if c["body"].get("method") == "tools/call"]

    # ---- transport
    async def handle_async_request(self, request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content)
        with self.lock:
            self.calls.append(dict(headers=dict(request.headers), body=body, url=str(request.url)))
            fail = self.fail if body.get("method") == "tools/call" and self.fail_times > 0 else None
            if fail:
                self.fail_times -= 1
        if fail == "timeout":
            raise httpx.ReadTimeout("simulated gateway timeout", request=request)
        if fail == "http500":
            return httpx.Response(500, text="boom")
        m, rid = body.get("method"), body.get("id")
        if rid is None:
            return httpx.Response(202)
        if m == "initialize":
            return httpx.Response(200, json={"jsonrpc": "2.0", "id": rid, "result": {"protocolVersion": "2025-06-18", "capabilities": {"tools": {}}, "serverInfo": {"name": "tfy-gateway"}}}, headers={"mcp-session-id": "sess-1"})
        if m == "tools/list":
            return await self._forward(body)
        assert m == "tools/call", m
        return await self._tools_call(body)

    async def _forward(self, body: dict) -> httpx.Response:
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=self.app), base_url="http://opspilot") as c:
            r = await c.post("/mcp", json=body, headers={"Authorization": f"Bearer {MCP_TOKEN}"})
        return httpx.Response(r.status_code, json=r.json())

    def _pending_response(self, body: dict, rid: str) -> httpx.Response:
        return httpx.Response(200, json={"jsonrpc": "2.0", "id": body["id"], "result": {"content": [{"type": "text", "text": f"Approval pending for request {rid}. Awaiting human approval before execution."}], "isError": False,
                                                                                         "_meta": {"approval_status": "pending", "approval_request_id": rid, "reason": "Awaiting human approval before execution"}}})

    async def _tools_call(self, body: dict) -> httpx.Response:
        with self.lock:
            if self.bare_success:
                return httpx.Response(200, json={"jsonrpc": "2.0", "id": body["id"], "result": {"content": [{"type": "text", "text": "done"}], "isError": False}})
            if self.explicit_status:
                return httpx.Response(200, json={"jsonrpc": "2.0", "id": body["id"], "result": {"content": [{"type": "text", "text": "denied"}], "isError": True, "_meta": {"approval_status": self.explicit_status, "approval_request_id": "TFREQ-X"}}})
            if self.gated:
                if self.grants > 0:
                    self.grants -= 1
                    used = [k for k, v in self.statuses.items() if v == "approved"][-1:]
                elif self.pending_id:
                    return self._pending_response(body, self.pending_id)
                else:
                    self.n += 1
                    self.pending_id = f"TFREQ-{self.n:03d}"
                    self.statuses[self.pending_id] = "pending"
                    return self._pending_response(body, self.pending_id)
            else:
                used = []
        r = await self._forward(body)
        out = r.json()
        if self.gated and "result" in out:
            out["result"].setdefault("_meta", {}).update(approval_status="approved", approval_request_id=used[0] if used else "stale")
        return httpx.Response(200, json=out)


class Env:
    def __init__(self, tmp_path, **over):
        self.gw = FakeGateway()
        self.s = make_settings(tmp_path, **{**TF, **over})
        self.plat = Platform(self.s, gateway_transport=self.gw)
        self.app = create_app(self.s, self.plat)
        self.gw.app = self.app
        self.tc = TestClient(self.app)
        self.tc.__enter__()
        self.op = Api(self.tc, H("tokOp"))
        self.ap = Api(self.tc, H("tokAp"))

    def close(self):
        self.tc.__exit__(None, None, None)

    def incident(self, scenario="pool-exhaustion"):
        iid, det = self.op.run(scenario)
        return iid, det["approvals"][0]["id"]

    def approval(self, aid):
        return self.plat.store.get("approvals", aid)

    def wait_approval(self, aid, status, timeout=8):
        end = time.time() + timeout
        while time.time() < end:
            a = self.approval(aid)
            if a["status"] == status:
                return a
            time.sleep(0.01)
        raise AssertionError(f"approval {aid} stuck at {self.approval(aid)['status']} (wanted {status}); gateway={self.approval(aid).get('gatewayStatus')}; reason={self.approval(aid).get('failureReason')}")

    def wait_pending_seen(self, aid, timeout=8):
        end = time.time() + timeout
        while time.time() < end:
            if self.approval(aid).get("gatewayPendingSeenAt") and self.approval(aid).get("gatewayRequestId"):
                return self.approval(aid)
            time.sleep(0.01)
        raise AssertionError("gateway never reported pending")

    def mcp(self, method, params=None, token=MCP_TOKEN, rid=1):
        h = H(token) if token else {}
        return self.tc.post("/mcp", json={"jsonrpc": "2.0", "id": rid, "method": method, "params": params or {}}, headers=h)

    def call_tool(self, args, token=MCP_TOKEN):
        r = self.mcp("tools/call", {"name": "opspilot_execute_recovery", "arguments": args}, token)
        assert r.status_code == 200, r.text
        return r.json()["result"]

    def args_of(self, aid):
        return self.approval(aid)["gatewayArguments"]

    def audit_events(self, iid):
        return [r["event"] for r in self.plat.store.audit_rows(iid)]


@pytest.fixture
def env(tmp_path):
    made = []

    def make(**over):
        e = Env(tmp_path, **over)
        made.append(e)
        return e

    yield make
    for e in made:
        e.close()


# ================================================================== configuration
def test_unsafe_or_incomplete_truefoundry_configuration_refuses_to_start(tmp_path):
    for bad in (dict(mcp_server_token=""), dict(truefoundry_token=""), dict(truefoundry_mcp_url=""), dict(tf_assert_once_validity=False),
                dict(tf_assert_requester_not_approver=False), dict(auth_mode="dev", tokens={}), dict(mcp_server_token="short")):
        with pytest.raises(RuntimeError, match="not correctly configured"):
            create_app(make_settings(tmp_path, **{**TF, **bad}))
    create_app(make_settings(tmp_path, **TF)).state.platform.store.close()  # fully configured: starts


def test_local_backend_has_no_mcp_endpoint_and_is_unchanged(make_api):
    api, _ = make_api()
    assert api.post("/mcp", {"jsonrpc": "2.0", "id": 1, "method": "ping"}).status_code == 404


# ================================================================== MCP server surface
def test_mcp_server_exposes_recovery_tool_as_destructive_write(env):
    e = env()
    init = e.mcp("initialize", {"protocolVersion": "2025-06-18"}).json()["result"]
    assert init["capabilities"]["tools"] is not None and init["serverInfo"]["name"] == "opspilot-recovery"
    tools = e.mcp("tools/list").json()["result"]["tools"]
    assert [t["name"] for t in tools] == ["opspilot_execute_recovery"]
    ann = tools[0]["annotations"]
    assert ann["destructiveHint"] is True and ann["readOnlyHint"] is False  # makes it match the gateway's `destructive` approval scope
    assert set(tools[0]["inputSchema"]["required"]) == {"incidentId", "strategyId", "approvalId", "actionHash"}
    assert e.mcp("nope").json()["error"]["code"] == -32601
    assert e.tc.post("/mcp", json={"jsonrpc": "2.0", "method": "notifications/initialized"}, headers=H(MCP_TOKEN)).status_code == 202
    assert e.tc.get("/mcp", headers=H(MCP_TOKEN)).status_code == 405


def test_mcp_endpoint_rejects_callers_that_are_not_the_gateway(env):
    e = env()
    for tok in (None, "wrong", "tokAp", "tokOp"):  # includes valid OpsPilot USER tokens: those are not the gateway credential
        r = e.mcp("tools/list", token=tok)
        assert r.status_code == 401
    assert "mcp.unauthenticated" in [x["event"] for x in e.plat.store.audit_rows(None)]


# ================================================================== real gateway connection (documented configuration, mocked peer)
def test_client_speaks_the_documented_gateway_protocol_and_keeps_secrets_server_side(env):
    e = env()
    iid, aid = e.incident()
    a = e.wait_pending_seen(aid)
    msgs = [c["body"]["method"] for c in e.gw.calls]
    assert msgs[:3] == ["initialize", "notifications/initialized", "tools/call"]
    first = e.gw.tool_calls()[0]
    assert first["url"] == GW_URL
    assert first["headers"]["authorization"] == f"Bearer {GW_TOKEN}"
    assert "application/json" in first["headers"]["accept"] and "text/event-stream" in first["headers"]["accept"]
    assert first["headers"]["mcp-session-id"] == "sess-1"
    p = first["body"]["params"]
    assert p["name"] == "opspilot_execute_recovery"
    assert set(p["arguments"]) == {"incidentId", "strategyId", "approvalId", "actionHash", "actionSummary"}
    assert p["arguments"]["approvalId"] == aid and p["arguments"]["incidentId"] == iid and p["arguments"]["actionHash"] == a["actionHash"]
    assert {"strategy", "action", "steps", "rollback", "environment"} <= set(p["arguments"]["actionSummary"])
    time.sleep(0.1)
    calls = e.gw.tool_calls()
    assert len(calls) >= 2 and all(c["body"]["params"] == p for c in calls)  # every poll is the IDENTICAL call
    # nothing secret ever reaches the browser-facing API
    blob = json.dumps([e.op.get(f"/api/incidents/{iid}").json(), e.op.get("/api/health").json(), e.op.get("/api/dashboard").json()])
    for secret in (GW_TOKEN, MCP_TOKEN, "gatewayArguments"):
        assert secret not in blob


# ================================================================== pending
def test_pending_approval_does_not_execute_and_is_reported_as_waiting(env):
    e = env()
    iid, aid = e.incident()
    a = e.wait_pending_seen(aid)
    time.sleep(0.15)
    a = e.approval(aid)
    assert a["status"] == "pending" and a["gatewayStatus"] == "pending" and a["gatewayRequestId"] == "TFREQ-001" and a["polls"] >= 2
    inc = e.op.get(f"/api/incidents/{iid}").json()
    assert inc["incident"]["status"] == "awaiting_approval" and inc["execution"] is None
    view = inc["approvals"][0]
    assert view["backend"] == "truefoundry" and view["status"] == "pending" and view["gatewayRequestId"] == "TFREQ-001" and view["expiresAt"] > time.time() * 1000
    assert view["approverIdentity"] is None  # the documented tool response does not expose it; we do not invent one
    assert "gateway.approval_pending" in e.audit_events(iid)


# ================================================================== granted
def test_granted_approval_resumes_execution_only_after_the_real_decision(env):
    e = env()
    iid, aid = e.incident()
    e.wait_pending_seen(aid)
    assert e.plat.store.get("incidents", iid)["executionId"] is None
    e.gw.approve()
    a = e.wait_approval(aid, "approved")
    inc = e.op.wait(iid, until=("resolved", "failed", "escalated"))
    assert inc["incident"]["status"] == "resolved"
    a = e.approval(aid)
    assert a["consumedAt"] and a["decidedAuth"] == "truefoundry" and a["executionId"] == inc["execution"]["id"] and a["gatewayStatus"] == "approved"
    assert inc["execution"]["mode"] == "simulated" and inc["execution"]["approvalId"] == aid
    ev = e.audit_events(iid)
    assert ev.index("approval.approved") < ev.index("approval.consumed") < ev.index("execution.started")
    assert e.plat.store.verify_audit_chain()[0]


# ================================================================== rejected
def test_rejection_is_detected_from_the_documented_new_request_behaviour_and_escalates(env):
    e = env()
    iid, aid = e.incident()
    e.wait_pending_seen(aid)
    e.gw.deny()
    a = e.wait_approval(aid, "rejected")
    assert "new approval request" in a["failureReason"] and a["rejectionInferred"] is True and a["gatewayStatus"] == "denied_or_expired"
    inc = e.op.get(f"/api/incidents/{iid}").json()
    assert inc["incident"]["status"] == "escalated" and inc["execution"] is None
    # even if someone now approves the orphan request at the gateway, nothing runs: the ticket is dead and polling stopped
    e.gw.approve()
    time.sleep(0.2)
    assert e.plat.store.get("incidents", iid)["executionId"] is None
    refused = e.call_tool(e.args_of(aid))
    assert refused["isError"] and "rejected" in refused["content"][0]["text"]


def test_explicit_non_approval_status_from_gateway_is_never_treated_as_approval(env):
    e = env()
    e.gw.explicit_status = "denied"
    iid, aid = e.incident()
    a = e.wait_approval(aid, "rejected")
    assert a["gatewayStatus"] == "denied" and a["executionId"] is None
    assert e.op.get(f"/api/incidents/{iid}").json()["incident"]["status"] == "escalated"


# ================================================================== expired
def test_expired_approval_stops_polling_escalates_and_cannot_execute_later(env):
    e = env(approval_ttl_s=0.35)
    iid, aid = e.incident()
    e.wait_pending_seen(aid)
    a = e.wait_approval(aid, "expired")
    assert e.op.get(f"/api/incidents/{iid}").json()["approvals"][0]["status"] == "expired"
    assert e.op.get(f"/api/incidents/{iid}").json()["incident"]["status"] == "escalated"
    n = len(e.gw.tool_calls())
    time.sleep(0.15)
    assert len(e.gw.tool_calls()) == n  # no further gateway calls
    e.gw.approve()  # a human approves too late in TrueFoundry
    refused = e.call_tool(e.args_of(aid))
    assert refused["isError"] and "expired" in refused["content"][0]["text"]
    assert e.plat.store.get("incidents", iid)["executionId"] is None


# ================================================================== duplicate execution
def test_duplicate_execution_is_refused(env):
    e = env()
    iid, aid = e.incident()
    e.wait_pending_seen(aid)
    args = dict(e.args_of(aid))
    e.gw.approve()
    inc = e.op.wait(iid, until=("resolved",))
    exid = inc["execution"]["id"]
    again = e.call_tool(args)  # replay of the very same gateway-released call
    assert again["isError"] and "already been used" in again["content"][0]["text"]
    assert len(e.plat.store.list("executions", iid)) == 1 and e.plat.store.get("incidents", iid)["executionId"] == exid
    api_try = e.op.post("/api/recovery/execute", {"incidentId": iid, "strategyId": args["strategyId"], "approvalId": aid})
    assert api_try.status_code in (403, 409)
    assert e.ap.post("/api/recovery/execute", {"incidentId": iid, "strategyId": args["strategyId"], "approvalId": aid}).status_code in (403, 409)


# ================================================================== modified action hash
def test_modified_action_hash_in_the_call_is_refused(env):
    e = env()
    iid, aid = e.incident()
    e.wait_pending_seen(aid)
    forged = {**e.args_of(aid), "actionHash": "0" * 64}
    r = e.call_tool(forged)
    assert r["isError"] and "hash" in r["content"][0]["text"]
    a = e.approval(aid)
    assert a["status"] == "pending" and not a["consumedAt"] and e.plat.store.get("incidents", iid)["executionId"] is None


def test_action_changed_after_approval_was_requested_is_refused_even_though_the_gateway_approved(env):
    e = env()
    iid, aid = e.incident()
    e.wait_pending_seen(aid)
    sid = e.approval(aid)["strategyId"]
    e.plat.mut(iid, lambda d: next(c for c in d["candidates"] if c["id"] == sid)["steps"].append({"label": "Delete everything", "effect": False, "undo": None}))
    e.gw.approve()
    a = e.wait_approval(aid, "failed")
    assert "changed after" in a["failureReason"]
    assert e.plat.store.get("incidents", iid)["executionId"] is None and not a["consumedAt"]
    # refused by the handler's own recomputation BEFORE the ticket was ever marked approved (not merely caught later by consume())
    assert "approval.approved" not in e.audit_events(iid)


def test_ticket_for_another_incident_or_strategy_is_refused(env):
    e = env()
    i1, a1 = e.incident("pool-exhaustion")
    e.wait_pending_seen(a1)
    args = e.args_of(a1)
    for bad in ({**args, "incidentId": "INC-9999"}, {**args, "strategyId": "restart-service-orders"}, {**args, "approvalId": "APR-999"}):
        r = e.call_tool(bad)
        assert r["isError"]
    assert e.approval(a1)["status"] == "pending"


# ================================================================== gateway timeout / failure
def test_gateway_timeout_fails_closed_and_escalates(env):
    e = env()
    e.gw.fail = "timeout"
    iid, aid = e.incident()
    a = e.wait_approval(aid, "failed")
    assert "timeout" in a["failureReason"] and "3 attempts" in a["failureReason"]
    assert e.op.get(f"/api/incidents/{iid}").json()["incident"]["status"] == "escalated"
    assert e.plat.store.get("incidents", iid)["executionId"] is None
    assert e.audit_events(iid).count("gateway.call_failed") == 3


def test_transient_gateway_failure_is_retried_without_losing_the_request(env):
    e = env()
    e.gw.fail, e.gw.fail_times = "http500", 2
    iid, aid = e.incident()
    a = e.wait_pending_seen(aid)
    assert a["status"] == "pending"
    e.gw.approve()
    assert e.op.wait(iid, until=("resolved", "failed", "escalated"))["incident"]["status"] == "resolved"


def test_gateway_http_error_is_a_clear_failure(env):
    e = env()
    e.gw.fail = "http500"
    iid, aid = e.incident()
    assert e.wait_approval(aid, "failed")["failureReason"].startswith("TrueFoundry gateway failure")


# ================================================================== unauthorized approval
def test_nobody_can_approve_reject_or_execute_from_the_opspilot_api(env):
    e = env()
    iid, aid = e.incident()
    sid = e.approval(aid)["strategyId"]
    e.wait_pending_seen(aid)
    for api in (e.ap, e.op, Api(e.tc, H("tokV"))):
        for decision in ("approve", "reject"):
            r = api.post("/api/approvals", {"approvalId": aid, "decision": decision})
            assert r.status_code == 403, (decision, r.text)
    assert e.approval(aid)["status"] == "pending"
    for api in (e.ap, e.op):
        assert api.post("/api/recovery/execute", {"incidentId": iid, "strategyId": sid, "approvalId": aid}).status_code in (403, 409)
    assert e.plat.store.get("incidents", iid)["executionId"] is None
    assert any(x["event"] == "approval.denied" for x in e.plat.store.audit_rows(iid))


def test_forged_gateway_call_with_the_correct_secret_but_unseen_ticket_is_refused(env):
    """Defence in depth: even a caller holding the gateway credential cannot execute a ticket the gateway never held for approval."""
    e = env()
    e.plat.tf._task.cancel()  # no poller: the gateway is never asked, so the ticket can never be seen pending
    iid, aid = e.incident()
    time.sleep(0.05)
    a = e.plat.approvals.to_pending(aid)
    assert a["status"] == "pending" and not a.get("gatewayPendingSeenAt") and not e.gw.tool_calls()
    args = a["gatewayArguments"]
    e.plat.tf.active_id = aid
    r = e.call_tool(args)
    assert r["isError"] and "never reported" in r["content"][0]["text"]
    assert e.plat.store.get("incidents", iid)["executionId"] is None


def test_missing_gateway_policy_means_the_call_is_not_human_gated_and_nothing_runs(env):
    e = env()
    e.gw.gated = False  # policy not configured: the gateway forwards the call straight to OpsPilot with no pending state
    iid, aid = e.incident()
    a = e.wait_approval(aid, "failed")
    assert e.plat.store.get("incidents", iid)["executionId"] is None and not a["consumedAt"]
    assert "never reported" in a["failureReason"] or "no approval metadata" in a["failureReason"] or "refused" in a["failureReason"]
    assert e.op.get(f"/api/incidents/{iid}").json()["incident"]["status"] == "escalated"


def test_stale_grant_cannot_be_used_to_run_a_new_ticket(env):
    e = env()
    e.gw.grants = 1  # an old, never-used grant left in the gateway (e.g. approved after OpsPilot gave up on its ticket)
    iid, aid = e.incident()
    a = e.wait_approval(aid, "failed")
    assert "never reported" in a["failureReason"]
    assert e.gw.grants == 0 and e.plat.store.get("incidents", iid)["executionId"] is None  # grant burned, nothing executed
    # a fresh request now gets properly gated
    r = e.op.post("/api/approvals", {"decision": "request", "incidentId": iid, "strategyId": a["strategyId"]})
    assert r.status_code == 200
    e.wait_pending_seen(r.json()["id"])
    assert e.approval(r.json()["id"])["status"] == "pending"


# ================================================================== request-id collision / single flight / cancel
def test_only_one_approval_is_in_flight_and_others_wait_queued(env):
    e = env()
    i1, a1 = e.incident("pool-exhaustion")
    i2, a2 = e.incident("bad-deploy-order")
    e.wait_pending_seen(a1)
    time.sleep(0.1)
    assert e.approval(a2)["status"] == "queued" and not e.approval(a2).get("gatewayRequestId")
    assert {c["body"]["params"]["arguments"]["approvalId"] for c in e.gw.tool_calls()} == {a1}
    e.gw.approve()
    assert e.op.wait(i1, until=("resolved", "failed", "escalated"))["incident"]["status"] == "resolved"
    e.wait_pending_seen(a2)  # second one starts only now, with its own request
    assert e.approval(a2)["gatewayRequestId"] == "TFREQ-002"


def test_gateway_request_reuse_across_tickets_fails_closed(env):
    """TrueFoundry reuses one pending request per requester+tool. If it hands ticket B a request id that belongs to ticket A, the approver
    would be looking at A's arguments: B must not be executable."""
    e = env()
    i1, a1 = e.incident("pool-exhaustion")
    e.wait_pending_seen(a1)
    e.op.post("/api/approvals", {"approvalId": a1, "decision": "cancel"})  # A is cancelled locally; the gateway request stays pending
    assert e.approval(a1)["status"] == "cancelled"
    i2, a2 = e.incident("bad-deploy-order")
    b = e.wait_approval(a2, "failed")
    assert b["gatewayConflict"] and "TFREQ-001" in b["failureReason"] and "belongs to approval" in b["failureReason"]
    e.gw.approve()  # approver approves what they saw (A's arguments)
    time.sleep(0.2)
    assert e.plat.store.get("incidents", i2)["executionId"] is None and e.plat.store.get("incidents", i1)["executionId"] is None


def test_orphan_request_raised_after_a_denial_cannot_be_joined_by_the_next_ticket(env):
    """After a denial TrueFoundry raises a NEW request (carrying the denied ticket's arguments). It is not argument-bound, so if the next
    ticket joined it, an approver reviewing the OLD arguments would release the NEW action. The orphan id must count as a collision."""
    e = env()
    i1, a1 = e.incident("pool-exhaustion")
    e.wait_pending_seen(a1)
    e.gw.deny()
    first = e.wait_approval(a1, "rejected")
    orphan = first["orphanGatewayRequestId"]
    assert orphan and orphan != first["gatewayRequestId"]
    i2, a2 = e.incident("bad-deploy-order")
    b = e.wait_approval(a2, "failed")
    assert b["gatewayConflict"] and orphan in b["failureReason"] and "belongs to approval" in b["failureReason"]
    e.gw.approve()  # an approver approves the orphan they were shown (ticket 1's arguments)
    time.sleep(0.3)
    assert e.plat.store.get("incidents", i2)["executionId"] is None and e.plat.store.get("incidents", i1)["executionId"] is None


def _pending_ticket(e):
    iid, aid = e.incident()
    e.wait_pending_seen(aid)
    return iid, aid


def test_handler_refuses_a_ticket_that_was_not_issued_for_truefoundry(env):
    e = env()
    iid, aid = _pending_ticket(e)
    e.plat.approvals.patch(aid, backend="local")
    r = e.call_tool(e.args_of(aid))
    assert r["isError"] and "not issued for TrueFoundry" in r["content"][0]["text"]
    assert e.plat.store.get("incidents", iid)["executionId"] is None


def test_handler_refuses_a_ticket_that_is_not_the_single_in_flight_one(env):
    e = env()
    iid, aid = _pending_ticket(e)
    e.plat.tf.active_id = "APR-999"
    r = e.call_tool(e.args_of(aid))
    assert r["isError"] and "single in-flight" in r["content"][0]["text"]
    assert e.plat.store.get("incidents", iid)["executionId"] is None


def test_handler_refuses_a_ticket_flagged_with_a_gateway_collision(env):
    e = env()
    iid, aid = _pending_ticket(e)
    e.plat.approvals.patch(aid, gatewayConflict="request belongs to another ticket")
    r = e.call_tool(e.args_of(aid))
    assert r["isError"] and "collision" in r["content"][0]["text"]
    assert e.plat.store.get("incidents", iid)["executionId"] is None


def test_pending_result_without_a_request_id_fails_closed(env):
    """Without approval_request_id OpsPilot cannot correlate or collision-check the request, so it must not wait on it."""
    e = env()
    e.gw._pending_response = lambda body, rid: httpx.Response(200, json={"jsonrpc": "2.0", "id": body["id"], "result": {
        "content": [{"type": "text", "text": "pending"}], "isError": False, "_meta": {"approval_status": "pending"}}})
    iid, aid = e.incident()
    a = e.wait_approval(aid, "failed")
    assert "no approval_request_id" in a["failureReason"]
    assert e.plat.store.get("incidents", iid)["executionId"] is None


def test_cancel_stops_polling_escalates_and_blocks_later_gateway_approval(env):
    e = env()
    iid, aid = e.incident()
    e.wait_pending_seen(aid)
    assert Api(e.tc, H("tokV")).post("/api/approvals", {"approvalId": aid, "decision": "cancel"}).status_code == 403
    r = e.op.post("/api/approvals", {"approvalId": aid, "decision": "cancel"})
    assert r.status_code == 200 and r.json()["status"] == "cancelled"
    assert e.op.get(f"/api/incidents/{iid}").json()["incident"]["status"] == "escalated"
    time.sleep(0.1)
    n = len(e.gw.tool_calls())
    time.sleep(0.15)
    assert len(e.gw.tool_calls()) == n
    e.gw.approve()
    assert e.call_tool(e.args_of(aid))["isError"] and e.plat.store.get("incidents", iid)["executionId"] is None
    assert e.op.post("/api/approvals", {"approvalId": aid, "decision": "cancel"}).status_code == 409


# ================================================================== restart
def test_pending_approval_survives_a_backend_restart_and_still_requires_the_gateway(env, tmp_path):
    e = env()
    iid, aid = e.incident()
    e.wait_pending_seen(aid)
    gw = e.gw
    e.close()
    s = make_settings(tmp_path, **TF)
    plat = Platform(s, gateway_transport=gw)
    app = create_app(s, plat)
    gw.app = app
    with TestClient(app) as tc:
        end = time.time() + 5
        n0 = len(gw.tool_calls())
        while time.time() < end and len(gw.tool_calls()) == n0:
            time.sleep(0.01)
        assert len(gw.tool_calls()) > n0  # polling resumed
        assert plat.store.get("incidents", iid)["executionId"] is None
        rid = gw.pending_id
        gw.approve()
        end = time.time() + 8
        while time.time() < end and plat.store.get("incidents", iid)["incident"]["status"] != "resolved":
            time.sleep(0.02)
        assert plat.store.get("incidents", iid)["incident"]["status"] == "resolved" and rid == "TFREQ-001"


# ================================================================== layered checks (handler re-verifies what consume() also verifies)
def test_handler_refuses_an_approval_that_expired_between_poll_and_release(env):
    e = env()
    iid, aid = e.incident()
    e.wait_pending_seen(aid)
    e.plat.tf._task.cancel()  # freeze the poller so only the handler decides
    e.plat.store.update("approvals", aid, lambda d: d.update(expiresAt=int(time.time() * 1000) - 1))
    r = e.call_tool(e.args_of(aid))
    assert r["isError"] and "expired" in r["content"][0]["text"]
    assert e.plat.store.get("incidents", iid)["executionId"] is None and not e.approval(aid)["consumedAt"]


def test_a_plain_success_without_approval_metadata_is_never_accepted_as_approval(env):
    e = env()
    e.gw.bare_success = True  # gateway "succeeds" without ever holding the call
    iid, aid = e.incident()
    a = e.wait_approval(aid, "failed")
    assert "no approval metadata" in a["failureReason"] and "not human-gated" in a["failureReason"]
    assert e.plat.store.get("incidents", iid)["executionId"] is None and a["decidedBy"] is None


def test_tampered_hash_in_store_and_call_cannot_be_made_to_agree_with_the_incident(env):
    """Someone who rewrites the stored ticket hash AND sends the same forged hash still fails: the hash is recomputed from the incident."""
    e = env()
    iid, aid = e.incident()
    e.wait_pending_seen(aid)
    e.plat.tf._task.cancel()
    time.sleep(0.1)  # let the cancelled watcher's `finally` clear active_id before we set it
    e.plat.store.update("approvals", aid, lambda d: d.update(actionHash="f" * 64))
    e.plat.tf.active_id = aid
    r = e.call_tool({**e.args_of(aid), "actionHash": "f" * 64})
    assert r["isError"] and "changed after" in r["content"][0]["text"]
    assert e.plat.store.get("incidents", iid)["executionId"] is None
