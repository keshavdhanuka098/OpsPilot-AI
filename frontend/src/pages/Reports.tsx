import { Download } from "lucide-react";
import { useMemo, useState } from "react";
import { Bar, BarChart, CartesianGrid, Legend as RLegend, Line, LineChart, ResponsiveContainer, Tooltip as RTooltip, XAxis, YAxis } from "recharts";
import { IncidentReportPanel } from "../components/app/IncidentReportPanel";
import { EmptyState, MetricCard, PageHeader, Panel, QueryBoundary } from "../components/app/common";
import { AXIS, COLORS, DarkTooltip, GRID } from "../components/charts/theme";
import { Button } from "../components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "../components/ui/dropdown-menu";
import { Input } from "../components/ui/input";
import { Skeleton } from "../components/ui/skeleton";
import { useReport } from "../hooks/queries";
import { download, pct, toCsv } from "../lib/utils";
import { useAppStore } from "../stores/appStore";
import type { DateRange, Report } from "../types";

const iso = (d: Date) => d.toISOString().slice(0, 10);
const daysAgo = (n: number) => iso(new Date(Date.now() - n * 86_400_000));
const PRESETS = [["7d", 6], ["30d", 29], ["90d", 89]] as const;
const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
const short = (d: string) => d.slice(5);

function exportReport(r: Report, kind: "csv" | "json") {
  const name = `opspilot-report-${r.range.from}_${r.range.to}`;
  if (kind === "json") return download(`${name}.json`, JSON.stringify(r, null, 2), "application/json");
  const rows = r.incidentFrequency.map((p, i) => ({
    date: p.date, incidents: p.count, mttd_min: r.mttd[i]?.minutes ?? null, mttr_min: r.mttr[i]?.minutes ?? null, unsafe_blocks: r.unsafeBlocks[i]?.count ?? 0,
  }));
  download(`${name}.csv`, toCsv(rows), "text/csv");
}

