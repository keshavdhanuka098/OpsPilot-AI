import { AlertTriangle, Ban, CheckCircle2, Circle, Eye, GitCompare, Loader2, Play, Undo2, UserCheck, XCircle, Zap } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { CartesianGrid, Legend as RLegend, Line, LineChart, PolarAngleAxis, PolarGrid, PolarRadiusAxis, Radar, RadarChart, ResponsiveContainer, Tooltip as RTooltip, XAxis, YAxis } from "recharts";
import { IncidentSwitcherBar } from "../components/app/IncidentSwitcher";
import { SimulateIncidentButton } from "../components/app/SimulateIncident";
import { ConfidenceBar, EmptyState, KV, PageHeader, Panel, QueryBoundary, StateBadge } from "../components/app/common";
import { RecoveryWorkflow } from "../components/app/RecoveryWorkflow";
import { AXIS, COLORS, DarkTooltip, GRID } from "../components/charts/theme";
import { FlowGraph } from "../components/graph/FlowGraph";
import { PredictiveRecovery } from "../components/predictive/PredictiveRecovery";
import { Badge, type Tone } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../components/ui/dialog";
import { Input } from "../components/ui/input";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "../components/ui/sheet";
import { Skeleton } from "../components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "../components/ui/tabs";
import { Tooltip } from "../components/ui/tooltip";
import { useActiveIncidentId, useApproval, useAudit, useExecuteRecovery, useIncident, useRunSimulations } from "../hooks/queries";
import { useProvider } from "../hooks/useProvider";
import { useNow } from "../hooks/useNow";
import { ApprovalPanel } from "../components/app/ApprovalPanel";
import { isDeadApproval } from "../lib/approval";
import { cn, fmtDuration, pct } from "../lib/utils";
import type { Approval, DependencyGraph, Execution, ExecutionStep, IncidentDetail, Level, NodeState, RecoveryStrategy, ServiceId, SimulationResult } from "../types";

const LEVEL: Record<Level, Tone> = { low: "success", medium: "warning", high: "critical" };
const STRAT_COLORS = [COLORS.gold, COLORS.success, COLORS.steel, COLORS.critical];
const REV_SCORE = { full: 100, partial: 55, none: 10 } as const;

const ALL: ServiceId[] = ["inventory-sync", "database-pool", "inventory-api", "order-service", "payment-gateway", "checkout"];

/** The incident's original (pre-recovery) states = every propagation frame folded together. */
function initialStates(g: DependencyGraph) {
  const out = Object.fromEntries(ALL.map((s) => [s, "healthy"])) as Record<ServiceId, NodeState>;
  for (const f of g.frames) Object.assign(out, f.states);
  return out;
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-3 border-t border-line/60 py-2.5 text-[12.5px]">
      <dt className="shrink-0 text-mute">{label}</dt>
      <dd className="min-w-0 text-right text-ivory">{children}</dd>
    </div>
  );
}

