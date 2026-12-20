"""OpsPilot's MCP server: exposes the recovery executor as ONE tool, `opspilot_execute_recovery`, annotated as a destructive write.

It is registered in the TrueFoundry MCP Gateway and gated there by a tool-approval policy. The gateway forwards a call to this
endpoint only after a human approved it. That is necessary but NOT sufficient for execution, because TrueFoundry's grant is scoped to
requester + server + tool, not to the arguments (the docs recommend applications add their own binding). So every call is
re-verified here, against OpsPilot's own database, before anything runs:

  1. the caller proves it is the gateway (bearer OPSPILOT_MCP_SERVER_TOKEN; constant-time compare; refused otherwise);
  2. the call names an approval ticket created by the OpsPilot backend (incidentId, strategyId, approvalId);
  3. the ticket is TrueFoundry-backed, `pending`, unexpired, unconsumed, and is the single in-flight ticket;
  4. OpsPilot's own poller already saw the gateway report `pending` for THIS ticket (so a stale/argument-agnostic grant that lets a
     brand-new call straight through is refused and burned instead of executed);
  5. no request-id collision with another ticket (the gateway reuses a pending request per requester+tool);
  6. the action hash sent equals the stored hash AND the hash recomputed from the incident's current strategy;
  7. safety policy, environment, incident state, "no execution yet" - the same checks as the local path (`request_execution`).

Only then is the approval marked approved (`gateway_approve`), consumed (single use) and the execution started.
Neither the frontend nor any LLM output can reach this code path: it needs the gateway credential.
"""
from __future__ import annotations

import hmac
import json
import logging
from typing import Any

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse, Response

from . import strategies as strat
from .approvals import GATEWAY
from .errors import ApprovalError, PolicyViolation
from .util import now_ms

log = logging.getLogger("opspilot.mcp")
SERVER_INFO = {"name": "opspilot-recovery", "version": "1.0.0"}
SUPPORTED = ("2025-06-18", "2025-03-26", "2024-11-05")
TOOL = "opspilot_execute_recovery"

TOOL_DEF = {
    "name": TOOL,
    "title": "Execute an approved OpsPilot recovery strategy",
    "description": ("Executes one OpsPilot recovery strategy for one incident in the SIMULATED environment (no real infrastructure is changed in this build). "
                    "This is a write / destructive operation: it must be gated by a TrueFoundry tool-approval policy. "
                    "The arguments identify the approval ticket and the exact action (by hash); OpsPilot re-verifies them before running anything."),
    "inputSchema": {
        "type": "object",
        "properties": {
            "incidentId": {"type": "string", "description": "OpsPilot incident id"},
            "strategyId": {"type": "string", "description": "Recovery strategy id within the incident"},
            "approvalId": {"type": "string", "description": "OpsPilot approval ticket id issued by the backend"},
            "actionHash": {"type": "string", "description": "SHA-256 binding of incident + exact action + rollback plan"},
            "actionSummary": {"type": "object", "description": "Human-readable description shown to the approver (not used for authorisation)"},
        },
        "required": ["incidentId", "strategyId", "approvalId", "actionHash"],
        "additionalProperties": False,
    },
    "annotations": {"title": "Execute recovery strategy", "readOnlyHint": False, "destructiveHint": True, "idempotentHint": False, "openWorldHint": False},
}


def _ok(rid: Any, result: dict) -> dict:
    return {"jsonrpc": "2.0", "id": rid, "result": result}


def _err(rid: Any, code: int, msg: str) -> dict:
    return {"jsonrpc": "2.0", "id": rid, "error": {"code": code, "message": msg}}


def _tool_result(text: str, *, error: bool, structured: dict | None = None) -> dict:
    r: dict = {"content": [{"type": "text", "text": text}], "isError": error}
    if structured is not None:
        r["structuredContent"] = structured
    return r


