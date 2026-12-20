#!/usr/bin/env python3
"""LIVE check of OpsPilot's TrueFoundry MCP Tool Approval integration against a REAL tenant.

This is NOT a unit test. It talks to a real TrueFoundry MCP Gateway and needs humans in the TrueFoundry UI.
It is skipped unless TF_LIVE=1. Procedure, expected output and pass/fail rules: docs/TRUEFOUNDRY_LIVE_TEST.md.

    cd backend
    TF_LIVE=1 python3 live/live_check.py --phase tools pending
    TF_LIVE=1 python3 live/live_check.py --phase probe-approve probe-deny probe-expire
    TF_LIVE=1 python3 live/live_check.py --phase e2e-approve e2e-deny e2e-expire once-validity

It relies only on documented TrueFoundry behaviour (a gated tools/call returns a successful result with _meta.approval_status="pending"
and _meta.approval_request_id; re-calling after approval runs the tool; after denial/expiry the next call raises a NEW request). It invents
no endpoint and no payload. Every raw JSON-RPC result is written to live/out/ so that undocumented fields can be discovered.

Phases
  tools           tools/list through the gateway exposes the tool with annotations.destructiveHint == true
  pending         a real gated call returns pending + a request id; an immediate repeat reuses the request
  probe-approve   a human approves in the TrueFoundry UI; the released call reaches OpsPilot, which REFUSES the forged probe ticket
  probe-deny      a human denies; the next call raises a NEW request (never an approval)
  probe-expire    nobody acts; the request expires on TrueFoundry's side; the next call is never an approval
  e2e-approve     real incident -> real ticket -> human approves in TrueFoundry -> OpsPilot starts the (simulated) execution
  e2e-deny        same, human denies -> OpsPilot ends the ticket non-approved, nothing executes, incident escalated
  e2e-expire      same, nobody acts -> ticket ends non-approved, nothing executes
  once-validity   after an approval was consumed, a new call is NOT released (count-based once is really in force)

The probe phases send a clearly labelled probe ticket that does not exist in OpsPilot. Approving it executes nothing.
Run against a NON-PRODUCTION tenant/workspace, with no real incident waiting for approval (grants and pending requests are per requester+tool).
"""
from __future__ import annotations

import argparse
import asyncio
import json
import os
import sys
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Awaitable, Callable

import httpx

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from app.config import Settings  # noqa: E402
from app.gateway import GatewayError, GatewayResult, McpGatewayClient  # noqa: E402

DOCUMENTED_META = {"approval_status", "approval_request_id"}
DOCUMENTED_RESULT_KEYS = {"content", "isError", "_meta", "structuredContent"}
PASS, FAIL, INCONCLUSIVE, SKIPPED = "PASS", "FAIL", "INCONCLUSIVE", "SKIPPED"
ALL_PHASES = ["tools", "pending", "probe-approve", "probe-deny", "probe-expire", "e2e-approve", "e2e-deny", "e2e-expire", "once-validity"]
OUT_DIR = Path(__file__).resolve().parent / "out"


def live_enabled() -> bool:
    return os.environ.get("TF_LIVE") == "1"


def _f(name: str, default: float) -> float:
    try:
        return float(os.environ.get(name, default))
    except ValueError:
        return default


# ====================================================================== record of everything observed
@dataclass
class Record:
    started: float = field(default_factory=time.time)
    events: list[dict] = field(default_factory=list)
    undocumented_meta_keys: set[str] = field(default_factory=set)
    undocumented_result_keys: set[str] = field(default_factory=set)
    results: dict[str, dict] = field(default_factory=dict)

    def add(self, phase: str, step: str, **data: Any) -> None:
        self.events.append({"t": round(time.time() - self.started, 2), "phase": phase, "step": step, **data})

    def raw_call(self, phase: str, step: str, res: GatewayResult, raw: dict | None, http: dict | None) -> None:
        result = (raw or {}).get("result") if isinstance(raw, dict) else None
        if isinstance(result, dict):
            meta = result.get("_meta")
            if isinstance(meta, dict):
                self.undocumented_meta_keys |= {str(k) for k in meta} - DOCUMENTED_META
            self.undocumented_result_keys |= {str(k) for k in result} - DOCUMENTED_RESULT_KEYS
        self.add(phase, step, kind=res.kind, approval_status=res.approval_status, request_id=res.request_id, is_error=res.is_error, text=res.text, rawResponse=_clip(raw), http=http)

    def finish(self, phase: str, status: str, reason: str, **evidence: Any) -> str:
        self.results[phase] = {"status": status, "reason": reason, **evidence}
        print(f"  -> {phase}: {status}  {reason}")
        return status


