import { useReducedMotion } from "framer-motion";
import { Bot, Server, Timer, Workflow } from "lucide-react";
import { useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { CartesianGrid, Bar, BarChart, Line, LineChart, ResponsiveContainer, Tooltip as RTooltip, XAxis, YAxis, Cell } from "recharts";
import {
  AgentStatusBadge, EmptyState, IncidentStatusBadge, MetricCard, PageHeader, Panel, QueryBoundary, SeverityBadge, StateBadge,
} from "../components/app/common";
import { CascadeList } from "../components/app/CascadeList";
import { ServiceInspector } from "../components/app/ServiceInspector";
import { SituationBrief, blastOf } from "../components/app/SituationBrief";
import { SimulateIncidentButton } from "../components/app/SimulateIncident";
import { AXIS, COLORS, DarkTooltip, GRID, Legend } from "../components/charts/theme";
import { FlowGraph, cascadeHops } from "../components/graph/FlowGraph";
import { Button } from "../components/ui/button";
import { Skeleton } from "../components/ui/skeleton";
import { useDashboard } from "../hooks/queries";
import { TONE_TEXT } from "../lib/status";
import { fmtAgo, fmtTime, num } from "../lib/utils";
import { useNow } from "../hooks/useNow";
import type { Dashboard, ServiceId } from "../types";

function CommandSkeleton() {
  return (
    <div className="space-y-5" aria-busy="true" aria-label="Loading command centre">
      <Skeleton className="h-[270px]" />
      <div className="grid gap-3 sm:grid-cols-3">
        {Array.from({ length: 3 }).map((_, i) => <Skeleton key={i} className="h-[96px]" />)}
      </div>
      <div className="grid gap-5 xl:grid-cols-[minmax(0,1.7fr)_minmax(0,1fr)]">
        <Skeleton className="h-[460px]" /><Skeleton className="h-[460px]" />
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
  const animateCharts = !useReducedMotion();

  const perf = useMemo(() => d.performance, [d.performance]);

  const hops = cascadeHops(d.graph.rootCauseId, d.graph.edges, (id) => d.graph.services.find((x) => x.id === id)?.state ?? "unknown");
  const cascade = d.graph.services
    .filter((x) => hops.has(x.id))
    .sort((a, b) => hops.get(a.id)! - hops.get(b.id)!);
  const blast = blastOf(d);

  return (
    <>
      <div className="rise">
        <SituationBrief d={d} />
      </div>

      <div style={{ animationDelay: "60ms" }} className="rise mt-5 grid gap-3 sm:grid-cols-3">
        <MetricCard label="Services monitored" value={m.servicesMonitored} icon={<Server size={15} />} hint={`${d.services.filter((s) => s.state === "unknown").length} without telemetry`} />
        <MetricCard label="Agents active" value={`${m.agentsActive}/${m.agentsTotal}`} icon={<Bot size={15} />} hint="Running or awaiting approval" />
        <MetricCard label="Mean time to recovery" value={m.mttrMin == null ? "—" : `${m.mttrMin}m`} icon={<Timer size={15} />} hint="Resolved incidents in memory" />
      </div>

      <div style={{ animationDelay: "120ms" }} className="rise mt-5 grid gap-5 xl:grid-cols-[minmax(0,1.7fr)_minmax(0,1fr)]">
        <Panel
          title="Failure cascade"
          subtitle={d.graph.incidentId ? `Worst-case view across open incidents · focus ${d.graph.incidentId}` : "All services nominal"}
          actions={<Button size="sm" variant="outline" asChild><Link to="/dependencies">Open graph <Workflow size={12} /></Link></Button>}
          bodyClassName="p-0"
          className="min-h-[440px]"
        >
          <div className="h-[360px]">
            <FlowGraph graph={d.graph} variant="mini" selectedId={selected} onSelect={setSelected} showControls={false} highlights={{ dependencies: true, rootCause: true, affected: false }} ariaLabel="Failure cascade across the dependency graph" />
          </div>
          <ul className="flex flex-wrap items-center gap-x-5 gap-y-1.5 border-t border-line/80 px-5 py-3 text-[12px] text-mute">
            <li className="flex items-center gap-2"><span className="rounded bg-gold px-1.5 py-px text-[10px] font-semibold text-obsidian">Root cause</span></li>
            <li className="flex items-center gap-2"><span className="h-0.5 w-5 rounded bg-critical" aria-hidden="true" />Failure path</li>
            <li className="flex items-center gap-2"><span className="grid h-4 w-4 place-items-center rounded-full border border-warning/60 font-mono text-[9px] text-warning" aria-hidden="true">1</span>Hops from root cause</li>
            <li className="ml-auto hidden sm:block">Select a service to trace its dependencies</li>
          </ul>
        </Panel>

        <Panel
          title="Blast radius"
          subtitle={d.graph.incidentId ? `${blast.affected} of ${blast.total} services affected · ordered by distance from the root cause` : "Nothing affected"}
          bodyClassName="p-0"
          className="min-h-[440px]"
        >
          {cascade.length === 0 ? (
            <EmptyState title="No cascade" body="When a service fails, the services it takes down appear here in order of impact." className="py-10" />
          ) : (
            <CascadeList graph={d.graph} selectedId={selected} onSelect={setSelected} />
          )}
        </Panel>
      </div>

      <div style={{ animationDelay: "180ms" }} className="rise mt-5 grid gap-5 xl:grid-cols-3">
        <Panel title="Live incident activity" subtitle="Newest first" bodyClassName="p-0" className="max-h-[460px]">
          {d.activity.length === 0 ? (
            <EmptyState title="All quiet" body="No incident activity yet. Simulate an incident to watch the agents work." />
          ) : (
            <ul className="max-h-[370px] divide-y divide-line/70 overflow-y-auto">
              {d.activity.map((a) => (
                <li key={a.id}>
                  <button onClick={() => a.incidentId && nav(`/incidents/${a.incidentId}`)} className="flex w-full gap-3 px-5 py-3 text-left transition-colors hover:bg-ivory/[0.03]">
                    <span className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${dot[a.tone]}`} />
                    <span className="min-w-0">
                      <span className={`block text-[13px] leading-snug ${TONE_TEXT[a.tone]}`}>{a.message}</span>
                      <span className="mt-1 block text-[11.5px] text-mute">{fmtTime(a.ts)} · {fmtAgo(a.ts, now)}</span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </Panel>

        <Panel title="AI agent activity" subtitle={d.agentActivity[0]?.incidentId ? `Workflow for ${d.agentActivity[0].incidentId}` : undefined} actions={<Button size="sm" variant="outline" asChild><Link to="/agents">Control room</Link></Button>} bodyClassName="p-0" className="max-h-[460px]">
          {d.agentActivity.length === 0 ? (
            <EmptyState icon={<Bot size={20} />} title="No agents running" body="Agents start when an incident is opened." />
          ) : (
            <ul className="max-h-[370px] divide-y divide-line/70 overflow-y-auto">
              {d.agentActivity.map((a) => (
                <li key={a.agentId} className="flex items-start justify-between gap-3 px-5 py-3">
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

        <Panel title="Event timeline" bodyClassName="p-0" className="max-h-[460px]">
          {d.timeline.length === 0 ? <EmptyState title="No events" /> : (
            <ol className="relative max-h-[370px] overflow-y-auto px-5 py-4">
              <span aria-hidden="true" className="absolute bottom-4 left-[25px] top-4 w-px bg-line" />
              {d.timeline.map((t) => (
                <li key={t.id} className="relative flex gap-4 pb-4 last:pb-0">
                  <span className={`relative z-10 mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full ring-4 ring-charcoal ${dot[t.tone]}`} />
                  <div className="min-w-0">
                    <p className="text-[12.5px] leading-snug text-ivory">{t.message}</p>
                    <p className="mt-0.5 text-[11.5px] text-mute">{fmtTime(t.ts)}</p>
                  </div>
                </li>
              ))}
            </ol>
          )}
        </Panel>
      </div>

      <div style={{ animationDelay: "240ms" }} className="rise mt-5 grid gap-5 2xl:grid-cols-2">
        <Panel title="Service health" bodyClassName="p-0">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[520px] text-left text-[13px]">
              <thead className="text-[11.5px] font-medium text-mute">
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
              <thead className="text-[11.5px] font-medium text-mute">
                <tr className="border-b border-line">
                  <th className="px-5 py-3 font-normal">Incident</th><th className="px-3 py-3 font-normal">Severity</th><th className="px-3 py-3 font-normal">Status</th><th className="px-5 py-3 text-right font-normal">Resolution</th>
                </tr>
              </thead>
              <tbody>
                {d.recent.map((r) => (
                  <tr key={r.id} className="border-b border-line/60 transition-colors last:border-0 hover:bg-ivory/[0.03]">
                    <td className="px-5 py-3">
                      <Link to={r.href} className="block text-ivory hover:text-gold">
                        <span className="font-mono text-[11px] text-gold-pale">{r.id}</span>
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

      <div style={{ animationDelay: "300ms" }} className="rise mt-5 grid gap-5 xl:grid-cols-[1.4fr_1fr]">
        <Panel title="Performance analytics" subtitle="Checkout, 30 minute window (demo telemetry)">
          <div className="h-[240px]" role="img" aria-label="Line chart of checkout latency and error rate over the last 30 minutes">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={perf} margin={{ top: 8, right: 8, left: -12, bottom: 0 }}>
                <CartesianGrid {...GRID} />
                <XAxis dataKey="t" {...AXIS} interval={5} />
                <YAxis yAxisId="l" {...AXIS} axisLine={false} width={48} />
                <YAxis yAxisId="r" orientation="right" {...AXIS} axisLine={false} width={40} unit="%" />
                <RTooltip content={<DarkTooltip />} cursor={{ stroke: "#C9A96E55" }} />
                <Line isAnimationActive={animateCharts} animationDuration={700} yAxisId="l" name="Latency (ms)" dataKey="latencyMs" stroke={COLORS.gold} strokeWidth={2} dot={false} />
                <Line isAnimationActive={animateCharts} animationDuration={700} yAxisId="r" name="Error rate (%)" dataKey="errorRate" stroke={COLORS.critical} strokeWidth={2} dot={false} />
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
                  <Bar isAnimationActive={animateCharts} animationDuration={700} name="Resolution" dataKey="minutes" radius={[3, 3, 0, 0]}>
                    {d.recoveryAnalytics.map((r) => <Cell key={r.label} fill={r.minutes > 30 ? COLORS.warning : COLORS.gold} />)}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>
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
        title="Operations overview"
        subtitle="System health, active incidents, root cause, blast radius and the recommended recovery for the selected environment."
        source={q.data?.source}
        actions={<SimulateIncidentButton />}
      />
      <QueryBoundary query={q} skeleton={<CommandSkeleton />}>{(d) => <Body d={d} />}</QueryBoundary>
    </>
  );
}
