"""Approval gateway. The ONLY place approval state changes. The frontend can request, cancel and display approvals,
but nothing it sends can mark an approval as approved, and nothing an LLM returns can either.

Backends
--------
local        approvals are decided through POST /api/approvals by an authenticated approver (four-eyes enforced).
truefoundry  approval is TrueFoundry's documented MCP Tool Approval: OpsPilot issues a gated `tools/call` through the MCP
             Gateway (see tfapproval.py). A human decides in TrueFoundry. This API can NOT approve or reject such an
             approval. The only transition to "approved" is `gateway_approve`, reached from the authenticated /mcp tool
             handler after every backend check passed (mcp_server.py). There is no webhook decision path: TrueFoundry
             documents no decision-callback payload, so none is accepted.

Statuses: queued -> pending -> approved(consumed) | rejected | expired | cancelled | failed
"""
from __future__ import annotations

from dataclasses import dataclass

from .config import Settings
from .db import Store
from .errors import ApprovalError
from .util import now_ms

ROLE_RANK = {"viewer": 0, "operator": 1, "approver": 2, "admin": 3}


@dataclass(frozen=True)
class Principal:
    user: str
    role: str
    auth: str  # "token" | "dev-unauthenticated" | "system" | "truefoundry"

    def at_least(self, role: str) -> bool:
        return ROLE_RANK[self.role] >= ROLE_RANK[role]


SYSTEM = Principal("opspilot-agent", "operator", "system")
GATEWAY = Principal("truefoundry-gateway", "operator", "truefoundry")  # identity of the authenticated gateway -> /mcp hop; never an approver
LIVE = ("queued", "pending", "approved")
TERMINAL = ("rejected", "expired", "cancelled", "failed")