function StrategyCard({ s, selected, sim, onSelect, index }: { s: RecoveryStrategy; selected: boolean; sim?: SimulationResult; onSelect: () => void; index: number }) {
  const blocked = s.safety.status === "blocked";
  return (
    <button
      role="radio"
      aria-checked={selected}
      onClick={onSelect}
      className={cn(
        "relative flex h-full flex-col rounded-lg border bg-charcoal p-5 text-left transition-all duration-300",
        selected ? "border-gold shadow-glow" : "border-line hover:border-gold/40",
        blocked && "opacity-90",
      )}
    >
      <span className="absolute left-0 top-5 h-8 w-[3px] rounded-r" style={{ background: STRAT_COLORS[index % 4] }} />
      <div className="flex flex-wrap items-center gap-2">
        {s.recommended && <Badge tone="gold">Recommended</Badge>}
        {blocked && <Badge tone="critical"><Ban size={10} /> Blocked by safety policy</Badge>}
        {sim && <Badge tone="success"><CheckCircle2 size={10} /> Simulated</Badge>}
        {s.recovers === false && !blocked && <Badge tone="warning"><AlertTriangle size={10} /> Not predicted to recover</Badge>}
      </div>
      <h3 className="mt-3 text-[16px] font-medium leading-snug text-ivory">{s.name}</h3>
      <p className="mt-1.5 text-[12.5px] leading-relaxed text-mute">{s.action}</p>
      <dl className="mt-4">
        <Row label="Remaining blast radius">
          <span className="flex items-center justify-end gap-2">
            <span className="h-1.5 w-16 overflow-hidden rounded-full bg-line"><span className="block h-full rounded-full" style={{ width: `${s.remainingBlastPct}%`, background: s.remainingBlastPct > 60 ? COLORS.critical : s.remainingBlastPct > 30 ? COLORS.warning : COLORS.success }} /></span>
            {s.remainingBlastPct}%
          </span>
        </Row>
        <Row label="Business impact"><Badge tone={LEVEL[s.businessImpact.level]}>{s.businessImpact.level}</Badge></Row>
        <Row label="Operational risk"><Badge tone={LEVEL[s.operationalRisk.level]}>{s.operationalRisk.level}</Badge></Row>
        <Row label="Est. recovery time"><span className="font-mono">{s.estRecoveryMin} min</span></Row>
        <Row label="Reversibility"><span className="capitalize">{s.reversibility}</span></Row>
        <Row label="Rollback available">{s.rollbackAvailable ? <span className="text-success">Yes</span> : <span className="text-critical">No</span>}</Row>
      </dl>
      {blocked && <p className="mt-3 text-[12px] leading-snug text-critical">{s.safety.reason}</p>}
    </button>
  );
}