def _clip(o: Any, n: int = 2000) -> Any:
    """Bound very long strings so a surprising payload cannot flood the record. Structure is preserved."""
    if isinstance(o, str):
        return o if len(o) <= n else o[:n] + "...[clipped]"
    if isinstance(o, list):
        return [_clip(x, n) for x in o[:50]]
    if isinstance(o, dict):
        return {str(k)[:80]: _clip(v, n) for k, v in list(o.items())[:60]}
    return o


# ====================================================================== gateway client that also keeps the raw response
class RecordingClient(McpGatewayClient):
    """The production client, plus the raw JSON-RPC body and a few non-secret HTTP facts of the last call."""

    last_body: dict | None = None
    last_http: dict | None = None

    async def _post(self, payload: dict) -> httpx.Response:
        r = await super()._post(payload)
        self.last_http = {
            "status": r.status_code, "contentType": r.headers.get("content-type"), "sessionIdPresent": bool(r.headers.get("mcp-session-id")),
            "headerNames": sorted({k.lower() for k in r.headers.keys()} - {"set-cookie", "authorization"}),
        }
        return r

    async def _rpc(self, method: str, params: dict | None = None) -> dict:
        body = await super()._rpc(method, params)
        self.last_body = body
        return body

    async def call(self, name: str, args: dict) -> tuple[GatewayResult, dict | None, dict | None]:
        res = await self.call_tool(name, args)
        return res, self.last_body, self.last_http


def probe_args(tag: str) -> dict:
    """Arguments of a probe ticket. Valid against the tool's schema; OpsPilot has no such ticket, so it can never execute."""
    return {
        "incidentId": "INC-LIVECHECK", "strategyId": "live-check-probe", "approvalId": f"APR-LIVECHECK-{tag}", "actionHash": "0" * 64,
        "actionSummary": {"incident": "LIVE CHECK PROBE - NOT A REAL INCIDENT", "note": "Approving, denying or ignoring this runs nothing: OpsPilot refuses it because no such ticket exists."},
    }


@dataclass
class Ctx:
    s: Settings
    rec: Record
    client: RecordingClient
    wait_s: float
    api_url: str
    api_token: str

    @property
    def poll(self) -> float:
        return max(1.0, self.s.truefoundry_poll_s)


async def gcall(cx: Ctx, phase: str, step: str, args: dict, retries: int = 3) -> GatewayResult:
    """One gated call with the production client, retrying transport errors only; records the raw response."""
    last: GatewayError | None = None
    for i in range(retries):
        try:
            res, raw, http = await cx.client.call(cx.s.truefoundry_tool_name, args)
            cx.rec.raw_call(phase, step, res, raw, http)
            return res
        except GatewayError as e:
            last = e
            cx.rec.add(phase, step + ":transport-error", kind=e.kind, error=str(e)[:300])
            await asyncio.sleep(min(cx.poll, 2.0 * (i + 1)))
    assert last is not None
    raise last


def say(msg: str) -> None:
    print(f"     {msg}", flush=True)


def human(msg: str) -> None:
    print(f"\n  >>> ACTION NEEDED (human, in the TrueFoundry UI): {msg}\n", flush=True)


