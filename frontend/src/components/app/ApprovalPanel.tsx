import { AlertTriangle, Ban, Clock, Hourglass, Loader2, ShieldCheck, Timer, Undo2, XCircle, type LucideIcon } from "lucide-react";
import { describeApproval } from "../../lib/approval";
import { cn } from "../../lib/utils";
import type { Approval, Execution, RecoveryStrategy } from "../../types";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";

/** One icon + colour per status, always paired with the text label, so state never relies on colour alone. */
const STATUS_LOOK: Record<Approval["status"], { icon: LucideIcon; ring: string; text: string; edge: string }> = {
  queued: { icon: Hourglass, ring: "border-line bg-elevated", text: "text-mute", edge: "border-l-line" },
  pending: { icon: Clock, ring: "border-gold/50 bg-gold/10", text: "text-gold", edge: "border-l-gold" },
  approved: { icon: ShieldCheck, ring: "border-success/50 bg-success/10", text: "text-success", edge: "border-l-success" },
  rejected: { icon: XCircle, ring: "border-critical/50 bg-critical/10", text: "text-critical", edge: "border-l-critical" },
  expired: { icon: Timer, ring: "border-warning/50 bg-warning/10", text: "text-warning", edge: "border-l-warning" },
  cancelled: { icon: Ban, ring: "border-line bg-elevated", text: "text-mute", edge: "border-l-line" },
  failed: { icon: AlertTriangle, ring: "border-critical/50 bg-critical/10", text: "text-critical", edge: "border-l-critical" },
};

const LEVEL_TEXT = { low: "text-success", medium: "text-warning", high: "text-critical" } as const;

/** What exactly the approver is being asked to allow. Only fields the strategy actually carries. */
function ActionDetails({ strategy, simulated }: { strategy: RecoveryStrategy; simulated?: boolean }) {
  return (
    <div className="mt-4 rounded-md border border-line bg-deep p-4" data-testid="approval-action-details">
      <p className="app-section">What is being approved</p>
      <p className="mt-1.5 text-[13px] font-medium text-ivory">{strategy.name}</p>
      <p className="mt-0.5 text-[12.5px] leading-snug text-mute">{strategy.action}</p>
      <dl className="mt-3 grid gap-x-6 gap-y-3 sm:grid-cols-2 lg:grid-cols-4">
        <div><dt className="app-label">Predicted recovery</dt><dd className="app-num text-[13px] text-ivory">{strategy.estRecoveryMin} min</dd></div>
        <div><dt className="app-label">Blast radius left</dt><dd className="app-num text-[13px] text-ivory">{strategy.remainingBlastPct}%</dd></div>
        <div><dt className="app-label">Operational risk</dt><dd className={cn("text-[13px] font-medium capitalize", LEVEL_TEXT[strategy.operationalRisk.level])}>{strategy.operationalRisk.level}</dd></div>
        <div><dt className="app-label">Business impact</dt><dd className={cn("text-[13px] font-medium capitalize", LEVEL_TEXT[strategy.businessImpact.level])}>{strategy.businessImpact.level}</dd></div>
      </dl>
      <p className="mt-3 flex items-start gap-2 text-[12px] leading-snug text-mute">
        <Undo2 size={13} className={cn("mt-0.5 shrink-0", strategy.rollbackAvailable ? "text-success" : "text-warning")} aria-hidden="true" />
        {strategy.rollbackAvailable ? `Rollback: ${strategy.rollbackNote}` : `No rollback: ${strategy.rollbackNote}`}
      </p>
      <details className="mt-3 group">
        <summary className="cursor-pointer text-[12px] font-medium text-gold-pale">{strategy.steps.length} steps will run</summary>
        <ol className="mt-2 list-decimal space-y-1 pl-5 text-[12.5px] text-ivory">{strategy.steps.map((x) => <li key={x}>{x}</li>)}</ol>
      </details>
      <p className="mt-3 text-[11.5px] text-mute">{simulated === false ? "No simulation has been run for this strategy yet. " : ""}Execution is simulated in this build: no real infrastructure changes.</p>
    </div>
  );
}

/** Renders REAL backend approval state. For TrueFoundry approvals it offers no Approve/Reject/Execute: those decisions live in TrueFoundry. */
export function ApprovalPanel({ approval, now, execution, busy, onDecide, onCancel, strategy, simulated }: {
  approval: Approval; now: number; execution: Execution | null; busy: boolean; onDecide: (d: "approve" | "reject") => void; onCancel: () => void;
  /** When given, the panel also shows the action the approver is allowing. */
  strategy?: RecoveryStrategy; simulated?: boolean;
}) {
  const v = describeApproval(approval, now, execution);
  const tf = approval.backend === "truefoundry";
  const look = STATUS_LOOK[approval.status];
  const Icon = look.icon;
  return (
    <div className={cn("panel mt-4 border-l-[3px] p-4", look.edge)} role="status" aria-live="polite" data-testid="approval-panel" data-approval-status={approval.status}>
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex min-w-0 gap-3.5">
          <span className={cn("grid h-9 w-9 shrink-0 place-items-center rounded-full border", look.ring, look.text)} aria-hidden="true">
            <Icon size={16} />
          </span>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <p className="text-[12px] font-medium text-mute">Approval <span className="app-num text-gold-pale">{approval.id}</span></p>
              <Badge tone={v.tone}>{v.label}</Badge>
              {v.waiting && <Loader2 size={12} className="animate-spin text-mute" aria-hidden />}
            </div>
            <p className="mt-0.5 text-[11.5px] text-mute">Requested by {approval.requestedBy ?? "agent"} · {tf ? "TrueFoundry MCP tool approval" : "local approval gateway"}</p>
            <p className="mt-2 text-[14px] font-medium text-ivory">{v.headline}</p>
            <p className="mt-1 max-w-[70ch] text-[12.5px] leading-relaxed text-mute">{v.detail}</p>
            {v.facts.length > 0 && (
              <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-[11.5px]">
                {v.facts.map((f) => (<div key={f.label} className="contents"><dt className="text-mute">{f.label}</dt><dd className="font-mono text-ivory">{f.value}</dd></div>))}
              </dl>
            )}
            {tf && approval.status === "approved" && <p className="mt-2 text-[11.5px] text-mute">Approver identity: <span className="text-ivory">{approval.approverIdentity ?? "not exposed by TrueFoundry to OpsPilot — see the request in TrueFoundry's Pending Requests / audit view"}</span></p>}
            {v.escalated && <p className="mt-3 inline-flex items-center gap-2 text-[12.5px] text-gold-pale"><AlertTriangle size={13} /> Escalated: a human must choose the next step.</p>}
          </div>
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
      {strategy && <ActionDetails strategy={strategy} simulated={simulated} />}
      {tf && v.waiting && <p className="mt-3 text-[11.5px] text-mute">Approvers decide in TrueFoundry (AI Gateway → Policies → MCP Tool Approval → Pending Requests). This screen cannot approve, reject or execute on their behalf. Cancelling here stops OpsPilot's side only; ask an approver to deny the request in TrueFoundry as well.</p>}
    </div>
  );
}
