import { AlertTriangle, Ban, CheckCircle2, Circle, Clock, Hourglass, Loader2, Lock, ShieldCheck, Timer, Undo2, XCircle, Zap, type LucideIcon } from "lucide-react";
import { cn } from "../../lib/utils";
import type { Approval, Execution, RecoveryStrategy } from "../../types";

type Tone = "done" | "active" | "waiting" | "blocked" | "failed" | "warn" | "idle";

type Stage = { key: string; title: string; status: string; detail: string; tone: Tone; icon: LucideIcon; spin?: boolean };

const TONE: Record<Tone, { ring: string; text: string; bar: string }> = {
  done: { ring: "border-success/60 bg-success/10", text: "text-success", bar: "bg-success/60" },
  active: { ring: "border-gold/70 bg-gold/10", text: "text-gold", bar: "bg-gold/60" },
  waiting: { ring: "border-gold/50 bg-gold/5", text: "text-gold", bar: "bg-line" },
  blocked: { ring: "border-critical/50 bg-critical/10", text: "text-critical", bar: "bg-line" },
  failed: { ring: "border-critical/60 bg-critical/10", text: "text-critical", bar: "bg-line" },
  warn: { ring: "border-warning/60 bg-warning/10", text: "text-warning", bar: "bg-line" },
  idle: { ring: "border-line bg-elevated", text: "text-mute", bar: "bg-line" },
};

/** Maps real simulation, approval and execution state onto the five stages. No state is invented: unknown means "not yet". */
export function workflowStages({
  strategy, simulated, approval, execution,
}: { strategy: RecoveryStrategy; simulated: boolean; approval?: Approval; execution: Execution | null }): Stage[] {
  const blocked = strategy.safety.status === "blocked";
  const tf = approval?.backend === "truefoundry";

  const simulate: Stage = simulated
    ? { key: "simulate", title: "Simulate", status: "Completed", detail: "Predicted outcome is available to review.", tone: "done", icon: CheckCircle2 }
    : { key: "simulate", title: "Simulate", status: "Required", detail: "Run a simulation for this strategy first.", tone: blocked ? "idle" : "active", icon: Circle };

  let request: Stage;
  if (blocked) request = { key: "request", title: "Request approval", status: "Blocked", detail: "Safety policy forbids approving this strategy.", tone: "blocked", icon: Ban };
  else if (approval) request = { key: "request", title: "Request approval", status: "Requested", detail: `${approval.id} sent${approval.requestedBy ? ` by ${approval.requestedBy}` : ""}.`, tone: "done", icon: CheckCircle2 };
  else request = { key: "request", title: "Request approval", status: simulated ? "Ready" : "Waiting", detail: simulated ? "Ask a human to approve this strategy." : "Available after a simulation.", tone: simulated ? "active" : "idle", icon: simulated ? ShieldCheck : Circle };

  let decision: Stage;
  switch (approval?.status) {
    case "queued": decision = { key: "decision", title: "Human decision", status: "Queued", detail: "Waiting behind another approval at the gateway.", tone: "waiting", icon: Hourglass }; break;
    case "pending": decision = { key: "decision", title: "Human decision", status: "Awaiting approver", detail: tf ? "Held at the TrueFoundry MCP Gateway." : "A person must approve or reject.", tone: "waiting", icon: Clock, spin: false }; break;
    case "approved": decision = { key: "decision", title: "Human decision", status: "Approved", detail: approval.decidedBy ? `Decision recorded${tf ? " in TrueFoundry" : ` by ${approval.decidedBy}`}.` : "Decision recorded.", tone: "done", icon: ShieldCheck }; break;
    case "rejected": decision = { key: "decision", title: "Human decision", status: "Rejected", detail: "Nothing was executed. Escalated to a human.", tone: "failed", icon: XCircle }; break;
    case "expired": decision = { key: "decision", title: "Human decision", status: "Expired", detail: "The approval window elapsed. Request again.", tone: "warn", icon: Timer }; break;
    case "cancelled": decision = { key: "decision", title: "Human decision", status: "Cancelled", detail: "The request was withdrawn.", tone: "idle", icon: Ban }; break;
    case "failed": decision = { key: "decision", title: "Human decision", status: "Could not complete", detail: "The approval service failed. Nothing ran.", tone: "failed", icon: AlertTriangle }; break;
    default: decision = { key: "decision", title: "Human decision", status: "Not requested", detail: "Nobody has been asked yet.", tone: "idle", icon: Circle };
  }

  let exec: Stage;
  if (execution) {
    const m: Record<Execution["status"], Stage> = {
      executing: { key: "execute", title: "Execute", status: "Running", detail: "Simulated steps are in progress.", tone: "active", icon: Loader2, spin: true },
      verifying: { key: "execute", title: "Execute", status: "Steps complete", detail: "Checking the result against the baseline.", tone: "done", icon: CheckCircle2 },
      completed: { key: "execute", title: "Execute", status: "Completed", detail: "All steps ran in simulation.", tone: "done", icon: CheckCircle2 },
      rolled_back: { key: "execute", title: "Execute", status: "Rolled back", detail: "A step failed and changes were undone.", tone: "warn", icon: Undo2 },
      failed: { key: "execute", title: "Execute", status: "Failed", detail: "Execution stopped. Escalate to a human.", tone: "failed", icon: XCircle },
    };
    exec = m[execution.status];
  } else if (approval?.status === "approved" && simulated && !blocked) {
    exec = tf
      ? { key: "execute", title: "Execute", status: "Starting", detail: "The backend starts it automatically after approval.", tone: "active", icon: Zap }
      : { key: "execute", title: "Execute", status: "Ready", detail: "Unlocked. Needs typed confirmation.", tone: "active", icon: Zap };
  } else {
    exec = { key: "execute", title: "Execute", status: "Locked", detail: blocked ? "Blocked by safety policy." : "Unlocks after simulation and approval.", tone: blocked ? "blocked" : "idle", icon: Lock };
  }

  const v = execution?.verification;
  let verify: Stage;
  if (v) verify = v.passed
    ? { key: "verify", title: "Verify", status: "Passed", detail: `Residual impact ${v.residualImpactPct}%.`, tone: "done", icon: CheckCircle2 }
    : { key: "verify", title: "Verify", status: "Not passed", detail: "Measured result missed the prediction.", tone: "failed", icon: XCircle };
  else if (execution && (execution.status === "executing" || execution.status === "verifying")) verify = { key: "verify", title: "Verify", status: "Pending", detail: "Runs when execution finishes.", tone: "waiting", icon: Clock };
  else verify = { key: "verify", title: "Verify", status: "Not started", detail: "Compares the result with the baseline.", tone: "idle", icon: Circle };

  return [simulate, request, decision, exec, verify];
}