function Body({ r }: { r: Report }) {
  const total = r.incidentFrequency.reduce((a, b) => a + b.count, 0);
  const blocks = r.unsafeBlocks.reduce((a, b) => a + b.count, 0);
  const mttd = avg(r.mttd.map((x) => x.minutes));
  const mttr = avg(r.mttr.map((x) => x.minutes));
  const acc = r.rootCauseAccuracy.evaluated ? r.rootCauseAccuracy.correct / r.rootCauseAccuracy.evaluated : null;
  const freq = r.incidentFrequency.map((x) => ({ ...x, d: short(x.date) }));
  const times = r.mttd.map((x, i) => ({ d: short(x.date), MTTD: x.minutes, MTTR: r.mttr[i]?.minutes ?? 0 }));
  const sims = r.simulationResults.map((s) => ({ ...s, failed: s.runs - s.recovered }));
  const blockSeries = useMemo(() => r.unsafeBlocks.map((x) => ({ d: short(x.date), count: x.count })), [r]);
  const interval = Math.max(0, Math.ceil(freq.length / 8) - 1);

  if (r.incidentFrequency.length === 0) return <div className="panel"><EmptyState title="No data in this range" body="Choose a wider date range." /></div>;

  return (
    <>
      {r.provenance && r.provenance.length > 0 && (
        <div className="panel mb-5 p-4" role="note">
          <p className="font-mono text-[10.5px] uppercase tracking-label text-gold">Provenance</p>
          <ul className="mt-2 list-disc space-y-1 pl-5 text-[12.5px] leading-relaxed text-mute">{r.provenance.map((x) => <li key={x}>{x}</li>)}</ul>
        </div>
      )}
      <div className="grid grid-cols-2 gap-4 xl:grid-cols-4">
        <MetricCard index={0} label="Incidents" value={total} hint={`${r.incidentFrequency.length} days`} />
        <MetricCard index={1} label="Mean time to detect" value={mttd == null ? "—" : `${mttd.toFixed(1)}m`} />
        <MetricCard index={2} label="Mean time to recover" value={mttr == null ? "—" : `${Math.round(mttr)}m`} />
        <MetricCard index={3} label="Root cause accuracy" value={acc == null ? "—" : pct(acc)} hint={`${r.rootCauseAccuracy.correct} of ${r.rootCauseAccuracy.evaluated} evaluated`} />
      </div>

      <div className="mt-5 grid gap-5 xl:grid-cols-2">
        <Panel title="Incident frequency" subtitle="Per day">
          <div className="h-[260px]" role="img" aria-label="Bar chart of incidents per day">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={freq} margin={{ top: 8, right: 4, left: -22, bottom: 0 }}>
                <CartesianGrid {...GRID} /><XAxis dataKey="d" {...AXIS} interval={interval} /><YAxis {...AXIS} axisLine={false} allowDecimals={false} />
                <RTooltip content={<DarkTooltip />} cursor={{ fill: "#C9A96E14" }} />
                <Bar name="Incidents" dataKey="count" fill={COLORS.gold} radius={[3, 3, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </Panel>
        <Panel title="Detection and recovery time" subtitle="Minutes, daily">
          <div className="h-[260px]" role="img" aria-label="Line chart of mean time to detect and recover">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={times} margin={{ top: 8, right: 4, left: -18, bottom: 0 }}>
                <CartesianGrid {...GRID} /><XAxis dataKey="d" {...AXIS} interval={interval} /><YAxis {...AXIS} axisLine={false} />
                <RTooltip content={<DarkTooltip unit=" min" />} /><RLegend wrapperStyle={{ fontSize: 11, color: "#93979D" }} />
                <Line name="MTTD" dataKey="MTTD" stroke={COLORS.steel} strokeWidth={2} dot={false} />
                <Line name="MTTR" dataKey="MTTR" stroke={COLORS.gold} strokeWidth={2} dot={false} />
              </LineChart>
            </ResponsiveContainer>
          </div>
        </Panel>
        <Panel title="Simulation results" subtitle="Simulated runs that predicted recovery">
          <div className="h-[260px]" role="img" aria-label="Stacked bar chart of simulation outcomes by strategy type">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={sims} layout="vertical" margin={{ top: 4, right: 8, left: 24, bottom: 0 }}>
                <CartesianGrid {...GRID} horizontal={false} vertical /><XAxis type="number" {...AXIS} /><YAxis type="category" dataKey="strategy" {...AXIS} width={140} />
                <RTooltip content={<DarkTooltip />} cursor={{ fill: "#C9A96E14" }} /><RLegend wrapperStyle={{ fontSize: 11, color: "#93979D" }} />
                <Bar name="Predicted recovery" dataKey="recovered" stackId="a" fill={COLORS.success} />
                <Bar name="Did not recover" dataKey="failed" stackId="a" fill={COLORS.critical} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </Panel>
        <Panel title="Unsafe action blocks" subtitle={`${blocks} blocked by safety policy`}>
          <div className="grid gap-5 md:grid-cols-[1.2fr_1fr]">
            <div className="h-[220px]" role="img" aria-label="Bar chart of blocked unsafe actions per day">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={blockSeries} margin={{ top: 8, right: 4, left: -26, bottom: 0 }}>
                  <CartesianGrid {...GRID} /><XAxis dataKey="d" {...AXIS} interval={interval} /><YAxis {...AXIS} axisLine={false} allowDecimals={false} />
                  <RTooltip content={<DarkTooltip />} cursor={{ fill: "#C9A96E14" }} />
                  <Bar name="Blocks" dataKey="count" fill={COLORS.critical} radius={[3, 3, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
            <ul className="space-y-3 self-center text-[13px]">
              {r.unsafeBlockReasons.map((x) => <li key={x.reason} className="flex items-center justify-between gap-3 border-b border-line/60 pb-2 text-ivory"><span>{x.reason}</span><span className="font-mono text-gold">{x.count}</span></li>)}
            </ul>
          </div>
        </Panel>
        <Panel title="Tool recovery success" subtitle="Failed tool calls that succeeded on retry">
          <div className="h-[260px]" role="img" aria-label="Bar chart of tool call attempts and recoveries">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={r.toolRecovery} margin={{ top: 8, right: 4, left: -18, bottom: 0 }}>
                <CartesianGrid {...GRID} /><XAxis dataKey="tool" {...AXIS} /><YAxis {...AXIS} axisLine={false} />
                <RTooltip content={<DarkTooltip />} cursor={{ fill: "#C9A96E14" }} /><RLegend wrapperStyle={{ fontSize: 11, color: "#93979D" }} />
                <Bar name="Attempts" dataKey="attempts" fill={COLORS.steel} radius={[3, 3, 0, 0]} />
                <Bar name="Recovered" dataKey="recovered" fill={COLORS.gold} radius={[3, 3, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </Panel>
        <Panel title="Agent execution performance" bodyClassName="p-0">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[480px] text-left text-[13px]">
              <thead className="font-mono text-[10px] uppercase tracking-label text-mute"><tr className="border-b border-line"><th className="px-5 py-3 font-normal">Agent</th><th className="px-3 text-right font-normal">Runs</th><th className="px-3 text-right font-normal">Avg time</th><th className="px-5 text-right font-normal">Failures</th></tr></thead>
              <tbody>
                {r.agentPerformance.map((a) => (
                  <tr key={a.agentId} className="border-b border-line/60 last:border-0"><td className="px-5 py-2.5 text-ivory">{a.name}</td><td className="px-3 text-right font-mono">{a.runs}</td><td className="px-3 text-right font-mono">{a.avgSec}s</td><td className={`px-5 text-right font-mono ${a.failures ? "text-warning" : "text-ivory"}`}>{a.failures}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
        </Panel>
      </div>
    </>
  );
}

export function Reports() {
  const [range, setRange] = useState<DateRange>({ from: daysAgo(29), to: daysAgo(0) });
  const [preset, setPreset] = useState<number | "custom">(29);
  const q = useReport(range);
  const toast = useAppStore((s) => s.toast);
  const invalid = range.from > range.to;
  const demo = q.data?.source.kind === "demo";

  return (
    <>
      <PageHeader
        eyebrow="Reports & Analytics"
        title="Measure what matters"
        subtitle={demo ? "Demo sample series for layout and flow. These are generated, not measured, and are not compared with any external benchmark." : "Operational metrics for the selected range."}
        source={q.data?.source}
        actions={
          <DropdownMenu>
            <DropdownMenuTrigger asChild><Button variant="gold" disabled={!q.data}><Download size={14} /> Export</Button></DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onSelect={() => { exportReport(q.data!.data, "csv"); toast({ tone: "success", title: "CSV exported", description: demo ? "Contains demo sample data." : undefined }); }}>Daily series (.csv)</DropdownMenuItem>
              <DropdownMenuItem onSelect={() => { exportReport(q.data!.data, "json"); toast({ tone: "success", title: "JSON exported", description: demo ? "Contains demo sample data." : undefined }); }}>Full report (.json)</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        }
      />
      <IncidentReportPanel />
      <div className="panel mb-5 flex flex-wrap items-end gap-4 p-4">
        <div role="group" aria-label="Date range presets" className="flex gap-2">
          {PRESETS.map(([l, n]) => (
            <Button key={l} size="sm" variant={preset === n ? "outline" : "ghost"} aria-pressed={preset === n} onClick={() => { setPreset(n); setRange({ from: daysAgo(n), to: daysAgo(0) }); }}>Last {l}</Button>
          ))}
        </div>
        <label className="text-[11px] uppercase tracking-label text-mute">From<Input type="date" value={range.from} max={range.to} onChange={(e) => { setPreset("custom"); setRange({ ...range, from: e.target.value }); }} className="mt-1.5 w-[160px]" /></label>
        <label className="text-[11px] uppercase tracking-label text-mute">To<Input type="date" value={range.to} min={range.from} max={daysAgo(0)} onChange={(e) => { setPreset("custom"); setRange({ ...range, to: e.target.value }); }} className="mt-1.5 w-[160px]" /></label>
        {invalid && <p role="alert" className="text-[12.5px] text-critical">The start date must be before the end date.</p>}
      </div>
      {invalid ? null : (
        <QueryBoundary query={q} skeleton={<div className="space-y-5"><Skeleton className="h-28" /><Skeleton className="h-72" /><Skeleton className="h-72" /></div>}>{(r) => <Body r={r} />}</QueryBoundary>
      )}
    </>
  );
}
