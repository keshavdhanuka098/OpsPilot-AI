import { ArrowRight, Ban, CheckCircle2, ShieldCheck, Undo2 } from "lucide-react";
import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { useIncident } from "../../hooks/queries";
import { useNow } from "../../hooks/useNow";
import { STATE_META } from "../../lib/status";
import { cn, fmtAgo } from "../../lib/utils";
import type { Dashboard, Incident, RecoveryStrategy, Service } from "../../types";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Skeleton } from "../ui/skeleton";
import { IncidentStatusBadge, SeverityBadge } from "./common";

/** The one incident the Command Centre talks about: the estate graph's focus, else the most severe open incident. */
export function focusIncident(d: Dashboard): Incident | null {
  const open = d.incidents.filter((i) => i.status !== "resolved");
  if (open.length === 0) return null;
  const rank = { critical: 0, high: 1, medium: 2, low: 3 } as const;
  return open.find((i) => i.id === d.graph.incidentId) ?? [...open].sort((a, b) => rank[a.severity] - rank[b.severity] || b.detectedAt - a.detectedAt)[0]!;
}

/** Share of services that are not healthy. Uses the backend's own blast-radius figure when it provides one. */
export function blastOf(d: Dashboard) {
  const total = d.services.length;
  const affected = d.graph.affectedIds.length;
  const computed = total ? Math.round((affected / total) * 100) : 0;
  return { affected, total, pct: d.graph.analysis?.blastPct ?? computed, fromBackend: d.graph.analysis != null };
}

function Cell({ label, children, className }: { label: string; children: ReactNode; className?: string }) {
  return (
    <div className={cn("min-w-0 px-5 py-4", className)}>
      <dt className="app-label">{label}</dt>
      <dd className="mt-1.5">{children}</dd>
    </div>
  );
}