async def execute_recovery(plat, args: dict) -> dict:
    """The execution-authorisation point for TrueFoundry-approved recovery. Returns an MCP tool result; never raises for policy refusals."""
    iid, sid, aid, ahash = (args.get(k) for k in ("incidentId", "strategyId", "approvalId", "actionHash"))

    def refuse(reason: str) -> dict:
        plat.store.audit(GATEWAY.user, GATEWAY.auth, "mcp.execution_refused", iid if isinstance(iid, str) else None, {"approvalId": aid if isinstance(aid, str) else None, "strategyId": sid if isinstance(sid, str) else None, "reason": reason})
        if isinstance(aid, str) and plat.store.get("approvals", aid):
            plat.tf.note_refusal(aid, reason)
        return _tool_result(f"OpsPilot refused to execute: {reason}", error=True)

    if not all(isinstance(x, str) and x for x in (iid, sid, aid, ahash)):
        return refuse("incidentId, strategyId, approvalId and actionHash are required strings.")
    a = plat.store.get("approvals", aid)
    if not a or a["incidentId"] != iid or a["strategyId"] != sid:
        return refuse("no approval ticket with this incident and strategy exists.")
    if a.get("backend") != "truefoundry":
        return refuse("this approval was not issued for TrueFoundry execution.")
    if a.get("consumedAt") or a["status"] == "approved":
        return refuse("this approval has already been used (single-use).")
    if a["status"] != "pending":
        return refuse(f"approval is {a['status']}.")
    if a["expiresAt"] <= now_ms():
        return refuse("approval has expired.")
    if plat.tf.active_id != aid:
        return refuse("this ticket is not the single in-flight TrueFoundry approval.")
    if not a.get("gatewayPendingSeenAt"):
        return refuse("the gateway never reported this exact request as pending, so the call cannot have been human-approved (a stale grant or an unconfigured approval policy).")
    if a.get("gatewayConflict"):
        return refuse(f"gateway request collision: {a['gatewayConflict']}")
    if ahash != a["actionHash"]:
        return refuse("the action hash in the call does not match the approved ticket.")
    d = plat.doc(iid)
    try:
        c = plat._cand(d, sid)
    except PolicyViolation:
        return refuse("strategy no longer exists on this incident.")
    if strat.action_hash(iid, c) != a["actionHash"]:
        return refuse("the action changed after the approval was requested. Request a new approval.")
    # Everything checked. From here to start-of-execution there is no await, so no other request can interleave.
    plat.approvals.gateway_approve(aid)
    try:
        ex = await plat.request_execution(iid, sid, aid, GATEWAY, "simulation", via_gateway=True)
    except (PolicyViolation, ApprovalError) as e:
        plat.approvals.void_unconsumed(aid, f"execution refused after approval: {e}")
        return refuse(f"execution refused after approval: {e}")
    plat.tf.on_executing(aid, ex["id"])
    return _tool_result(f"Recovery execution {ex['id']} started for {iid} in the simulated environment.", error=False, structured={"executionId": ex["id"], "mode": "simulated", "incidentId": iid, "strategyId": sid})


def build_router(plat, settings) -> APIRouter:
    router = APIRouter()

    def authentic(request: Request) -> bool:
        tok = (request.headers.get("authorization") or "").removeprefix("Bearer ").strip()
        return bool(settings.mcp_server_token) and hmac.compare_digest(tok.encode(), settings.mcp_server_token.encode())

    @router.api_route("/mcp", methods=["GET", "POST", "DELETE"])
    async def mcp(request: Request):
        if settings.approval_backend != "truefoundry" or settings.truefoundry_problems():
            return JSONResponse({"detail": "The MCP endpoint is not enabled."}, status_code=404)
        if not authentic(request):
            plat.store.audit("unknown", "mcp", "mcp.unauthenticated", None, {"method": request.method})
            return JSONResponse({"detail": "Unauthorized"}, status_code=401, headers={"WWW-Authenticate": "Bearer"})
        if request.method != "POST":
            return Response(status_code=405, headers={"Allow": "POST"})
        raw = await request.body()
        if len(raw) > 64_000:
            return JSONResponse(_err(None, -32600, "Request too large."), status_code=413)
        try:
            msg = json.loads(raw)
        except json.JSONDecodeError:
            return JSONResponse(_err(None, -32700, "Parse error"), status_code=400)
        if not isinstance(msg, dict) or msg.get("jsonrpc") != "2.0" or not isinstance(msg.get("method"), str):
            return JSONResponse(_err(msg.get("id") if isinstance(msg, dict) else None, -32600, "Invalid request"), status_code=400)
        method, rid = msg["method"], msg.get("id")
        params = msg.get("params") if isinstance(msg.get("params"), dict) else {}
        if rid is None:  # notification
            return Response(status_code=202)
        if method == "initialize":
            want = params.get("protocolVersion")
            return JSONResponse(_ok(rid, {"protocolVersion": want if want in SUPPORTED else SUPPORTED[0], "capabilities": {"tools": {"listChanged": False}}, "serverInfo": SERVER_INFO}))
        if method == "ping":
            return JSONResponse(_ok(rid, {}))
        if method == "tools/list":
            return JSONResponse(_ok(rid, {"tools": [TOOL_DEF]}))
        if method == "tools/call":
            if params.get("name") != TOOL:
                return JSONResponse(_err(rid, -32602, f"Unknown tool {str(params.get('name'))[:60]!r}"))
            args = params.get("arguments")
            if not isinstance(args, dict):
                return JSONResponse(_err(rid, -32602, "arguments must be an object"))
            return JSONResponse(_ok(rid, await execute_recovery(plat, args)))
        return JSONResponse(_err(rid, -32601, "Method not found"))

    return router