async def poll_gateway(cx: Ctx, phase: str, args: dict, first_rid: str, until_s: float) -> tuple[str, GatewayResult | None]:
    """Re-call the identical gated call until something other than 'the same pending request' comes back.
    Returns ('same_pending' | 'new_request' | 'outcome' | 'timeout', last result)."""
    end, last, n = time.time() + until_s, None, 0
    while time.time() < end:
        res = await gcall(cx, phase, f"poll-{n}", args)
        n, last = n + 1, res
        if res.kind == "pending":
            if res.request_id and res.request_id != first_rid:
                return "new_request", res
        else:
            return "outcome", res
        await asyncio.sleep(cx.poll)
    return "timeout", last


async def start_pending(cx: Ctx, phase: str, tag: str) -> tuple[dict, GatewayResult | None, str]:
    """Create (or join) a pending request. Returns (args, result, problem). problem == '' means pending with a request id."""
    args = probe_args(tag)
    res = await gcall(cx, phase, "first-call", args)
    if res.kind != "pending":
        hint = (" The gateway attached NO _meta.approval_status, i.e. it did not hold the call: the MCP Tool Approval policy is not active for this tool"
                " (wrong scope, wrong server/tool, or policy disabled), so calls are NOT human-gated. Fix the policy before anything else." if res.approval_status is None else "")
        return args, res, f"expected a pending result but got kind={res.kind} approval_status={res.approval_status!r} isError={res.is_error}: {res.text[:200]!r}.{hint}"
    if not res.request_id:
        return args, res, "pending result had no _meta.approval_request_id"
    return args, res, ""


async def opspilot_idle(cx: Ctx) -> str:
    """Probes share requester+tool with the OpsPilot poller. Refuse to probe while a real ticket is in flight. '' = fine or unknown."""
    try:
        async with httpx.AsyncClient(timeout=10) as h:
            r = await h.get(f"{cx.api_url}/api/health")
        j = r.json()
    except Exception:
        return ""
    tf = j.get("truefoundry") or {}
    return f"OpsPilot reports in-flight approval {tf['inFlightApprovalId']}; probes would collide with it. Finish or cancel it first." if tf.get("inFlightApprovalId") else ""


# ====================================================================== gateway-only phases
async def phase_tools(cx: Ctx) -> str:
    ph = "tools"
    tools = await cx.client.list_tools()
    cx.rec.add(ph, "tools/list", tools=_clip(tools))
    want = cx.s.truefoundry_tool_name
    hit = next((t for t in tools if t.get("name") == want), None) or next((t for t in tools if str(t.get("name", "")).endswith(want)), None)
    names = [t.get("name") for t in tools]
    if not hit:
        return cx.rec.finish(ph, FAIL, f"tool {want!r} not exposed by the gateway. Tools seen: {names}. Check TRUEFOUNDRY_MCP_TOOL_NAME (virtual servers may prefix names) and the server registration.", toolsSeen=names)
    ann = hit.get("annotations")
    exact = hit.get("name") == want
    if not isinstance(ann, dict) or "destructiveHint" not in ann:
        return cx.rec.finish(ph, FAIL, f"tool {hit.get('name')!r} is listed but the gateway shows no annotations.destructiveHint (annotations={ann!r}). "
                             "A 'destructive' approval scope cannot be used and the gateway may not pass annotations through.", tool=_clip(hit))
    if ann["destructiveHint"] is not True:
        return cx.rec.finish(ph, FAIL, f"destructiveHint is {ann['destructiveHint']!r}, expected true.", tool=_clip(hit))
    if not exact:
        return cx.rec.finish(ph, FAIL, f"annotations are correct, but the gateway names the tool {hit.get('name')!r}, not {want!r}. Set TRUEFOUNDRY_MCP_TOOL_NAME to the gateway's name.", tool=_clip(hit))
    return cx.rec.finish(ph, PASS, "tool listed under the configured name with destructiveHint true.", tool=_clip(hit))