function RecommendedRecovery({ incident }: { incident: Incident }) {
  const q = useIncident(incident.id);
  const detail = q.data?.data;
  const rec: RecoveryStrategy | undefined = detail?.strategies.find((s) => s.recommended);
  const exec = detail?.execution;

  let body: ReactNode;
  if (incident.abstained && incident.status !== "investigating") {
    body = (
      <div className="flex items-start gap-3">
        <Ban size={18} className="mt-0.5 shrink-0 text-warning" aria-hidden="true" />
        <div>
          <p className="text-[14px] font-medium text-ivory">No recovery proposed: the AI abstained</p>
          <p className="mt-0.5 text-[12.5px] leading-snug text-mute">Evidence is insufficient to recommend an action. Review the missing evidence before anyone acts.</p>
        </div>
      </div>
    );
  } else if (q.isPending && q.fetchStatus !== "idle") {
    body = <div className="space-y-2" aria-busy="true"><Skeleton className="h-5 w-2/3" /><Skeleton className="h-4 w-1/2" /></div>;
  } else if (!rec) {
    body = (
      <div>
        <p className="text-[14px] font-medium text-ivory">{incident.status === "investigating" ? "Agents are still investigating" : "No recommended strategy"}</p>
        <p className="mt-0.5 text-[12.5px] text-mute">{incident.status === "investigating" ? "A recovery plan appears once the evidence clears the confidence threshold." : "No strategy is marked as recommended for this incident."}</p>
      </div>
    );
  } else {
    body = (
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          <p className="text-[15px] font-semibold text-ivory">{rec.name}</p>
          {exec && <Badge tone={exec.status === "completed" ? "success" : exec.status === "failed" || exec.status === "rolled_back" ? "critical" : "gold"}>{exec.status === "completed" ? "Executed and verified" : exec.status === "rolled_back" ? "Rolled back" : exec.status === "failed" ? "Execution failed" : "Executing"}</Badge>}
        </div>
        <p className="mt-1 max-w-[70ch] text-[12.5px] leading-snug text-mute">{rec.action}</p>
        <dl className="mt-3 flex flex-wrap gap-x-7 gap-y-2 text-[12.5px]">
          <div><dt className="app-label">Est. recovery</dt><dd className="app-num text-ivory">{rec.estRecoveryMin} min</dd></div>
          <div><dt className="app-label">Blast radius left</dt><dd className="app-num text-ivory">{rec.remainingBlastPct}%</dd></div>
          <div><dt className="app-label">Rollback</dt><dd className={cn("inline-flex items-center gap-1", rec.rollbackAvailable ? "text-success" : "text-critical")}><Undo2 size={12} aria-hidden="true" />{rec.rollbackAvailable ? "Available" : "None"}</dd></div>
          <div><dt className="app-label">Safety</dt><dd className="inline-flex items-center gap-1 text-ivory">{rec.safety.status === "blocked" ? <Ban size={12} className="text-critical" aria-hidden="true" /> : <ShieldCheck size={12} className="text-gold" aria-hidden="true" />}{rec.safety.status === "blocked" ? "Blocked by policy" : "Human approval required"}</dd></div>
        </dl>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4 border-t border-line px-5 py-4 md:flex-row md:items-center md:justify-between">
      <div className="min-w-0 flex-1">
        <p className="app-label mb-1.5 flex items-center gap-2">
          Recommended recovery
          <Badge tone="neutral">Simulated execution</Badge>
        </p>
        {body}
      </div>
      <div className="flex shrink-0 flex-wrap gap-2">
        <Button variant="gold" asChild><Link to="/recovery">Review recovery plan <ArrowRight size={14} /></Link></Button>
        <Button variant="outline" asChild><Link to={`/incidents/${incident.id}`}>Open investigation</Link></Button>
      </div>
    </div>
  );
}

/**
 * First thing an on-call engineer reads: how healthy is the estate, what is on fire, why, how far it has spread,
 * and what the system recommends. Everything is derived from the dashboard and incident payloads. Nothing is invented.
 */
export function SituationBrief({ d }: { d: Dashboard }) {
  const now = useNow(5000);
  const m = d.metrics;
  const incident = focusIncident(d);
  const blast = blastOf(d);
  const byId = Object.fromEntries(d.graph.services.map((s) => [s.id, s])) as Record<string, Service>;
  const root = d.graph.rootCauseId ? byId[d.graph.rootCauseId] : undefined;
  const healthy = d.services.filter((s) => s.state === "healthy").length;
  const unknown = d.services.filter((s) => s.state === "unknown").length;
  const health = m.infrastructureHealthPct;
  const healthTone = health >= 90 ? "text-success" : health >= 60 ? "text-warning" : "text-critical";
  const healthBar = health >= 90 ? "bg-success" : health >= 60 ? "bg-warning" : "bg-critical";

  const headline = !incident ? "All systems operational" : m.criticalIncidents > 0 ? "Critical incident in progress" : "Incident in progress";
  const accent = !incident ? "border-l-success" : m.criticalIncidents > 0 ? "border-l-critical" : "border-l-warning";

  return (
    <section aria-label="Situation summary" className={cn("panel overflow-hidden border-l-[3px]", accent)}>
      <div className="flex flex-wrap items-center justify-between gap-3 px-5 pt-4">
        <div className="flex flex-wrap items-center gap-3">
          <h2 className="text-[18px] font-semibold text-ivory">{headline}</h2>
          {incident && <SeverityBadge severity={incident.severity} />}
          {incident && <IncidentStatusBadge status={incident.status} />}
        </div>
        {incident && <p className="text-[12px] text-mute"><span className="app-num text-gold-pale">{incident.id}</span> · detected {fmtAgo(incident.detectedAt, now)}</p>}
      </div>
      {incident && <p className="mt-1 px-5 text-[13.5px] leading-snug text-ivory/90">{incident.title}</p>}
      {!incident && <p className="mt-1 px-5 text-[13px] text-mute">No open incidents. Simulate one to watch detection, root cause analysis and recovery planning end to end.</p>}

      <dl className="mt-4 grid divide-y divide-line border-t border-line sm:grid-cols-2 sm:divide-y-0 lg:grid-cols-4 lg:divide-x">
        <Cell label="System health" className="sm:border-b sm:border-line lg:border-b-0">
          <p className={cn("text-[28px] font-semibold leading-none tabular-nums", healthTone)}>{health}%</p>
          <div className="mt-2.5 h-1.5 overflow-hidden rounded-full bg-elevated" role="meter" aria-label="Infrastructure health" aria-valuenow={health} aria-valuemin={0} aria-valuemax={100}>
            <div className={cn("h-full rounded-full transition-[width] duration-500", healthBar)} style={{ width: `${health}%` }} />
          </div>
          <p className="mt-2 text-[12px] text-mute">{healthy} of {d.services.length} services healthy{unknown ? `, ${unknown} without telemetry` : ""}</p>
        </Cell>

        <Cell label="Active incidents" className="sm:border-b sm:border-line sm:border-l-0 lg:border-b-0">
          <p className="text-[28px] font-semibold leading-none tabular-nums text-ivory">{m.activeIncidents}</p>
          <p className="mt-2.5 text-[12px] text-mute">{m.criticalIncidents} critical (SEV-1) · {m.agentsActive}/{m.agentsTotal} agents active</p>
        </Cell>

        <Cell label="Root cause">
          {incident?.abstained && incident.status !== "investigating" ? (
            <>
              <p className="text-[15px] font-semibold text-warning">Not determined</p>
              <p className="mt-1.5 text-[12px] leading-snug text-mute">The AI abstained rather than guess. See the investigation for missing evidence.</p>
            </>
          ) : root ? (
            <>
              <p className="flex items-center gap-2 text-[15px] font-semibold text-ivory">
                <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: STATE_META[root.state].hex }} aria-hidden="true" />
                {root.name}
              </p>
              <p className="mt-1.5 line-clamp-3 text-[12px] leading-snug text-mute">{root.note ?? `${root.kind}, owned by ${root.owner}`}</p>
            </>
          ) : incident ? (
            <>
              <p className="text-[15px] font-semibold text-ivory">Investigating</p>
              <p className="mt-1.5 text-[12px] text-mute">Agents are gathering evidence.</p>
            </>
          ) : (
            <p className="text-[13px] text-mute">Nothing to diagnose.</p>
          )}
        </Cell>

        <Cell label="Blast radius">
          {incident ? (
            <>
              <p className="text-[28px] font-semibold leading-none tabular-nums text-ivory">
                {blast.affected}<span className="text-[16px] font-medium text-mute"> of {blast.total} services</span>
              </p>
              <ul className="mt-2.5 flex flex-wrap gap-1.5" aria-label="Affected services">
                {d.graph.affectedIds.map((id) => {
                  const s = byId[id];
                  return s ? (
                    <li key={id} className="inline-flex items-center gap-1.5 rounded-full border border-line px-2 py-0.5 text-[11px] text-ivory">
                      <span className="h-1.5 w-1.5 rounded-full" style={{ background: STATE_META[s.state].hex }} aria-hidden="true" />
                      {s.name}
                    </li>
                  ) : null;
                })}
              </ul>
              {d.graph.analysis && <p className="mt-2 text-[12px] text-mute">Business impact: <span className="capitalize text-ivory">{d.graph.analysis.businessImpact.level}</span></p>}
            </>
          ) : (
            <p className="text-[13px] text-mute">No services affected.</p>
          )}
        </Cell>
      </dl>

      {incident ? (
        <RecommendedRecovery incident={incident} />
      ) : (
        <div className="flex items-center gap-2 border-t border-line px-5 py-3.5 text-[12.5px] text-mute">
          <CheckCircle2 size={14} className="text-success" aria-hidden="true" /> No recovery needed.
        </div>
      )}
    </section>
  );
}
