import { Activity, AlertOctagon, Bot, Gauge, Server, Timer, Workflow } from "lucide-react";
import { useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { CartesianGrid, Bar, BarChart, Line, LineChart, ResponsiveContainer, Tooltip as RTooltip, XAxis, YAxis, Cell } from "recharts";
import {
  AgentStatusBadge, EmptyState, IncidentStatusBadge, MetricCard, PageHeader, Panel, QueryBoundary, SeverityBadge, StateBadge,
} from "../components/app/common";
import { ServiceInspector } from "../components/app/ServiceInspector";
import { SimulateIncidentButton } from "../components/app/SimulateIncident";
import { AXIS, COLORS, DarkTooltip, GRID, Legend } from "../components/charts/theme";
import { FlowGraph } from "../components/graph/FlowGraph";
import { Button } from "../components/ui/button";
import { Skeleton } from "../components/ui/skeleton";
import { useDashboard } from "../hooks/queries";
import { TONE_TEXT } from "../lib/status";
import { fmtAgo, fmtTime, num } from "../lib/utils";
import { useNow } from "../hooks/useNow";
import type { Dashboard, ServiceId } from "../types";

function CommandSkeleton() {
  return (
    <div className="space-y-6" aria-busy="true" aria-label="Loading command centre">
      <div className="grid grid-cols-2 gap-4 md:grid-cols-3 xl:grid-cols-6">
        {Array.from({ length: 6 }).map((_, i) => <Skeleton key={i} className="h-[130px]" />)}
      </div>
      <div className="grid gap-5 xl:grid-cols-[1fr_1.5fr_1fr]">
        <Skeleton className="h-[440px]" /><Skeleton className="h-[440px]" /><Skeleton className="h-[440px]" />
      </div>
      <Skeleton className="h-72" />
    </div>
  );
}

const dot: Record<string, string> = { critical: "bg-critical", warning: "bg-warning", info: "bg-gold", success: "bg-success" };

function Body({ d }: { d: Dashboard }) {
  const nav = useNavigate();
  const now = useNow(5000);
  const [selected, setSelected] = useState<ServiceId | null>(null);
  const m = d.metrics;
  const health = m.infrastructureHealthPct;

  const perf = useMemo(() => d.performance, [d.performance]);

  return (
    <>
      <div className="grid grid-cols-2 gap-4 md:grid-cols-3 xl:grid-cols-6">
        <MetricCard index={0} label="Active incidents" value={m.activeIncidents} icon={<Activity size={16} />} tone={m.activeIncidents ? "warning" : "success"} hint={m.activeIncidents ? "Open and not yet resolved" : "Nothing open"} />
        <MetricCard index={1} label="Critical incidents" value={m.criticalIncidents} icon={<AlertOctagon size={16} />} tone={m.criticalIncidents ? "critical" : "success"} hint="SEV-1, unresolved" />
        <MetricCard index={2} label="Infrastructure health" value={`${health}%`} icon={<Gauge size={16} />} tone={health >= 90 ? "success" : health >= 60 ? "warning" : "critical"} hint="Healthy = 1, degraded/unknown = ½" />
        <MetricCard index={3} label="Services monitored" value={m.servicesMonitored} icon={<Server size={16} />} hint={`${d.services.filter((s) => s.state === "unknown").length} without telemetry`} />
        <MetricCard index={4} label="Agents active" value={`${m.agentsActive}/${m.agentsTotal}`} icon={<Bot size={16} />} hint="Running or awaiting approval" />
        <MetricCard index={5} label="Mean time to recovery" value={m.mttrMin == null ? "—" : `${m.mttrMin}m`} icon={<Timer size={16} />} hint="Resolved incidents in memory" />
      </div>

      <div className="mt-6 grid gap-5 xl:grid-cols-[1fr_1.5fr_1fr]">
        <Panel title="Live incident activity" subtitle="Newest first" bodyClassName="p-0" className="max-h-[520px]">
          {d.activity.length === 0 ? (
            <EmptyState title="All quiet" body="No incident activity yet. Simulate an incident to watch the agents work." />
          ) : (
            <ul className="max-h-[430px] divide-y divide-line/70 overflow-y-auto">
              {d.activity.map((a) => (
                <li key={a.id}>
                  <button onClick={() => a.incidentId && nav(`/incidents/${a.incidentId}`)} className="flex w-full gap-3 px-5 py-3.5 text-left transition-colors hover:bg-ivory/[0.03]">
                    <span className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${dot[a.tone]}`} />
                    <span className="min-w-0">
                      <span className={`block text-[13px] leading-snug ${TONE_TEXT[a.tone]}`}>{a.message}</span>
                      <span className="mt-1 block font-mono text-[10px] uppercase tracking-label text-mute">{fmtTime(a.ts)} · {fmtAgo(a.ts, now)}</span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </Panel>

        <Panel
          title="Infrastructure dependency graph"
          subtitle={d.graph.incidentId ? `Worst-case view across open incidents · focus ${d.graph.incidentId}` : "All services nominal"}
          actions={<Button size="sm" variant="outline" asChild><Link to="/dependencies">Open <Workflow size={12} /></Link></Button>}
          bodyClassName="p-0"
          className="min-h-[440px]"
        >
          <div className="h-[390px]">
            <FlowGraph graph={d.graph} variant="mini" selectedId={selected} onSelect={setSelected} showControls={false} highlights={{ dependencies: true, rootCause: false, affected: false }} ariaLabel="Infrastructure dependency graph overview" />
          </div>
        </Panel>

        <Panel title="AI agent activity" subtitle={d.agentActivity[0]?.incidentId ? `Workflow for ${d.agentActivity[0].incidentId}` : undefined} actions={<Button size="sm" variant="outline" asChild><Link to="/agents">Control room</Link></Button>} bodyClassName="p-0" className="max-h-[520px]">
          {d.agentActivity.length === 0 ? (
            <EmptyState icon={<Bot size={20} />} title="No agents running" body="Agents start when an incident is opened." />
          ) : (
            <ul className="max-h-[430px] divide-y divide-line/70 overflow-y-auto">
              {d.agentActivity.map((a) => (
                <li key={a.agentId} className="flex items-start justify-between gap-3 px-5 py-3.5">
                  <div className="min-w-0">
                    <p className="text-[13px] font-medium text-ivory">{a.name}</p>
                    <p className="mt-0.5 line-clamp-2 text-[12px] leading-snug text-mute">{a.task}</p>
                  </div>
                  <AgentStatusBadge status={a.status} />
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </div>

      <div className="mt-5 grid gap-5 xl:grid-cols-2">
        <Panel title="Service health" bodyClassName="p-0">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[520px] text-left text-[13px]">
              <thead className="font-mono text-[10px] uppercase tracking-label text-mute">
                <tr className="border-b border-line">
                  <th className="px-5 py-3 font-normal">Service</th><th className="px-3 py-3 font-normal">State</th>
                  <th className="px-3 py-3 text-right font-normal">Latency</th><th className="px-3 py-3 text-right font-normal">Errors</th><th className="px-5 py-3 text-right font-normal">Util</th>
                </tr>
              </thead>
              <tbody>
                {d.services.map((s) => (
                  <tr key={s.id} onClick={() => setSelected(s.id)} tabIndex={0} onKeyDown={(e) => e.key === "Enter" && setSelected(s.id)} className="cursor-pointer border-b border-line/60 transition-colors last:border-0 hover:bg-ivory/[0.03] focus-visible:bg-ivory/[0.05]">
                    <td className="px-5 py-3 text-ivory">{s.name}</td>
                    <td className="px-3 py-3"><StateBadge state={s.state} /></td>
                    <td className="px-3 py-3 text-right font-mono text-[12px] text-ivory">{num(s.metrics.latencyMs, " ms")}</td>
                    <td className="px-3 py-3 text-right font-mono text-[12px] text-ivory">{num(s.metrics.errorRate, "%", 1)}</td>
                    <td className="px-5 py-3 text-right font-mono text-[12px] text-ivory">{num(s.metrics.utilization, "%")}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Panel>

        <Panel title="Recent incidents" bodyClassName="p-0">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[520px] text-left text-[13px]">
              <thead className="font-mono text-[10px] uppercase tracking-label text-mute">
                <tr className="border-b border-line">
                  <th className="px-5 py-3 font-normal">Incident</th><th className="px-3 py-3 font-normal">Severity</th><th className="px-3 py-3 font-normal">Status</th><th className="px-5 py-3 text-right font-normal">Resolution</th>
                </tr>
              </thead>
              <tbody>
                {d.recent.map((r) => (
                  <tr key={r.id} className="border-b border-line/60 transition-colors last:border-0 hover:bg-ivory/[0.03]">
                    <td className="px-5 py-3">
                      <Link to={r.href} className="block text-ivory hover:text-gold">
                        <span className="font-mono text-[11px] text-gold">{r.id}</span>
                        <span className="block max-w-[260px] truncate">{r.title}</span>
                      </Link>
                    </td>
                    <td className="px-3 py-3"><SeverityBadge severity={r.severity} /></td>
                    <td className="px-3 py-3"><IncidentStatusBadge status={r.status} /></td>
                    <td className="px-5 py-3 text-right font-mono text-[12px] text-ivory">{r.resolutionMin == null ? "—" : `${r.resolutionMin}m`}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Panel>
      </div>

      <div className="mt-5 grid gap-5 xl:grid-cols-[1.4fr_1fr_1fr]">
        <Panel title="Performance analytics" subtitle="Checkout, 30 minute window (demo telemetry)">
          <div className="h-[240px]" role="img" aria-label="Line chart of checkout latency and error rate over the last 30 minutes">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={perf} margin={{ top: 8, right: 8, left: -12, bottom: 0 }}>
                <CartesianGrid {...GRID} />
                <XAxis dataKey="t" {...AXIS} interval={5} />
                <YAxis yAxisId="l" {...AXIS} axisLine={false} width={48} />
                <YAxis yAxisId="r" orientation="right" {...AXIS} axisLine={false} width={40} unit="%" />
                <RTooltip content={<DarkTooltip />} cursor={{ stroke: "#C9A96E55" }} />
                <Line yAxisId="l" name="Latency (ms)" dataKey="latencyMs" stroke={COLORS.gold} strokeWidth={2} dot={false} />
                <Line yAxisId="r" name="Error rate (%)" dataKey="errorRate" stroke={COLORS.critical} strokeWidth={2} dot={false} />
              </LineChart>
            </ResponsiveContainer>
          </div>
          <Legend items={[["Latency (ms)", COLORS.gold], ["Error rate (%)", COLORS.critical]]} />
        </Panel>

        <Panel title="Recovery analytics" subtitle="Minutes to resolve, recent incidents">
          {d.recoveryAnalytics.length === 0 ? (
            <EmptyState title="No resolved incidents" body="Resolution times appear once incidents are recovered." />
          ) : (
            <div className="h-[240px]" role="img" aria-label="Bar chart of resolution time per incident">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={d.recoveryAnalytics} margin={{ top: 8, right: 0, left: -18, bottom: 0 }}>
                  <CartesianGrid {...GRID} />
                  <XAxis dataKey="label" {...AXIS} tickFormatter={(v: string) => v.replace("INC-", "")} />
                  <YAxis {...AXIS} axisLine={false} unit="m" />
                  <RTooltip content={<DarkTooltip unit=" min" />} cursor={{ fill: "#C9A96E14" }} />
                  <Bar name="Resolution" dataKey="minutes" radius={[3, 3, 0, 0]}>
                    {d.recoveryAnalytics.map((r) => <Cell key={r.label} fill={r.minutes > 30 ? COLORS.warning : COLORS.gold} />)}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </Panel>

        <Panel title="Event timeline" bodyClassName="p-0" className="max-h-[360px]">
          {d.timeline.length === 0 ? <EmptyState title="No events" /> : (
            <ol className="relative max-h-[290px] overflow-y-auto px-5 py-4">
              <span aria-hidden="true" className="absolute bottom-4 left-[25px] top-4 w-px bg-line" />
              {d.timeline.map((t) => (
                <li key={t.id} className="relative flex gap-4 pb-4 last:pb-0">
                  <span className={`relative z-10 mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full ring-4 ring-charcoal ${dot[t.tone]}`} />
                  <div className="min-w-0">
                    <p className="text-[12.5px] leading-snug text-ivory">{t.message}</p>
                    <p className="mt-0.5 font-mono text-[10px] uppercase tracking-label text-mute">{fmtTime(t.ts)}</p>
                  </div>
                </li>
              ))}
            </ol>
          )}
        </Panel>
      </div>

      <ServiceInspector graph={d.graph} serviceId={selected} onClose={() => setSelected(null)} onSelect={setSelected} />
    </>
  );
}

export function CommandCentre() {
  const q = useDashboard();
  return (
    <>
      <PageHeader
        eyebrow="Command Centre"
        title="Operations at a glance"
        subtitle="Live incident state, dependency health and agent activity for the selected environment."
        source={q.data?.source}
        actions={<SimulateIncidentButton />}
      />
      <QueryBoundary query={q} skeleton={<CommandSkeleton />}>{(d) => <Body d={d} />}</QueryBoundary>
    </>
  );
}
