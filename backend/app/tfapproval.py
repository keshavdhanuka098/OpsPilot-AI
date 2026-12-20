"""TrueFoundry MCP Tool Approval coordinator.

How a recovery approval works with the TrueFoundry backend (all of it documented behaviour, see docs/TRUEFOUNDRY.md):

  1. OpsPilot creates a local approval *ticket* (status queued) bound to incident, strategy and action hash.
  2. This coordinator sends a gated `tools/call` for `opspilot_execute_recovery` through the MCP Gateway, with the ticket in the
     arguments. The gateway holds the call, creates an approval request and notifies approvers. We get back a SUCCESSFUL result
     whose `_meta.approval_status` is `pending` - that is a distinct "waiting" state, not success and not failure.
  3. We re-send the identical call every TRUEFOUNDRY_POLL_INTERVAL seconds (the documented way to learn the outcome; repeat calls
     reuse the pending request). The decision is made by a human in TrueFoundry.
  4. On approval the gateway forwards the call to OpsPilot's /mcp endpoint, whose handler re-verifies everything (mcp_server.py) and
     only then marks the ticket approved, consumes it and starts the execution. That handler is the only execution authority.

TrueFoundry documents no API to read a decision, so we never "poll a status endpoint" and never accept a decision callback.
The decision is observed only as the outcome of the real gated call. Rejection is detected from the documented behaviour that after a
denial or expiry the next call raises a NEW request (a changed `approval_request_id`), or from an explicit non-pending approval_status.

Single flight: grants and pending requests are per requester+tool (not per arguments), so only ONE ticket is ever in flight; others
wait as `queued`. A request-id seen on another ticket is treated as a collision and fails closed.
"""
from __future__ import annotations

import asyncio
import logging

import httpx

from . import strategies as strat
from .approvals import SYSTEM, TERMINAL
from .config import Settings
from .gateway import GatewayError, GatewayResult, McpGatewayClient
from .util import now_ms

log = logging.getLogger("opspilot.tf")