function Comparison({ strategies, sims }: { strategies: RecoveryStrategy[]; sims: SimulationResult[] }) {
  const axes = ["Blast containment", "Business safety", "Operational safety", "Speed", "Reversibility"];
  const radar = axes.map((a, i) => {
    const row: Record<string, string | number> = { axis: a };
    for (const s of strategies) {
      row[s.name] = [100 - s.remainingBlastPct, 100 - s.businessImpact.score, 100 - s.operationalRisk.score, Math.max(0, 100 - s.estRecoveryMin * 4), REV_SCORE[s.reversibility]][i]!;
    }
    return row;
  });
  const simmed = strategies.filter((s) => sims.some((x) => x.strategyId === s.id));
  const minutes = Array.from({ length: 16 }, (_, i) => i * 2);
  const traj = minutes.map((m) => {
    const row: Record<string, number | string> = { t: `${m}m` };
    for (const s of simmed) row[s.name] = sims.find((x) => x.strategyId === s.id)!.trajectory.find((p) => p.minute === m)?.errorRate ?? 0;
    return row;
  });
  return (
    <Panel title="Strategy comparison" subtitle="Higher is better on every radar axis. Scores are model estimates.">
      <Tabs defaultValue="radar">
        <TabsList>
          <TabsTrigger value="radar">Trade-off radar</TabsTrigger>
          <TabsTrigger value="trajectory">Predicted error rate ({simmed.length})</TabsTrigger>
          <TabsTrigger value="table">Scorecard</TabsTrigger>
        </TabsList>
        <TabsContent value="radar">
          <div className="h-[360px]" role="img" aria-label="Radar chart comparing recovery strategies across five axes">
            <ResponsiveContainer width="100%" height="100%">
              <RadarChart data={radar} outerRadius="72%" cx="50%" cy="50%">
                <PolarGrid stroke="#292d32" />
                <PolarAngleAxis dataKey="axis" tick={{ fill: "#93979D", fontSize: 11 }} />
                <PolarRadiusAxis angle={90} type="number" domain={[0, 100]} tick={false} axisLine={false} tickCount={5} />
                {strategies.map((s, i) => <Radar key={s.id} name={s.name} dataKey={s.name} stroke={STRAT_COLORS[i % 4]} fill={STRAT_COLORS[i % 4]} fillOpacity={s.recommended ? 0.22 : 0.06} strokeWidth={s.recommended ? 2.5 : 1.5} />)}
                <RTooltip content={<DarkTooltip />} />
                <RLegend wrapperStyle={{ fontSize: 11, color: "#93979D" }} />
              </RadarChart>
            </ResponsiveContainer>
          </div>
        </TabsContent>
        <TabsContent value="trajectory">
          {simmed.length === 0 ? <EmptyState title="Nothing simulated yet" body="Run a simulation or compare all strategies to see predicted error-rate trajectories." className="py-10" /> : (
            <div className="h-[360px]" role="img" aria-label="Line chart of predicted Checkout error rate by strategy">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={traj} margin={{ top: 8, right: 12, left: -12, bottom: 0 }}>
                  <CartesianGrid {...GRID} />
                  <XAxis dataKey="t" {...AXIS} />
                  <YAxis {...AXIS} axisLine={false} unit="%" />
                  <RTooltip content={<DarkTooltip unit="%" />} />
                  <RLegend wrapperStyle={{ fontSize: 11, color: "#93979D" }} />
                  {simmed.map((s) => <Line key={s.id} name={s.name} dataKey={s.name} stroke={STRAT_COLORS[strategies.indexOf(s) % 4]} strokeWidth={2.2} dot={false} />)}
                </LineChart>
              </ResponsiveContainer>
            </div>
          )}
        </TabsContent>
        <TabsContent value="table">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[640px] text-left text-[13px]">
              <thead className="app-label">
                <tr className="border-b border-line"><th className="py-3 pr-3 font-normal">Strategy</th><th className="px-3 font-normal">Blast left</th><th className="px-3 font-normal">Business</th><th className="px-3 font-normal">Risk</th><th className="px-3 font-normal">Time</th><th className="px-3 font-normal">Rollback</th><th className="pl-3 font-normal">Sim. confidence</th></tr>
              </thead>
              <tbody>
                {strategies.map((s) => {
                  const sim = sims.find((x) => x.strategyId === s.id);
                  return (
                    <tr key={s.id} className="border-b border-line/60 last:border-0">
                      <td className="py-3 pr-3 text-ivory">{s.name}{s.recommended && <Badge tone="gold" className="ml-2">Rec.</Badge>}</td>
                      <td className="px-3 font-mono">{s.remainingBlastPct}%</td>
                      <td className="px-3"><Badge tone={LEVEL[s.businessImpact.level]}>{s.businessImpact.level}</Badge></td>
                      <td className="px-3"><Badge tone={LEVEL[s.operationalRisk.level]}>{s.operationalRisk.level}</Badge></td>
                      <td className="px-3 font-mono">{s.estRecoveryMin}m</td>
                      <td className="px-3">{s.rollbackAvailable ? "Yes" : "No"}</td>
                      <td className="pl-3 font-mono">{sim ? pct(sim.modelConfidence) : "—"}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </TabsContent>
      </Tabs>
    </Panel>
  );
}

function SimulationSheet({ sim, strategy, onClose }: { sim?: SimulationResult; strategy?: RecoveryStrategy; onClose: () => void }) {
  return (
    <Sheet open={!!sim && !!strategy} onOpenChange={(o) => !o && onClose()}>
      <SheetContent width="max-w-xl" aria-describedby={undefined}>
        {sim && strategy && (
          <div className="flex h-full flex-col overflow-y-auto p-6">
            <p className="text-[12px] font-medium text-gold">Simulation details</p>
            <SheetTitle className="mt-3 pr-8">{strategy.name}</SheetTitle>
            <SheetDescription className="mt-1 text-[13px] text-mute">Run {sim.id}. A prediction only: nothing was changed.</SheetDescription>
            <dl className="mt-5 grid grid-cols-3 gap-4 rounded-lg border border-line bg-deep p-4">
              <KV label="Model confidence">{pct(sim.modelConfidence)}</KV>
              <KV label="Recovery">{sim.predictedRecoveryMin} min</KV>
              <KV label="Residual blast">{sim.residualBlastPct}%</KV>
            </dl>
            <h3 className="mt-6 app-section">Predicted Checkout error rate</h3>
            <div className="mt-3 h-[180px]" role="img" aria-label="Predicted error rate over 30 minutes">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={sim.trajectory.map((p) => ({ t: `${p.minute}m`, v: p.errorRate }))} margin={{ top: 4, right: 8, left: -18, bottom: 0 }}>
                  <CartesianGrid {...GRID} /><XAxis dataKey="t" {...AXIS} interval={3} /><YAxis {...AXIS} axisLine={false} unit="%" />
                  <RTooltip content={<DarkTooltip unit="%" />} />
                  <Line name="Error rate" dataKey="v" stroke={COLORS.gold} strokeWidth={2.2} dot={false} />
                </LineChart>
              </ResponsiveContainer>
            </div>
            {[["What the model did", sim.details], ["Risks", sim.risks], ["Assumptions", sim.assumptions]].map(([t, items]) => (
              <div key={t as string} className="mt-6">
                <h3 className="app-section">{t as string}</h3>
                <ul className="mt-2 list-disc space-y-1.5 pl-5 text-[13px] leading-relaxed text-ivory">{(items as string[]).map((x) => <li key={x}>{x}</li>)}</ul>
              </div>
            ))}
            <h3 className="mt-6 app-section">Predicted service states</h3>
            <ul className="mt-2 space-y-2">
              {ALL.map((id) => <li key={id} className="flex items-center justify-between rounded-md border border-line px-3 py-2 text-[13px] text-ivory">{id}<StateBadge state={sim.afterStates[id]} /></li>)}
            </ul>
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}

function ExecutionModal({
  open, onOpenChange, strategy, approval, simulated, incidentId,
}: { open: boolean; onOpenChange: (v: boolean) => void; strategy: RecoveryStrategy; approval?: Approval; simulated: boolean; incidentId: string }) {
  const [typed, setTyped] = useState("");
  const exec = useExecuteRecovery();
  const approved = approval?.status === "approved";
  const ready = approved && simulated && typed.trim().toUpperCase() === "EXECUTE";
  useEffect(() => { if (!open) setTyped(""); }, [open]);
  const check = (ok: boolean, label: string, warn?: boolean) => (
    <li className="flex items-start gap-2.5 text-[13.5px]">
      {ok ? <CheckCircle2 size={16} className="mt-0.5 shrink-0 text-success" /> : <Ban size={16} className={cn("mt-0.5 shrink-0", warn ? "text-warning" : "text-critical")} />}
      <span className={ok ? "text-ivory" : warn ? "text-warning" : "text-critical"}>{label}</span>
    </li>
  );
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Confirm execution</DialogTitle>
          <DialogDescription>
            {strategy.name}. {strategy.action}
          </DialogDescription>
        </DialogHeader>
        <ul className="space-y-3 rounded-lg border border-line bg-deep p-4">
          {check(simulated, simulated ? "Simulation completed for this strategy" : "Run a simulation first")}
          {check(approved, approved ? `Backend approval ${approval!.id} granted by ${approval!.decidedBy}` : "No approved backend approval")}
          {check(strategy.rollbackAvailable, strategy.rollbackAvailable ? `Rollback: ${strategy.rollbackNote}` : `No rollback: ${strategy.rollbackNote}`, true)}
          {check(strategy.safety.status !== "blocked", "Passes safety policy")}
        </ul>
        <dl className="mt-4 grid grid-cols-2 gap-x-6 gap-y-3 rounded-lg border border-line p-4 sm:grid-cols-4">
          <KV label="Predicted recovery"><span className="app-num text-[13px]">{strategy.estRecoveryMin} min</span></KV>
          <KV label="Blast radius left"><span className="app-num text-[13px]">{strategy.remainingBlastPct}%</span></KV>
          <KV label="Operational risk"><span className="text-[13px] capitalize">{strategy.operationalRisk.level}</span></KV>
          <KV label="Business impact"><span className="text-[13px] capitalize">{strategy.businessImpact.level}</span></KV>
        </dl>
        <p className="app-section mt-4">Steps that will run</p>
        <ol className="mt-2 list-decimal space-y-1 pl-5 text-[13px] text-mute">{strategy.steps.map((s) => <li key={s}>{s}</li>)}</ol>
        <label className="mt-5 block text-[12.5px] text-mute">
          Type <span className="font-mono text-gold">EXECUTE</span> to confirm
          <Input value={typed} onChange={(e) => setTyped(e.target.value)} className="mt-2" autoComplete="off" disabled={!approved || !simulated} aria-label="Type EXECUTE to confirm" />
        </label>
        <p className="mt-3 text-[12px] text-mute">The backend re-checks the approval, its expiry and the action it was granted for, and refuses this request otherwise. This is a simulated execution: no real infrastructure is changed.</p>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button variant="danger" disabled={!ready || exec.isPending} onClick={() => approval && exec.mutate({ incidentId, strategyId: strategy.id, approvalId: approval.id }, { onSuccess: () => onOpenChange(false) })}>
            {exec.isPending ? <Loader2 size={14} className="animate-spin" /> : <Zap size={14} />} Execute recovery
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

const STEP_ICON: Record<ExecutionStep["status"], React.ReactNode> = {
  pending: <Circle size={14} className="text-mute" />,
  running: <Loader2 size={14} className="animate-spin text-gold" />,
  ok: <CheckCircle2 size={14} className="text-success" />,
  failed: <XCircle size={14} className="text-critical" />,
  rolled_back: <Undo2 size={14} className="text-warning" />,
  skipped: <Circle size={14} className="text-mute" />,
};

const EXEC_META: Record<Execution["status"], { label: string; tone: "gold" | "success" | "warning" | "critical" }> = {
  executing: { label: "Recovery executing", tone: "gold" },
  verifying: { label: "Verifying result", tone: "gold" },
  completed: { label: "Recovery complete · verified", tone: "success" },
  rolled_back: { label: "Recovery failed · rolled back", tone: "warning" },
  failed: { label: "Recovery failed", tone: "critical" },
};

function ExecutionPanel({ execution: e, name, now, progress, onGraph }: { execution: Execution; name: string; now: number; progress: number; onGraph: () => void }) {
  const backend = !!e.steps; // only the backend reports per-step results and verification
  const meta = backend ? EXEC_META[e.status] : { label: progress >= 1 ? "Recovery complete" : "Recovery executing", tone: progress >= 1 ? ("success" as const) : ("gold" as const) };
  const border = meta.tone === "success" ? "border-success/40 bg-success/[0.06]" : meta.tone === "critical" ? "border-critical/40 bg-critical/[0.06]" : meta.tone === "warning" ? "border-warning/40 bg-warning/[0.06]" : "border-gold/40 bg-gold/[0.06]";
  const v = e.verification;
  return (
    <div className={cn("mb-5 rounded-lg border p-5", border)} role="status" aria-live="polite">
      <div className="flex flex-wrap items-center gap-2">
        <p className="app-section">{meta.label}</p>
        <Badge tone="neutral">Simulated · no real infrastructure changed</Badge>
      </div>
      <p className="mt-1 text-[15px] text-ivory">{name} · {e.completedAt ? `took ${fmtDuration(e.completedAt - e.startedAt)}` : `started ${fmtDuration(now - e.startedAt)} ago`}{e.executedBy ? ` · executed by ${e.executedBy}` : ""}</p>
      <ConfidenceBar value={progress} className="mt-3" />
      {backend && (
        <ol className="mt-4 space-y-2" aria-label="Execution steps">
          {e.steps!.map((st) => (
            <li key={st.label} className="flex items-start gap-2.5 text-[13px]">
              <span className="mt-0.5 shrink-0">{STEP_ICON[st.status]}</span>
              <span className="min-w-0 text-ivory">
                {st.label}
                {st.durationMs != null && <span className="ml-2 font-mono text-[11px] text-mute">{st.durationMs} ms</span>}
                {st.error && <span className="block text-[12px] text-critical">{st.error}</span>}
                {st.status === "rolled_back" && st.undo && <span className="block text-[12px] text-warning">Undone: {st.undo}</span>}
              </span>
            </li>
          ))}
        </ol>
      )}
      {e.failureReason && <p className="mt-3 text-[13px] text-critical">Failure: {e.failureReason}</p>}
      {e.rollback && (
        <p className="mt-2 text-[13px] text-warning">
          Rollback {e.rollback.verified ? "verified against the pre-change baseline" : "could NOT be verified: escalate to a human"}.{e.rollback.summary ? ` ${e.rollback.summary}` : ""}
        </p>
      )}
      {v && (
        <div className="mt-4 rounded-md border border-line bg-deep p-3">
          <p className="app-section">Verification · {v.passed ? "passed" : "not passed"}</p>
          <p className="mt-1 text-[13px] text-ivory">{v.summary}</p>
          <p className="mt-1 text-[11.5px] text-mute">Measured from: {v.source}. Residual impact {v.residualImpactPct}% (predicted {v.predictedResidualPct}%).</p>
        </div>
      )}
      {e.notice && <p className="mt-3 text-[12px] text-mute">{e.notice}</p>}
      {!backend && <p className="mt-2 text-[12px] text-mute">Demo provider: states transition on a compressed timeline and no real infrastructure is changed.</p>}
      <Button className="mt-3" size="sm" variant="outline" onClick={onGraph}>Watch the graph recover</Button>
    </div>
  );
}

function AuditPanel({ incidentId }: { incidentId: string }) {
  const p = useProvider();
  const q = useAudit(incidentId);
  if (p.kind !== "live") return null;
  return (
    <Panel className="mt-5" title="Audit trail" subtitle="Hash-chained, written by the backend. Every approval and execution step is recorded with the acting identity.">
      {q.isLoading ? <Skeleton className="h-24" /> : q.isError || !q.data ? <p className="text-[13px] text-mute">Audit trail unavailable.</p> : (
        <>
          <p className={cn("mb-3 text-[12px]", q.data.data.chainOk ? "text-success" : "text-critical")}>{q.data.data.chainOk ? "Hash chain verified." : `Hash chain BROKEN at entry ${q.data.data.firstBadSeq}.`}</p>
          <ol className="max-h-[280px] space-y-1.5 overflow-y-auto pr-1 font-mono text-[11.5px]">
            {q.data.data.entries.map((x) => (
              <li key={x.seq} className="flex gap-3 border-t border-line/50 pt-1.5 text-mute">
                <span className="w-8 shrink-0 text-right">{x.seq}</span>
                <span className="w-[150px] shrink-0 text-gold">{x.event}</span>
                <span className="min-w-0 truncate text-ivory">{x.actor} <span className="text-mute">({x.auth})</span></span>
              </li>
            ))}
          </ol>
        </>
      )}
    </Panel>
  );
}

function Body({ d }: { d: IncidentDetail }) {
  const { incident, strategies, simulations, approvals, execution, graph } = d;
  const nav = useNavigate();
  const now = useNow(1000);
  const defaultSel = strategies.find((s) => s.recommended)?.id ?? strategies[0]?.id ?? null;
  const [sel, setSel] = useState<string | null>(defaultSel);
  const [detailOpen, setDetailOpen] = useState(false);
  const [execOpen, setExecOpen] = useState(false);
  const [busy, setBusy] = useState<"run" | "compare" | null>(null);
  const run = useRunSimulations(incident.id);
  const approve = useApproval();

  useEffect(() => { if (!sel && defaultSel) setSel(defaultSel); }, [sel, defaultSel]);

  const strategy = strategies.find((s) => s.id === sel);
  const sim = simulations.find((s) => s.strategyId === sel);
  const forStrategy = approvals.filter((a) => a.strategyId === sel).sort((x, y) => y.requestedAt - x.requestedAt);
  const approval = forStrategy.find((a) => !isDeadApproval(a) && !(["queued", "pending"].includes(a.status) && !!a.expiresAt && a.expiresAt <= now));
  const shown = approval ?? forStrategy[0]; // the live approval, else the most recent ended one so its outcome stays visible
  const tfApproval = shown?.backend === "truefoundry";
  const before = useMemo(() => initialStates(graph), [graph]);
  const blocked = strategy?.safety.status === "blocked";
  const executed = execution ? strategies.find((s) => s.id === execution.strategyId) : undefined;

  if (incident.abstained && incident.status !== "investigating") {
    return (
      <div className="panel border-warning/40">
        <EmptyState
          icon={<Ban size={20} />}
          title="No recovery proposed"
          body="The Confidence Engine abstained for this incident: evidence is insufficient to recommend an action, so no strategies were generated. Acting on a guess would add risk. Review what evidence is missing and obtain it first."
          action={<Button variant="gold" asChild><Link to={`/incidents/${incident.id}`}>See missing evidence</Link></Button>}
        />
      </div>
    );
  }
  if (strategies.length === 0) {
    return (
      <div className="panel p-8" aria-busy="true">
        <p className="text-[12px] font-medium text-gold">Recovery Strategist</p>
        <p className="mt-3 text-[15px] text-ivory">Strategies are being prepared. The agents are still investigating {incident.id}.</p>
        <Skeleton className="mt-6 h-40" />
      </div>
    );
  }

  const runSims = (ids: string[], mode: "run" | "compare") => {
    setBusy(mode);
    run.mutate(ids, { onSettled: () => setBusy(null), onSuccess: () => mode === "compare" && document.getElementById("comparison")?.scrollIntoView({ behavior: "smooth", block: "start" }) });
  };
  const stepsDone = execution?.steps ? execution.steps.filter((x) => x.status === "ok").length / Math.max(1, execution.steps.length) : null;
  const progress = execution ? (stepsDone ?? Math.min(1, (now - execution.startedAt) / 24000)) : 0;

  return (
    <>
      {execution && <ExecutionPanel execution={execution} name={executed?.name ?? execution.strategyId} now={now} progress={progress} onGraph={() => nav("/dependencies")} />}

      {d.recommendationRationale && (
        <div className="panel mb-5 border-l-[3px] border-l-gold p-4" role="note">
          <p className="app-section">Why this recommendation</p>
          <p className="mt-1.5 max-w-[80ch] text-[13.5px] leading-relaxed text-ivory/90">{d.recommendationRationale}</p>
        </div>
      )}

      <div role="radiogroup" aria-label="Recovery strategies" className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
        {strategies.map((s, i) => <StrategyCard key={s.id} s={s} index={i} selected={s.id === sel} sim={simulations.find((x) => x.strategyId === s.id)} onSelect={() => setSel(s.id)} />)}
      </div>

      <Panel className="mt-5" title="Recovery workflow" subtitle={strategy ? `Selected: ${strategy.name}` : "Select a strategy"}>
        {strategy && <RecoveryWorkflow strategy={strategy} simulated={!!sim} approval={shown} execution={execution} />}
        <div className="mt-5 flex flex-wrap items-center gap-3 border-t border-line pt-4" role="toolbar" aria-label="Simulation actions">
          <Button variant="gold" disabled={!strategy || run.isPending || !!execution} onClick={() => strategy && runSims([strategy.id], "run")}>
            {busy === "run" ? <Loader2 size={14} className="animate-spin" /> : <Play size={14} />} Run simulation
          </Button>
          <Button variant="outline" disabled={run.isPending || !!execution} onClick={() => runSims(strategies.map((s) => s.id), "compare")}>
            {busy === "compare" ? <Loader2 size={14} className="animate-spin" /> : <GitCompare size={14} />} Compare strategies
          </Button>
          <Tooltip content={sim ? "Open the full simulation report" : "Run a simulation for the selected strategy first"}>
            <span><Button variant="outline" disabled={!sim} onClick={() => setDetailOpen(true)}><Eye size={14} /> View simulation details</Button></span>
          </Tooltip>
          <span aria-hidden="true" className="mx-1 hidden h-6 w-px bg-line md:block" />
          <Tooltip content={blocked ? "Blocked by safety policy" : approval ? `Approval ${approval.status}` : "Ask a human to approve this strategy"}>
            <span>
              <Button variant="outline" disabled={!strategy || blocked || !!approval || approve.isPending || !!execution} onClick={() => strategy && approve.mutate({ incidentId: incident.id, strategyId: strategy.id, decision: "request" })}>
                <UserCheck size={14} /> Request human approval
              </Button>
            </span>
          </Tooltip>
          <Tooltip content={tfApproval ? "Execution starts automatically, from the backend, only after TrueFoundry approval. It cannot be triggered from this screen." : !sim ? "Simulate first" : approval?.status !== "approved" ? "Needs an approved backend approval" : "Open execution confirmation"}>
            <span className="md:ml-auto">
              <Button variant="danger" disabled={tfApproval || !strategy || blocked || !sim || approval?.status !== "approved" || !!execution} onClick={() => setExecOpen(true)}>
                <Zap size={14} /> Execute…
              </Button>
            </span>
          </Tooltip>
        </div>
      </Panel>

      {shown && <ApprovalPanel approval={shown} now={now} execution={execution} busy={approve.isPending} strategy={strategy} simulated={!!sim}
        onDecide={(decision) => approve.mutate({ approvalId: shown.id, decision })} onCancel={() => approve.mutate({ approvalId: shown.id, decision: "cancel" })} />}

      <div className="mt-5 grid gap-5 xl:grid-cols-2">
        <Panel title="Before" subtitle="Current incident state" bodyClassName="p-0">
          <div className="h-[300px]"><FlowGraph graph={graph} states={before} variant="mini" interactive={false} showControls={false} highlights={{ dependencies: false, rootCause: false, affected: false }} ariaLabel="Dependency graph before recovery" /></div>
        </Panel>
        <Panel title="After" subtitle={strategy ? `Predicted: ${strategy.name}` : "Select a strategy"} bodyClassName="p-0">
          <div className="h-[300px]">{strategy ? <FlowGraph graph={graph} states={strategy.afterStates} variant="mini" interactive={false} showControls={false} highlights={{ dependencies: false, rootCause: false, affected: false }} ariaLabel="Dependency graph after recovery" /> : null}</div>
        </Panel>
      </div>

      <div id="comparison" className="mt-5 scroll-mt-6"><Comparison strategies={strategies} sims={simulations} /></div>

      {strategies.length >= 3 && <div id="predictive" className="mt-5 scroll-mt-6"><PredictiveRecovery incidentId={incident.id} graph={graph} /></div>}

      {strategy && (
        <Panel className="mt-5" title="Selected strategy" subtitle={strategy.name}>
          <p className="text-[14px] leading-relaxed text-ivory">{strategy.summary}</p>
          <div className="mt-5 grid gap-5 md:grid-cols-3">
            <KV label="Business impact">{strategy.businessImpact.note}</KV>
            <KV label="Operational risk">{strategy.operationalRisk.note}</KV>
            <KV label="Rollback"><span className="inline-flex items-center gap-2"><Undo2 size={13} className="text-gold" />{strategy.rollbackNote}</span></KV>
          </div>
          <h3 className="mt-6 app-section">Steps</h3>
          <ol className="mt-2 list-decimal space-y-1 pl-5 text-[13px] text-ivory">{strategy.steps.map((s) => <li key={s}>{s}</li>)}</ol>
        </Panel>
      )}

      <AuditPanel incidentId={incident.id} />

      <SimulationSheet sim={detailOpen ? sim : undefined} strategy={strategy} onClose={() => setDetailOpen(false)} />
      {strategy && <ExecutionModal open={execOpen} onOpenChange={setExecOpen} strategy={strategy} approval={approval} simulated={!!sim} incidentId={incident.id} />}
    </>
  );
}

export function Recovery() {
  const { id, incidents, ready } = useActiveIncidentId();
  const q = useIncident(id);
  return (
    <>
      <PageHeader
        eyebrow="Recovery Simulator"
        title="Recovery intelligence"
        subtitle="Evaluate possible futures before changing the present. Simulate, compare, get a human decision, then execute with verification."
        source={q.data?.source}
        actions={<IncidentSwitcherBar />}
      />
      {ready && incidents.length === 0 ? (
        <div className="panel"><EmptyState title="No incident to recover" body="Simulate an incident to evaluate recovery strategies." action={<SimulateIncidentButton />} /></div>
      ) : (
        <QueryBoundary query={q} skeleton={<Skeleton className="h-[520px]" />}>{(d) => <Body key={d.incident.id} d={d} />}</QueryBoundary>
      )}
    </>
  );
}