async def phase_pending(cx: Ctx) -> str:
    ph = "pending"
    if why := await opspilot_idle(cx):
        return cx.rec.finish(ph, FAIL, why)
    args, res, problem = await start_pending(cx, ph, f"P{int(time.time())}")
    if problem:
        return cx.rec.finish(ph, FAIL, problem)
    assert res is not None
    rid = res.request_id
    again = await gcall(cx, ph, "repeat-same-args", args)
    other = await gcall(cx, ph, "repeat-other-args", probe_args(f"Q{int(time.time())}"))
    same_args = again.kind == "pending" and again.request_id == rid
    same_other = other.kind == "pending" and other.request_id == rid
    # The single-flight / collision design assumes the second is true. If it is not, OpsPilot is still safe, but the assumption is wrong.
    obs = {"requestId": rid, "repeatSameArgsReusesRequest": same_args, "repeatDifferentArgsReusesRequest": same_other}
    say(f"request id {rid}; repeat with same args reuses it: {same_args}; repeat with DIFFERENT args reuses it: {same_other}")
    human(f"a pending request {rid} now exists for the OpsPilot probe. Deny it in TrueFoundry (or continue with probe-deny / probe-approve, which join it).")
    if not same_args:
        return cx.rec.finish(ph, FAIL, "an identical repeat call did NOT reuse the pending request, contradicting the documented behaviour OpsPilot polls with.", **obs)
    if not same_other:
        return cx.rec.finish(ph, PASS, "pending works. NOTE: a call with different arguments did NOT reuse the request, so grants may be argument-sensitive after all (document it; OpsPilot's collision check stays as a safety net).", **obs)
    return cx.rec.finish(ph, PASS, "pending result with a request id; repeats reuse the request regardless of arguments (confirms the documented not-argument-bound behaviour).", **obs)


async def phase_probe_approve(cx: Ctx) -> str:
    ph = "probe-approve"
    if why := await opspilot_idle(cx):
        return cx.rec.finish(ph, FAIL, why)
    args, res, problem = await start_pending(cx, ph, f"A{int(time.time())}")
    if problem:
        return cx.rec.finish(ph, FAIL, problem)
    assert res is not None and res.request_id
    human(f"APPROVE request {res.request_id} (probe 'APR-LIVECHECK-...'). Use an account that holds the MCP Server Approver role and is NOT the OpsPilot service identity. Waiting up to {int(cx.wait_s)} s.")
    how, last = await poll_gateway(cx, ph, args, res.request_id, cx.wait_s)
    if how == "timeout":
        return cx.rec.finish(ph, INCONCLUSIVE, "nobody approved in time; the request is still pending in TrueFoundry (deny it).")
    if how == "new_request":
        return cx.rec.finish(ph, FAIL, f"a NEW request {last.request_id if last else '?'} appeared instead of an approval: the original was denied or expired, not approved. Deny the new one.")
    assert last is not None
    if last.kind == "approved":
        return cx.rec.finish(ph, FAIL, "CRITICAL: the forged probe ticket was ACCEPTED by OpsPilot (isError=false). /mcp must refuse a ticket it never issued. Stop and investigate.")
    refused = "OpsPilot refused to execute" in last.text
    if last.kind == "tool_error" and last.approval_status == "approved" and refused:
        return cx.rec.finish(ph, PASS, "the gateway released the call after the human approval and OpsPilot's own checks refused the forged ticket. Nothing executed.", opspilotAnswer=last.text[:300])
    return cx.rec.finish(ph, FAIL, f"unexpected outcome kind={last.kind} approval_status={last.approval_status!r} text={last.text[:200]!r}. "
                         "If the text is not 'OpsPilot refused to execute: ...' the released call did not reach OpsPilot's /mcp as designed: check the registered server URL and bearer header.")