class TFCoordinator:
    def __init__(self, plat, settings: Settings, transport: httpx.AsyncBaseTransport | None = None):
        self.plat, self.s = plat, settings
        self.enabled = settings.approval_backend == "truefoundry"
        self.client: McpGatewayClient | None = None
        if self.enabled:
            self.client = McpGatewayClient(settings.truefoundry_mcp_url, settings.truefoundry_token, timeout_s=settings.truefoundry_timeout_s, transport=transport)
        self.active_id: str | None = None
        self._task: asyncio.Task | None = None
        self._wake: asyncio.Event | None = None

    # ------------------------------------------------------------------ lifecycle
    def start(self) -> None:
        if not self.enabled or self._task:
            return
        self._wake = asyncio.Event()
        self._task = asyncio.get_running_loop().create_task(self._run())
        self.kick()  # resumes queued/pending tickets that survived a restart

    async def stop(self) -> None:
        if self._task:
            self._task.cancel()
            try:
                await self._task
            except (asyncio.CancelledError, Exception):
                pass
            self._task = None
        if self.client:
            await self.client.aclose()

    def kick(self) -> None:
        if self._wake is not None:
            self._wake.set()

    # ------------------------------------------------------------------ submission
    def submit(self, ap: dict, cand: dict, incident_title: str) -> None:
        """Called right after approvals.request(). Fixes the gateway arguments once so every poll is the identical call."""
        if not self.enabled or ap.get("gatewayArguments") or ap["status"] not in ("queued", "pending"):
            return
        spec = strat.action_spec(cand)
        args = dict(incidentId=ap["incidentId"], strategyId=ap["strategyId"], approvalId=ap["id"], actionHash=ap["actionHash"],
                    actionSummary=dict(incident=incident_title, strategy=cand["name"], action=cand["action"], steps=spec["steps"], rollback=cand["rollback_note"],
                                       reversibility=cand["reversibility"], environment="simulation (no real infrastructure is changed)", requestedBy=ap["requestedBy"],
                                       approvalExpiresAtMs=ap["expiresAt"]))
        self.plat.approvals.patch(ap["id"], gatewayArguments=args)
        self.kick()

    # ------------------------------------------------------------------ hooks used by the MCP handler
    def note_refusal(self, approval_id: str, reason: str) -> None:
        a = self.plat.store.get("approvals", approval_id)
        if a and a["status"] in ("queued", "pending"):
            self.plat.approvals.patch(approval_id, lastRefusal=reason[:300])

    def on_executing(self, approval_id: str, execution_id: str) -> None:
        doc = self.plat.approvals.patch(approval_id, executionId=execution_id, gatewayStatus="approved")
        self._emit(doc)

    # ------------------------------------------------------------------ main loop
    def _emit(self, doc: dict) -> None:
        self.plat.pub(doc["incidentId"], {"type": "approval", "approval": self.plat.approvals.public(doc)})

    def _next(self) -> str | None:
        live = [a for a in self.plat.store.list("approvals") if a.get("backend") == "truefoundry" and a["status"] in ("queued", "pending") and a.get("gatewayArguments")]
        for a in sorted(live, key=lambda x: x["requestedAt"]):
            if a["expiresAt"] <= now_ms():
                self._end(a["id"], "expired", "The approval window elapsed before TrueFoundry reported an approval.")
                continue
            return a["id"]
        return None

    def _end(self, approval_id: str, status: str, reason: str, *, extra: dict | None = None) -> None:
        assert status in TERMINAL
        if extra:
            self.plat.approvals.patch(approval_id, **extra)
        doc = self.plat.approvals.terminate(approval_id, status, reason, SYSTEM)
        if doc:
            self.plat.after_approval_ended(doc)

    async def _run(self) -> None:
        assert self._wake is not None
        while True:
            aid = self._next()
            if aid is None:
                self._wake.clear()
                if self._next() is None:
                    await self._wake.wait()
                continue
            self.active_id = aid
            try:
                await self._watch(aid)
            except asyncio.CancelledError:
                raise
            except Exception as e:  # never leave a ticket spinning after an unexpected bug: fail closed
                log.exception("approval watcher crashed")
                self._end(aid, "failed", f"Internal error while waiting for TrueFoundry: {type(e).__name__}")
            finally:
                self.active_id = None

    async def _watch(self, aid: str) -> None:
        assert self.client is not None
        a = self.plat.approvals.to_pending(aid)
        self._emit(a)
        self.plat.activity(a["incidentId"], "info", f"{a['incidentId']}: waiting for TrueFoundry approval ({aid})", f"{aid}-tf-wait")
        failures = 0
        while True:
            a = self.plat.store.get("approvals", aid)
            if a is None or a["status"] != "pending":
                return  # decided/cancelled/failed elsewhere (e.g. the authenticated handler approved it, or an operator cancelled)
            if a["expiresAt"] <= now_ms():
                self._end(aid, "expired", "The approval window elapsed before TrueFoundry reported an approval.")
                return
            try:
                res = await self.client.call_tool(self.s.truefoundry_tool_name, a["gatewayArguments"])
            except GatewayError as e:
                cur = self.plat.store.get("approvals", aid)
                if cur and cur["status"] == "approved":
                    return  # the handler already authorised and started execution; only the reply was lost
                failures += 1
                self.plat.store.audit(SYSTEM.user, SYSTEM.auth, "gateway.call_failed", a["incidentId"], {"approvalId": aid, "kind": e.kind, "error": str(e)[:200], "consecutive": failures})
                if failures >= max(1, self.s.truefoundry_max_failures):
                    self._end(aid, "failed", f"TrueFoundry gateway {'timeout' if e.kind == 'timeout' else 'failure'} after {failures} attempts: {e}")
                    return
                await asyncio.sleep(min(self.s.truefoundry_poll_s, 0.5 * 2 ** failures))
                continue
            failures = 0
            if await self._handle(aid, a, res):
                return
            await asyncio.sleep(self.s.truefoundry_poll_s)

    async def _handle(self, aid: str, a: dict, res: GatewayResult) -> bool:
        """Returns True when this ticket needs no more polling."""
        iid, now = a["incidentId"], now_ms()
        cur = self.plat.store.get("approvals", aid) or a
        if cur["status"] != "pending":  # the handler (or a cancel) moved it while our call was in flight
            if cur["status"] == "approved":
                self._emit(self.plat.approvals.patch(aid, gatewayStatus="approved", gatewayApprovalSeenAt=cur.get("gatewayApprovalSeenAt") or now))
            return True
        if res.kind == "pending":
            rid = res.request_id
            if not rid:
                self._end(aid, "failed", "The gateway's pending response carried no approval_request_id, so OpsPilot cannot correlate or safely track it.")
                return True
            if cur.get("gatewayRequestId") and cur["gatewayRequestId"] != rid:
                # Documented: after a denial or expiry the next call raises a NEW request. It also (documented) notifies approvers again.
                self._end(aid, "rejected", "The gateway raised a new approval request instead of the original one. TrueFoundry does this after the previous request was denied or expired. "
                          "OpsPilot treats this as NOT approved. A new orphan request may be pending in TrueFoundry; an approver should deny it.",
                          extra=dict(gatewayStatus="denied_or_expired", orphanGatewayRequestId=rid, rejectionInferred=True))
                return True
            clash = next((x["id"] for x in self.plat.store.list("approvals") if x["id"] != aid and rid in (x.get("gatewayRequestId"), x.get("orphanGatewayRequestId"))), None)  # orphan = request raised after another ticket's denial/expiry: it carries THAT ticket's arguments
            if clash:
                msg = f"TrueFoundry reused pending request {rid} that belongs to approval {clash}. The approver would be reviewing different arguments. Ask an approver to deny it in TrueFoundry, then request approval again."
                self.plat.store.audit(SYSTEM.user, SYSTEM.auth, "gateway.request_collision", iid, {"approvalId": aid, "otherApprovalId": clash, "gatewayRequestId": rid})
                self._end(aid, "failed", msg, extra=dict(gatewayConflict=msg, gatewayRequestId=rid))
                return True
            first = not cur.get("gatewayPendingSeenAt")
            doc = self.plat.approvals.patch(aid, gatewayRequestId=rid, gatewayStatus="pending", gatewayPendingSeenAt=cur.get("gatewayPendingSeenAt") or now, gatewayLastPolledAt=now, polls=(cur.get("polls") or 0) + 1)
            if first:
                self.plat.store.audit(SYSTEM.user, SYSTEM.auth, "gateway.approval_pending", iid, {"approvalId": aid, "gatewayRequestId": rid, "meta": res.meta})
                self.plat.activity(iid, "warning", f"{iid}: TrueFoundry approval request {rid} is pending", f"{aid}-tf-pend")
            self._emit(doc)
            return False
        # Anything other than "pending" is an outcome of the gated call.
        self.plat.store.audit(SYSTEM.user, SYSTEM.auth, "gateway.outcome", iid, {"approvalId": aid, "kind": res.kind, "approvalStatus": res.approval_status, "isError": res.is_error, "meta": res.meta, "text": res.text[:300]})
        if res.kind == "approved":
            # The gateway released the call and OpsPilot's handler ran, but the handler did not authorise it. Never trust the gateway's word alone.
            self._end(aid, "failed", "TrueFoundry reported the call as approved, but OpsPilot's own verification did not authorise execution. Nothing was executed.")
        elif res.kind == "denied":
            s = (res.approval_status or "").lower()
            self._end(aid, "expired" if "expir" in s or "timeout" in s else "rejected", f"TrueFoundry reported approval status '{res.approval_status}'.", extra=dict(gatewayStatus=res.approval_status))
        elif res.kind == "tool_error":
            self._end(aid, "failed", f"The OpsPilot tool refused or failed after the gateway released the call: {res.text or 'no detail'}", extra=dict(gatewayStatus=res.approval_status))
        elif res.kind == "no_approval_metadata":
            self._end(aid, "failed", "The gateway returned a result with no approval metadata. The approval policy for this tool is not active, so the call was not human-gated. "
                      "OpsPilot refused to treat it as approved; fix the policy in TrueFoundry (docs/TRUEFOUNDRY.md).")
        else:  # rpc_error: e.g. unknown tool name / server not registered. Permanent, not retryable.
            self._end(aid, "failed", f"The gateway rejected the call: {res.text}")
        return True
