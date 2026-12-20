import { AlertTriangle, Loader2, ShieldCheck, XCircle } from "lucide-react";
import { describeApproval } from "../../lib/approval";
import type { Approval, Execution } from "../../types";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";

/** Renders REAL backend approval state. For TrueFoundry approvals it offers no Approve/Reject/Execute: those decisions live in TrueFoundry. */
export function ApprovalPanel({ approval, now, execution, busy, onDecide, onCancel }: {
  approval: Approval; now: number; execution: Execution | null; busy: boolean; onDecide: (d: "approve" | "reject") => void; onCancel: () => void;
}) {
  const v = describeApproval(approval, now, execution);
  const tf = approval.backend === "truefoundry";
  return (
    <div className="panel mt-4 p-4" role="status" aria-live="polite" data-testid="approval-panel" data-approval-status={approval.status}>
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <p className="font-mono text-[10.5px] uppercase tracking-label text-gold">Approval {approval.id}</p>
            <Badge tone={v.tone}>{v.label}</Badge>
            {v.waiting && <Loader2 size={12} className="animate-spin text-mute" aria-hidden />}
          </div>
          <p className="mt-1 text-[11.5px] text-mute">Requested by {approval.requestedBy ?? "agent"} · {tf ? "TrueFoundry MCP tool approval" : "local approval gateway"}</p>
          <p className="mt-2 text-[14px] text-ivory">{v.headline}</p>
          <p className="mt-1 max-w-[70ch] text-[12.5px] leading-relaxed text-mute">{v.detail}</p>
          {v.facts.length > 0 && (
            <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-[11.5px]">
              {v.facts.map((f) => (<div key={f.label} className="contents"><dt className="text-mute">{f.label}</dt><dd className="font-mono text-ivory">{f.value}</dd></div>))}
            </dl>
          )}
          {tf && approval.status === "approved" && <p className="mt-2 text-[11.5px] text-mute">Approver identity: <span className="text-ivory">{approval.approverIdentity ?? "not exposed by TrueFoundry to OpsPilot — see the request in TrueFoundry's Pending Requests / audit view"}</span></p>}
          {v.escalated && <p className="mt-3 inline-flex items-center gap-2 text-[12.5px] text-gold"><AlertTriangle size={13} /> Escalated: a human must choose the next step.</p>}
        </div>
        <div className="flex gap-2">
          {v.localDecision && (
            <>
              <Button variant="outline" disabled={busy} onClick={() => onDecide("reject")}>Reject</Button>
              <Button variant="gold" disabled={busy} onClick={() => onDecide("approve")}><ShieldCheck size={14} /> Approve</Button>
            </>
          )}
          {v.canCancel && <Button variant="outline" disabled={busy} onClick={onCancel}><XCircle size={14} /> Cancel request</Button>}
        </div>
      </div>
      {tf && v.waiting && <p className="mt-3 text-[11.5px] text-mute">Approvers decide in TrueFoundry (AI Gateway → Policies → MCP Tool Approval → Pending Requests). This screen cannot approve, reject or execute on their behalf. Cancelling here stops OpsPilot's side only; ask an approver to deny the request in TrueFoundry as well.</p>}
    </div>
  );
}