class ApprovalGateway:
    def __init__(self, store: Store, settings: Settings):
        self.store, self.s = store, settings

    # ------------------------------------------------------------------ request
    def request(self, incident_id: str, strategy_id: str, action_hash: str, requester: Principal) -> dict:
        for a in self.store.list("approvals", incident_id):
            if a["strategyId"] == strategy_id and a["status"] in LIVE and not a.get("consumedAt") and a["expiresAt"] > now_ms():
                return a
        aid = self.store.next_id("approval", 0, "APR", 3)
        now = now_ms()
        tf = self.s.approval_backend == "truefoundry"
        doc = dict(id=aid, incidentId=incident_id, strategyId=strategy_id, status="queued" if tf else "pending", requestedAt=now, decidedAt=None, decidedBy=None,
                   note=None, requestedBy=requester.user, requestedByAuth=requester.auth, expiresAt=now + int(self.s.approval_ttl_s * 1000),
                   actionHash=action_hash, backend=self.s.approval_backend, consumedAt=None, decidedAuth=None,
                   # --- TrueFoundry correlation (all server-side state; see tfapproval.py)
                   gatewayStatus=None, gatewayRequestId=None, gatewayPendingSeenAt=None, gatewayLastPolledAt=None, gatewayConflict=None,
                   gatewayArguments=None, gatewayApprovalSeenAt=None, failureReason=None, approverIdentity=None, executionId=None, polls=0)
        self.store.put("approvals", aid, doc, incident_id, now)
        self.store.audit(requester.user, requester.auth, "approval.requested", incident_id, {"approvalId": aid, "strategyId": strategy_id, "actionHash": action_hash, "backend": doc["backend"]})
        return doc

    # ------------------------------------------------------------------ decide
    def decide(self, approval_id: str, decision: str, approver: Principal, note: str | None = None) -> dict:
        a = self.store.get("approvals", approval_id)
        if not a:
            raise ApprovalError("Approval not found.", 404)
        if decision not in ("approve", "reject"):
            raise ApprovalError("decision must be approve or reject.", 422)
        if a.get("backend") == "truefoundry":
            self.store.audit(approver.user, approver.auth, "approval.denied", a["incidentId"], {"approvalId": approval_id, "reason": "decided-in-truefoundry-only"})
            raise ApprovalError("This approval is decided in TrueFoundry; it cannot be approved or rejected from the OpsPilot API or UI.", 403)
        if a["status"] != "pending":
            raise ApprovalError(f"Approval is already {a['status']}.", 409)
        if a["expiresAt"] <= now_ms():
            raise ApprovalError("Approval request has expired. Request a new one.", 409)
        if not approver.at_least("approver"):
            self.store.audit(approver.user, approver.auth, "approval.denied", a["incidentId"], {"approvalId": approval_id, "reason": "role"})
            raise ApprovalError("Your role is not permitted to decide approvals.", 403)
        if self.s.require_four_eyes and approver.auth == "token" and approver.user == a["requestedBy"]:
            self.store.audit(approver.user, approver.auth, "approval.denied", a["incidentId"], {"approvalId": approval_id, "reason": "four-eyes"})
            raise ApprovalError("The person who requested an approval cannot decide it (four-eyes rule).", 403)
        status = "approved" if decision == "approve" else "rejected"
        now = now_ms()

        def mut(d: dict) -> None:
            d.update(status=status, decidedAt=now, decidedBy=approver.user, decidedAuth=approver.auth, note=note)

        doc = self.store.update("approvals", approval_id, mut)
        self.store.audit(approver.user, approver.auth, f"approval.{status}", a["incidentId"], {"approvalId": approval_id, "strategyId": a["strategyId"], "note": note, "actionHash": a["actionHash"]})
        return doc

    # ----------------------------------------------------------------- consume
    def consume(self, approval_id: str, incident_id: str, strategy_id: str, expected_hash: str, actor: Principal, *, via_gateway: bool = False) -> dict:
        """Validate an approval for execution and mark it used (single use). Raises ApprovalError otherwise."""
        a = self.store.get("approvals", approval_id)

        def deny(msg: str, status: int = 403) -> ApprovalError:
            self.store.audit(actor.user, actor.auth, "execution.refused", incident_id, {"approvalId": approval_id, "strategyId": strategy_id, "reason": msg})
            return ApprovalError(msg, status)

        if not a or a["incidentId"] != incident_id or a["strategyId"] != strategy_id:
            raise deny("Execution refused: an approved backend approval for this strategy is required.")
        if (a.get("backend") == "truefoundry") != via_gateway:
            raise deny("Execution refused: TrueFoundry-approved actions run only from the authenticated gateway tool call, never from the API or UI." if a.get("backend") == "truefoundry"
                       else "Execution refused: this approval was not issued by the TrueFoundry gateway.")
        if a["status"] != "approved":
            raise deny(f"Execution refused: approval is {a['status']}.")
        if a.get("consumedAt"):
            raise deny("Execution refused: this approval has already been used.", 409)
        if a["expiresAt"] <= now_ms():
            raise deny("Execution refused: approval has expired.", 409)
        if a["actionHash"] != expected_hash:
            raise deny("Execution refused: the action changed after it was approved. Request a new approval.", 409)
        now = now_ms()
        doc = self.store.update("approvals", approval_id, lambda d: d.update(consumedAt=now))
        self.store.audit(actor.user, actor.auth, "approval.consumed", incident_id, {"approvalId": approval_id, "strategyId": strategy_id})
        return doc

    # ---------------------------------------------------- TrueFoundry state transitions (backend-internal only)
    def patch(self, approval_id: str, **fields) -> dict:
        """Record gateway observations (request id, poll time, ...). Cannot change `status`."""
        assert "status" not in fields
        return self.store.update("approvals", approval_id, lambda d: d.update(fields))

    def to_pending(self, approval_id: str) -> dict:
        def mut(d: dict) -> None:
            if d["status"] == "queued":
                d["status"] = "pending"
        return self.store.update("approvals", approval_id, mut)

    def terminate(self, approval_id: str, status: str, reason: str, actor: Principal, *, by: str | None = None) -> dict | None:
        """Move a queued/pending approval to a terminal, non-approved state. Never touches approved/consumed ones. Idempotent."""
        assert status in TERMINAL
        a = self.store.get("approvals", approval_id)
        if not a or a["status"] not in ("queued", "pending"):
            return None
        now = now_ms()

        def mut(d: dict) -> None:
            if d["status"] in ("queued", "pending"):
                d.update(status=status, decidedAt=now, failureReason=reason, decidedBy=by, decidedAuth=actor.auth if by else None)

        doc = self.store.update("approvals", approval_id, mut)
        self.store.audit(actor.user, actor.auth, f"approval.{status}", a["incidentId"], {"approvalId": approval_id, "strategyId": a["strategyId"], "reason": reason, "gatewayRequestId": a.get("gatewayRequestId")})
        return doc

    def gateway_approve(self, approval_id: str) -> dict:
        """The ONLY route to status=approved for TrueFoundry approvals. Callers: mcp_server only, after authenticating the gateway
        and re-verifying ticket, hash, expiry, state. Approver identity is not exposed by the documented tool response, so it is recorded as unavailable."""
        now = now_ms()

        def mut(d: dict) -> None:
            d.update(status="approved", decidedAt=now, decidedBy="TrueFoundry approver (identity not exposed to OpsPilot)", decidedAuth="truefoundry", gatewayApprovalSeenAt=now)

        doc = self.store.update("approvals", approval_id, mut)
        self.store.audit(GATEWAY.user, GATEWAY.auth, "approval.approved", doc["incidentId"], {"approvalId": approval_id, "strategyId": doc["strategyId"], "actionHash": doc["actionHash"], "gatewayRequestId": doc.get("gatewayRequestId"), "via": "authenticated gateway tool call"})
        return doc

    def void_unconsumed(self, approval_id: str, reason: str) -> None:
        """A gateway-approved ticket whose execution was then refused by a backend check: it must never be usable again."""
        a = self.store.get("approvals", approval_id)
        if a and a["status"] == "approved" and not a.get("consumedAt"):
            self.store.update("approvals", approval_id, lambda d: d.update(status="failed", failureReason=reason[:300]))
            self.store.audit(GATEWAY.user, GATEWAY.auth, "approval.failed", a["incidentId"], {"approvalId": approval_id, "reason": reason[:300]})

    def cancel(self, approval_id: str, who: Principal) -> dict:
        a = self.store.get("approvals", approval_id)
        if not a:
            raise ApprovalError("Approval not found.", 404)
        if not who.at_least("operator"):
            raise ApprovalError("Your role may not cancel approvals.", 403)
        if a["status"] not in ("queued", "pending"):
            raise ApprovalError(f"Approval is already {a['status']}.", 409)
        return self.terminate(approval_id, "cancelled", "Cancelled by an operator in OpsPilot. The request may still be pending in TrueFoundry; ask an approver to deny it.", who, by=who.user)  # type: ignore[return-value]

    def effective_status(self, a: dict) -> str:
        if a["status"] in ("queued", "pending") and a["expiresAt"] <= now_ms():
            return "expired"
        return a["status"]

    def public(self, a: dict) -> dict:
        """Shape sent to the frontend. Never includes the gateway arguments' internals, tokens or raw gateway payloads."""
        keys = ("id", "incidentId", "strategyId", "status", "requestedAt", "decidedAt", "decidedBy", "note", "requestedBy", "expiresAt", "backend", "consumedAt", "decidedAuth",
                "gatewayStatus", "gatewayRequestId", "gatewayPendingSeenAt", "gatewayLastPolledAt", "gatewayConflict", "failureReason", "approverIdentity", "executionId", "polls")
        out = {k: a.get(k) for k in keys}
        out["status"] = self.effective_status(a)
        return out