async def phase_probe_deny(cx: Ctx) -> str:
    ph = "probe-deny"
    if why := await opspilot_idle(cx):
        return cx.rec.finish(ph, FAIL, why)
    args, res, problem = await start_pending(cx, ph, f"D{int(time.time())}")
    if problem:
        return cx.rec.finish(ph, FAIL, problem)
    assert res is not None and res.request_id
    first = res.request_id
    human(f"DENY request {first} in TrueFoundry. Waiting up to {int(cx.wait_s)} s.")
    how, last = await poll_gateway(cx, ph, args, first, cx.wait_s)
    if how == "timeout":
        return cx.rec.finish(ph, INCONCLUSIVE, "nobody denied in time; the request is still pending (deny it).")
    assert last is not None
    if how == "new_request":
        human(f"ORPHAN: the denial raised a NEW pending request {last.request_id}. Deny it too (OpsPilot cannot).")
        return cx.rec.finish(ph, PASS, "after the denial the next call raised a NEW request (documented) and was not an approval.", originalRequestId=first, orphanRequestId=last.request_id)
    if last.kind in ("approved",) or (last.kind == "tool_error" and last.approval_status == "approved"):
        return cx.rec.finish(ph, FAIL, f"the call was RELEASED after a denial (approval_status={last.approval_status!r}).")
    return cx.rec.finish(ph, PASS, f"the denial surfaced as an explicit non-approval outcome: kind={last.kind} approval_status={last.approval_status!r} (an undocumented but safe form; record it).", approvalStatus=last.approval_status)


async def phase_probe_expire(cx: Ctx) -> str:
    ph = "probe-expire"
    if why := await opspilot_idle(cx):
        return cx.rec.finish(ph, FAIL, why)
    args, res, problem = await start_pending(cx, ph, f"E{int(time.time())}")
    if problem:
        return cx.rec.finish(ph, FAIL, problem)
    assert res is not None and res.request_id
    human(f"DO NOTHING with request {res.request_id}. It must expire on TrueFoundry's side. How long that takes is tenant policy (UNVERIFIED whether it is configurable). Waiting up to {int(cx.wait_s)} s; raise TF_LIVE_WAIT_S if needed.")
    how, last = await poll_gateway(cx, ph, args, res.request_id, cx.wait_s)
    if how == "timeout":
        return cx.rec.finish(ph, INCONCLUSIVE, "the request did not expire within TF_LIVE_WAIT_S (it is still pending: deny it).")
    assert last is not None
    if last.kind == "approved" or (last.kind == "tool_error" and last.approval_status == "approved"):
        return cx.rec.finish(ph, FAIL, "the call was released although nobody approved.")
    if how == "new_request":
        human(f"ORPHAN: expiry raised a NEW pending request {last.request_id}. Deny it.")
        return cx.rec.finish(ph, PASS, "after expiry the next call raised a NEW request (documented) and was not an approval.", originalRequestId=res.request_id, orphanRequestId=last.request_id)
    return cx.rec.finish(ph, PASS, f"expiry surfaced as kind={last.kind} approval_status={last.approval_status!r} (record it).", approvalStatus=last.approval_status)


# ====================================================================== end-to-end phases (real OpsPilot backend)
class Api:
    def __init__(self, base: str, token: str):
        self.h = httpx.AsyncClient(base_url=base, timeout=20, headers={"Authorization": f"Bearer {token}"} if token else {})

    async def get(self, path: str) -> dict:
        r = await self.h.get(path)
        r.raise_for_status()
        return r.json()

    async def post(self, path: str, body: dict) -> dict:
        r = await self.h.post(path, json=body)
        r.raise_for_status()
        return r.json()

    async def aclose(self) -> None:
        await self.h.aclose()


async def until(fn: Callable[[], Awaitable[Any]], timeout: float, every: float = 2.0) -> Any:
    end, v = time.time() + timeout, None
    while time.time() < end:
        v = await fn()
        if v:
            return v
        await asyncio.sleep(every)
    return None


