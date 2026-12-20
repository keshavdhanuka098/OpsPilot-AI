// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { describeApproval, isDeadApproval } from "../../lib/approval";
import type { Approval, Execution } from "../../types";
import { ApprovalPanel } from "./ApprovalPanel";

afterEach(cleanup);
const NOW = 1_800_000_000_000;
/** Shaped exactly like ApprovalGateway.public() in backend/app/approvals.py. */
const tf = (over: Partial<Approval> = {}): Approval => ({
  id: "APR-001", incidentId: "INC-2041", strategyId: "scale-service-orders-db", status: "pending", requestedAt: NOW - 5_000, decidedAt: null, decidedBy: null, note: null,
  requestedBy: "opspilot-agent", expiresAt: NOW + 600_000, backend: "truefoundry", consumedAt: null, decidedAuth: null,
  gatewayStatus: "pending", gatewayRequestId: "req-77", gatewayPendingSeenAt: NOW - 4_000, gatewayLastPolledAt: NOW - 1_000, gatewayConflict: null, failureReason: null, approverIdentity: null, executionId: null, polls: 3, ...over,
});
const exec = (status: Execution["status"]): Execution => ({ id: "EXE-001", incidentId: "INC-2041", strategyId: "s", approvalId: "APR-001", startedAt: NOW, status, completedAt: null });
const noop = () => {};
const show = (a: Approval, ex: Execution | null = null, handlers = { onDecide: noop, onCancel: noop }) =>
  render(<ApprovalPanel approval={a} now={NOW} execution={ex} busy={false} {...handlers} />);

describe("TrueFoundry approval states", () => {
  it("waiting: shows the held gateway request, expiry and no approve/reject/execute controls", () => {
    show(tf());
    expect(screen.getByText("Waiting for TrueFoundry approval", { selector: "p" })).toBeTruthy();
    expect(screen.getByText("req-77")).toBeTruthy();
    expect(screen.getByText("600 s")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^approve$/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /reject/i })).toBeNull();
    expect(screen.getByRole("button", { name: /cancel request/i })).toBeTruthy();
    expect(screen.getByText(/cannot approve, reject or execute on their behalf/i)).toBeTruthy();
  });
  it("queued behind another in-flight approval", () => {
    show(tf({ status: "queued", gatewayRequestId: null, gatewayStatus: null, polls: 0 }));
    expect(screen.getByText("Queued for TrueFoundry approval")).toBeTruthy();
  });
  it("approved: says so, names the approver only when the backend supplied one, shows execution status", () => {
    const { rerender } = render(<ApprovalPanel approval={tf({ status: "approved", decidedBy: "TrueFoundry approver (identity not exposed to OpsPilot)", approverIdentity: null })} now={NOW} execution={exec("executing")} busy={false} onDecide={noop} onCancel={noop} />);
    expect(screen.getByText("Approved in TrueFoundry")).toBeTruthy();
    expect(screen.getByText(/not exposed by TrueFoundry to OpsPilot/i)).toBeTruthy();
    expect(screen.getByText(/Execution EXE-001 is executing/)).toBeTruthy();
    rerender(<ApprovalPanel approval={tf({ status: "approved", approverIdentity: "dana@example.com" })} now={NOW} execution={null} busy={false} onDecide={noop} onCancel={noop} />);
    // The supplied identity is intentionally shown twice: in the detail sentence and on the dedicated "Approver identity" line. Assert both, individually.
    expect(screen.getByText(/Approved by dana@example\.com\./)).toBeTruthy();
    expect(screen.getByText(/Approver identity:/).textContent).toContain("dana@example.com");
    expect(screen.queryByText(/not exposed by TrueFoundry to OpsPilot/i)).toBeNull();
    expect(screen.queryByRole("button", { name: /cancel request/i })).toBeNull();
  });
  it.each([
    ["rejected", /Rejected in TrueFoundry/, "denied or expired"],
    ["expired", /Approval expired/, "elapsed"],
    ["cancelled", /Approval request cancelled/, "Cancelled by an operator"],
    ["failed", /could not be completed/, "gateway timeout"],
  ] as const)("%s: states nothing was executed and that the incident is escalated", (status, headline, reason) => {
    show(tf({ status, failureReason: status === "expired" ? null : reason, gatewayStatus: null }));
    expect(screen.getByText(headline)).toBeTruthy();
    expect(screen.getByText(/Nothing was executed and the incident has been escalated/)).toBeTruthy();
    expect(screen.getByText(/Escalated: a human must choose the next step/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /cancel request/i })).toBeNull();
    expect(isDeadApproval({ status })).toBe(true);
  });
  it("shows the gateway failure reason verbatim to the operator", () => {
    show(tf({ status: "failed", failureReason: "TrueFoundry gateway timeout after 3 attempts: The TrueFoundry gateway did not answer in time." }));
    expect(screen.getByText(/did not answer in time/)).toBeTruthy();
  });
  it("cancel calls the handler; there is no path that approves", () => {
    const onDecide = vi.fn(), onCancel = vi.fn();
    show(tf(), null, { onDecide, onCancel });
    fireEvent.click(screen.getByRole("button", { name: /cancel request/i }));
    expect(onCancel).toHaveBeenCalledOnce();
    expect(onDecide).not.toHaveBeenCalled();
  });
});

describe("local backend is unchanged", () => {
  it("pending local approvals still offer Approve and Reject", () => {
    const onDecide = vi.fn();
    show(tf({ backend: "local", gatewayRequestId: null, gatewayStatus: null, polls: 0 }), null, { onDecide, onCancel: noop });
    fireEvent.click(screen.getByRole("button", { name: /^approve$/i }));
    expect(onDecide).toHaveBeenCalledWith("approve");
    expect(screen.getByRole("button", { name: /reject/i })).toBeTruthy();
  });
  it("describeApproval never offers local decisions for TrueFoundry", () => {
    for (const status of ["queued", "pending", "approved", "rejected", "expired", "cancelled", "failed"] as const)
      expect(describeApproval(tf({ status }), NOW).localDecision).toBe(false);
    expect(describeApproval(tf({ status: "approved" }), NOW).executionIsAutomatic).toBe(true);
  });
});