export function RecoveryWorkflow(props: { strategy: RecoveryStrategy; simulated: boolean; approval?: Approval; execution: Execution | null }) {
  const stages = workflowStages(props);
  return (
    <ol aria-label="Recovery workflow" className="grid gap-3 md:grid-cols-5 md:gap-0">
      {stages.map((st, i) => {
        const t = TONE[st.tone];
        const Icon = st.icon;
        return (
          <li key={st.key} data-stage={st.key} data-tone={st.tone} className="relative flex gap-3 md:flex-col md:gap-0 md:px-3 md:first:pl-0 md:last:pr-0">
            <div className="flex items-center md:w-full">
              <span className={cn("grid h-8 w-8 shrink-0 place-items-center rounded-full border", t.ring, t.text)}>
                <Icon size={15} className={st.spin ? "animate-spin" : undefined} aria-hidden="true" />
              </span>
              {i < stages.length - 1 && <span aria-hidden="true" className={cn("ml-3 hidden h-px flex-1 md:block", st.tone === "done" ? "bg-success/60" : "bg-line")} />}
            </div>
            <div className="min-w-0 md:mt-2.5">
              <p className="text-[13px] font-medium text-ivory">{st.title}</p>
              <p className={cn("text-[12px] font-semibold", t.text)}>{st.status}</p>
              <p className="mt-0.5 text-[11.5px] leading-snug text-mute">{st.detail}</p>
            </div>
          </li>
        );
      })}
    </ol>
  );
}