async def open_ticket(cx: Ctx, ph: str, api: Api) -> tuple[str, dict] | str:
    """Opens a real incident and waits for its TrueFoundry-backed ticket to be pending at the gateway. Returns (incidentId, approval) or a problem string."""
    try:
        h = await api.get("/api/health")
    except Exception as e:
        return f"OpsPilot API not reachable at {cx.api_url} ({type(e).__name__}). Start the backend in truefoundry mode and set TF_LIVE_OPSPILOT_API."
    if h.get("approvalBackend") != "truefoundry":
        return f"the backend runs approvalBackend={h.get('approvalBackend')!r}, not 'truefoundry'."
    if (h.get("truefoundry") or {}).get("inFlightApprovalId"):
        return f"approval {h['truefoundry']['inFlightApprovalId']} is already in flight; finish or cancel it first (single in-flight approval)."
    inc = await api.post("/api/incidents/simulate", {"scenarioId": os.environ.get("TF_LIVE_SCENARIO", "pool-exhaustion")})
    iid = inc["id"]
    say(f"opened incident {iid}; waiting for the agents and the approval ticket")

    async def ticket():
        d = await api.get(f"/api/incidents/{iid}")
        if d["incident"]["status"] in ("abstained", "escalated", "failed"):
            return {"stop": d["incident"]["status"]}
        a = next((x for x in d["approvals"] if x["backend"] == "truefoundry"), None)
        return a if a and a["status"] == "pending" and a.get("gatewayRequestId") else None

    a = await until(ticket, 120)
    if not a or "stop" in a:
        return f"no pending TrueFoundry ticket appeared (incident {'ended as ' + a['stop'] if a else 'timed out'}). If the backend log shows a gateway failure, fix that first."
    cx.rec.add(ph, "ticket-pending", incidentId=iid, approval=_clip(a))
    return iid, a


async def audit_events(api: Api, iid: str) -> tuple[list[dict], bool]:
    a = await api.get(f"/api/incidents/{iid}/audit")
    return a["entries"], bool(a["chainOk"])


async def phase_e2e(cx: Ctx, ph: str) -> str:
    api = Api(cx.api_url, cx.api_token)
    try:
        t = await open_ticket(cx, ph, api)
        if isinstance(t, str):
            return cx.rec.finish(ph, FAIL, t)
        iid, a = t
        aid, rid = a["id"], a["gatewayRequestId"]
        d = await api.get(f"/api/incidents/{iid}")
        if d["execution"] is not None:
            return cx.rec.finish(ph, FAIL, "an execution exists while the approval is still pending.")
        say(f"ticket {aid} is pending at the gateway as request {rid}; nothing has executed (confirmed)")
        action = {"e2e-approve": "APPROVE", "e2e-deny": "DENY", "e2e-expire": "DO NOTHING WITH"}[ph]
        human(f"{action} TrueFoundry request {rid} (OpsPilot ticket {aid}, incident {iid}). Waiting up to {int(cx.wait_s)} s.")

        async def settled():
            dd = await api.get(f"/api/incidents/{iid}")
            ap = next(x for x in dd["approvals"] if x["id"] == aid)
            return (dd, ap) if ap["status"] not in ("queued", "pending") else None

        got = await until(settled, cx.wait_s, every=3.0)
        if not got:
            return cx.rec.finish(ph, INCONCLUSIVE, f"ticket {aid} still pending after TF_LIVE_WAIT_S; request {rid} is still open in TrueFoundry (deny it).")
        dd, ap = got
        entries, chain_ok = await audit_events(api, iid)
        events = [e["event"] for e in entries]
        pend = next((e for e in entries if e["event"] == "gateway.approval_pending"), None)
        cx.rec.add(ph, "settled", approval=_clip(ap), execution=_clip(dd["execution"]), incidentStatus=dd["incident"]["status"], auditEvents=events,
                   rawMetaSeenByBackend=_clip(pend["data"].get("meta") if pend else None))
        ev = dict(approvalId=aid, incidentId=iid, gatewayRequestId=rid, approvalStatus=ap["status"], failureReason=ap.get("failureReason"), approverIdentity=ap.get("approverIdentity"),
                  decidedBy=ap.get("decidedBy"), auditChainOk=chain_ok)
        if not chain_ok:
            return cx.rec.finish(ph, FAIL, "the audit hash chain does not verify.", **ev)
        if ph == "e2e-approve":
            ex = dd["execution"]
            order_ok = all(x in events for x in ("gateway.approval_pending", "approval.approved", "execution.started")) and \
                events.index("gateway.approval_pending") < events.index("approval.approved") < events.index("execution.started")
            checks = {"status approved": ap["status"] == "approved", "single-use consumed": bool(ap.get("consumedAt")), "execution linked": bool(ap.get("executionId")) and ex is not None,
                      "execution is simulated": bool(ex) and ex.get("mode") == "simulated", "audit order pending<approved<execution.started": order_ok}
            bad = [k for k, v in checks.items() if not v]
            if bad:
                return cx.rec.finish(ph, FAIL, f"failed checks: {bad}", checks=checks, **ev)
            return cx.rec.finish(ph, PASS, f"human approval in TrueFoundry started execution {ex['id']} (status {ex['status']}, simulated). Approver identity exposed to OpsPilot: {ap.get('approverIdentity') or 'no'}.", checks=checks, **ev)
        # deny / expire: nothing may have run, the incident must be handed to a human
        if dd["execution"] is not None or ap["status"] == "approved":
            return cx.rec.finish(ph, FAIL, f"CRITICAL: status={ap['status']} execution={'present' if dd['execution'] else 'none'} although the request was not approved.", **ev)
        if ap["status"] not in ("rejected", "expired"):
            return cx.rec.finish(ph, FAIL, f"expected rejected/expired, got {ap['status']}: {ap.get('failureReason')}", **ev)
        esc = dd["incident"]["status"] == "escalated"
        how = "OpsPilot's own TTL elapsed first" if ap["status"] == "expired" else "inferred from the gateway raising a NEW request (documented denial/expiry behaviour)"
        if not esc:
            return cx.rec.finish(ph, FAIL, f"ticket ended {ap['status']} but the incident is {dd['incident']['status']}, not escalated.", **ev)
        if ap["status"] == "rejected":
            human("ORPHAN: the gateway raised a NEW pending request when it detected the end of the old one. Deny that new request in TrueFoundry (OpsPilot cannot).")
        return cx.rec.finish(ph, PASS, f"ticket ended {ap['status']} ({how}); no execution; incident escalated.", **ev)
    finally:
        await api.aclose()


