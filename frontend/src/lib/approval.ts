import type { Tone } from "../components/ui/badge";
import type { Approval, Execution } from "../types";

/** Terminal approval states in which NOTHING was executed. A new approval may be requested after any of them. */
export const DEAD_APPROVAL = ["rejected", "expired", "cancelled", "failed"] as const;
export const isDeadApproval = (a: Pick<Approval, "status">) => (DEAD_APPROVAL as readonly string[]).includes(a.status);

export type ApprovalView = {
  tone: Tone;
  /** Short state label for the badge. */
  label: string;
  headline: string;
  detail: string;
  /** Waiting on a human in TrueFoundry (or locally). */
  waiting: boolean;
  /** UI may offer Approve/Reject. Only ever true for the local backend: TrueFoundry decisions are made in TrueFoundry. */
  localDecision: boolean;
  canCancel: boolean;
  /** Terminal and not approved: the incident is handed to a human. */
  escalated: boolean;
  /** Execution is started by the backend from the gateway-released call; the UI can never trigger it for TrueFoundry approvals. */
  executionIsAutomatic: boolean;
  facts: { label: string; value: string }[];
};

const when = (ms?: number | null) => (ms ? new Date(ms).toLocaleTimeString() : "—");

/**
 * Maps real backend approval state to what a person should read. Pure: no side effects, no invented states.
 * The one rule it encodes: an approver identity is shown only if the backend supplied one.
 */
export function describeApproval(a: Approval, now: number, execution?: Execution | null): ApprovalView {
  const tf = a.backend === "truefoundry";
  const live = a.status === "queued" || a.status === "pending";
  const facts: ApprovalView["facts"] = [];
  if (tf) {
    if (a.gatewayRequestId) facts.push({ label: "TrueFoundry request", value: a.gatewayRequestId });
    if (live && a.polls) facts.push({ label: "Gateway checks", value: `${a.polls} · last ${when(a.gatewayLastPolledAt)}` });
  }
  facts.push({ label: "Requested", value: when(a.requestedAt) });
  if (a.decidedAt) facts.push({ label: "Decided", value: when(a.decidedAt) });
  if (a.expiresAt) facts.push({ label: live ? "Expires in" : "Expiry", value: live ? `${Math.max(0, Math.round((a.expiresAt - now) / 1000))} s` : when(a.expiresAt) });
  const base = { facts, executionIsAutomatic: tf, localDecision: false, canCancel: live, escalated: false, waiting: live };

  if (a.status === "queued")
    return { ...base, tone: "neutral", label: "Queued", headline: "Queued for TrueFoundry approval", detail: "Only one approval can be in flight at the gateway, so this request waits for the current one to finish. Nothing has been sent to approvers yet." };
  if (a.status === "pending")
    return tf
      ? { ...base, tone: "gold", label: "Waiting for TrueFoundry approval", headline: "Waiting for TrueFoundry approval",
          detail: a.gatewayRequestId ? `The tool call is held at the MCP Gateway as request ${a.gatewayRequestId}. An approver must approve or deny it in TrueFoundry. Nothing runs until then, and OpsPilot re-verifies the action before it does.` : "Contacting the TrueFoundry MCP Gateway. Nothing runs until a human approves." }
      : { ...base, tone: "gold", label: "Pending", headline: "Pending a human decision", detail: "Execution stays locked until the backend records approval.", localDecision: true };
  if (a.status === "approved") {
    const who = a.approverIdentity ?? (tf ? "an approver in TrueFoundry (the gateway did not expose their identity to OpsPilot)" : a.decidedBy ?? "an approver");
    const ex = execution ? ` Execution ${execution.id} is ${execution.status}.` : tf ? " Execution is starting." : "";
    return { ...base, waiting: false, canCancel: false, tone: "success", label: "Approved", headline: tf ? "Approved in TrueFoundry" : `Approved by ${a.decidedBy ?? "an approver"}${a.decidedAuth ? ` (${a.decidedAuth})` : ""}`,
      detail: tf ? `Approved by ${who}. The backend re-verified the action hash, expiry and single-use before starting execution.${ex}` : "Execution is unlocked after the simulation and typed confirmation." };
  }
  const reason = a.failureReason ? ` ${a.failureReason}` : "";
  const handoff = " Nothing was executed and the incident has been escalated to a human.";
  const dead = { ...base, waiting: false, canCancel: false, escalated: true, localDecision: false };
  switch (a.status) {
    case "rejected": return { ...dead, tone: "critical", label: "Rejected", headline: tf ? "Rejected in TrueFoundry" : `Rejected by ${a.decidedBy ?? "an approver"}`, detail: (tf ? reason : a.note ?? "") + handoff };
    case "expired": return { ...dead, tone: "warning", label: "Expired", headline: "Approval expired", detail: `The approval window elapsed before an approval was recorded.${handoff} Request a new approval to try again.` };
    case "cancelled": return { ...dead, tone: "neutral", label: "Cancelled", headline: "Approval request cancelled", detail: `${a.failureReason ?? "Cancelled by an operator."}${handoff}` };
    default: return { ...dead, tone: "critical", label: "Failed", headline: "Approval could not be completed", detail: `${a.failureReason ?? "The TrueFoundry gateway could not be used."}${handoff}` };
  }
}