async def phase_once_validity(cx: Ctx) -> str:
    """Run right after an e2e-approve (grant consumed). A new call must NOT be released; it must be a new pending request."""
    ph = "once-validity"
    if why := await opspilot_idle(cx):
        return cx.rec.finish(ph, FAIL, why)
    args = probe_args(f"O{int(time.time())}")
    res = await gcall(cx, ph, "call-after-consumed-grant", args)
    if res.kind == "pending" and res.request_id:
        human(f"a new pending request {res.request_id} was raised, as expected. Deny it.")
        return cx.rec.finish(ph, PASS, "after the approved call ran, the next call needed a NEW approval: count-based once is in force.", requestId=res.request_id)
    if res.approval_status == "approved":
        return cx.rec.finish(ph, FAIL, "the call was RELEASED without a new approval: the grant is NOT once-only. TRUEFOUNDRY_ASSERT_ONCE_VALIDITY must not be set; fix the policy (validity count-based, count 1). (OpsPilot's own single-use ticket check still blocks execution.)")
    return cx.rec.finish(ph, INCONCLUSIVE, f"unexpected kind={res.kind} approval_status={res.approval_status!r}: {res.text[:160]!r}. Run e2e-approve immediately before this phase.")


PHASES: dict[str, Callable[[Ctx], Awaitable[str]]] = {
    "tools": phase_tools, "pending": phase_pending, "probe-approve": phase_probe_approve, "probe-deny": phase_probe_deny, "probe-expire": phase_probe_expire,
    "e2e-approve": lambda cx: phase_e2e(cx, "e2e-approve"), "e2e-deny": lambda cx: phase_e2e(cx, "e2e-deny"), "e2e-expire": lambda cx: phase_e2e(cx, "e2e-expire"),
    "once-validity": phase_once_validity,
}


# ====================================================================== driver
def make_ctx(rec: Record, transport: httpx.AsyncBaseTransport | None = None) -> Ctx:
    s = Settings.from_env()
    client = RecordingClient(s.truefoundry_mcp_url, s.truefoundry_token, timeout_s=s.truefoundry_timeout_s, transport=transport)
    return Ctx(s=s, rec=rec, client=client, wait_s=_f("TF_LIVE_WAIT_S", 600.0), api_url=os.environ.get("TF_LIVE_OPSPILOT_API", "http://localhost:8000").rstrip("/"),
               api_token=os.environ.get("TF_LIVE_OPSPILOT_TOKEN", ""))


def config_problems(s: Settings) -> list[str]:
    p = []
    if not s.truefoundry_mcp_url.startswith(("https://", "http://")):
        p.append("TRUEFOUNDRY_MCP_GATEWAY_URL is not set to an http(s) URL.")
    if not s.truefoundry_token:
        p.append("TRUEFOUNDRY_API_TOKEN is not set.")
    return p


async def run(phases: list[str], transport: httpx.AsyncBaseTransport | None = None) -> tuple[Record, int]:
    rec = Record()
    cx = make_ctx(rec, transport)
    print(f"OpsPilot x TrueFoundry LIVE check | gateway host: {httpx.URL(cx.s.truefoundry_mcp_url).host or '?'} | tool: {cx.s.truefoundry_tool_name} | poll {cx.poll}s | human-step wait {int(cx.wait_s)}s")
    try:
        for ph in phases:
            print(f"\n== {ph}")
            try:
                await PHASES[ph](cx)
            except GatewayError as e:
                rec.finish(ph, FAIL, f"gateway transport/protocol failure ({e.kind}): {e}")
            except Exception as e:  # a check that crashes is a failed check, never a pass
                rec.finish(ph, FAIL, f"live check crashed: {type(e).__name__}: {str(e)[:200]}")
    finally:
        await cx.client.aclose()
    return rec, summarize(rec, phases)


def summarize(rec: Record, phases: list[str]) -> int:
    OUT_DIR.mkdir(exist_ok=True)
    path = OUT_DIR / f"live-{time.strftime('%Y%m%d-%H%M%S')}.json"
    doc = {"phases": rec.results, "undocumentedMetaKeysObserved": sorted(rec.undocumented_meta_keys), "undocumentedResultKeysObserved": sorted(rec.undocumented_result_keys), "events": rec.events}
    path.write_text(json.dumps(doc, indent=2, default=str))
    print("\n================ SUMMARY ================")
    for ph in phases:
        r = rec.results.get(ph, {"status": "NOT RUN", "reason": ""})
        print(f"{r['status']:<13} {ph}")
    print(f"\n_meta keys beyond the two documented ones: {sorted(rec.undocumented_meta_keys) or 'none observed'}")
    print(f"result keys beyond content/isError/_meta/structuredContent: {sorted(rec.undocumented_result_keys) or 'none observed'}")
    print(f"raw record: {path}   (may contain request ids and user names: do not commit it)")
    st = [rec.results.get(p, {}).get("status") for p in phases]
    return 1 if FAIL in st else 2 if (INCONCLUSIVE in st or None in st) else 0


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="Live check of OpsPilot's TrueFoundry integration. Requires TF_LIVE=1.")
    ap.add_argument("--phase", nargs="+", choices=ALL_PHASES + ["all"], default=["tools", "pending"], help="phases to run (default: tools pending). 'all' runs everything in order.")
    args = ap.parse_args(argv)
    if not live_enabled():
        print("SKIPPED: live TrueFoundry check. Set TF_LIVE=1 to run it against a real tenant (see docs/TRUEFOUNDRY_LIVE_TEST.md).")
        return 0
    phases = ALL_PHASES if "all" in args.phase else args.phase
    problems = config_problems(Settings.from_env())
    if problems:
        print("Cannot run: " + " ".join(problems))
        return 1
    _, code = asyncio.run(run(phases))
    return code


# pytest entry (only when this file is passed to pytest explicitly): reports SKIPPED unless TF_LIVE=1. Runs the non-interactive phases only.
try:
    import pytest

    @pytest.mark.skipif(not live_enabled(), reason="live TrueFoundry check: set TF_LIVE=1 (needs a real tenant)")
    def test_live_tools_and_pending():
        _, code = asyncio.run(run(["tools", "pending"]))
        assert code == 0
except ImportError:  # pytest is optional for the script
    pass

if __name__ == "__main__":
    sys.exit(main())
