import { AlertTriangle, ArrowRight, CheckCircle2, CircleHelp, XCircle } from "lucide-react";
import { useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { CartesianGrid, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip as RTooltip, XAxis, YAxis } from "recharts";
import {
  ConfidenceBar, EmptyState, IncidentStatusBadge, KV, PageHeader, Panel, QueryBoundary, SeverityBadge,
} from "../components/app/common";
import { IncidentSwitcherBar } from "../components/app/IncidentSwitcher";
import { SimulateIncidentButton } from "../components/app/SimulateIncident";
import { AXIS, COLORS, DarkTooltip, GRID } from "../components/charts/theme";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Skeleton } from "../components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "../components/ui/tabs";
import { useActiveIncidentId, useEvidence, useIncident } from "../hooks/queries";
import { useIncidentStream } from "../hooks/useIncidentStream";
import { useNow } from "../hooks/useNow";
import { AGENT_NAMES } from "../lib/agents";
import { cn, fmtDuration, fmtTime, pct } from "../lib/utils";
import { useAppStore } from "../stores/appStore";
import type { EvidenceBundle, EvidenceItem, EvidenceStance, Incident } from "../types";

const STANCE = {
  supporting: { label: "Supporting", icon: CheckCircle2, color: "text-success", border: "border-success/30" },
  contradicting: { label: "Contradicting", icon: XCircle, color: "text-critical", border: "border-critical/30" },
  missing: { label: "Missing", icon: CircleHelp, color: "text-warning", border: "border-warning/30" },
} as const;

function EvidenceList({ items, stance }: { items: EvidenceItem[]; stance: EvidenceStance }) {
  const s = STANCE[stance];
  if (items.length === 0) return <EmptyState title={`No ${s.label.toLowerCase()} evidence`} body="Nothing has been recorded in this category." className="py-8" />;
  return (
    <ul className="space-y-3">
      {items.map((e) => (
        <li key={e.id} className={cn("rounded-lg border bg-deep p-4", s.border)}>
          <div className="flex items-start gap-3">
            <s.icon size={16} className={cn("mt-0.5 shrink-0", s.color)} />
            <div className="min-w-0 flex-1">
              <p className="text-[14px] font-medium leading-snug text-ivory">{e.title}</p>
              <p className="mt-1.5 text-[13px] leading-relaxed text-mute">{e.detail}</p>
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <Badge>{e.kind}</Badge>
                {e.service && <Badge tone="neutral">{e.service}</Badge>}
                <span className="font-mono text-[10px] uppercase tracking-label text-mute">weight {Math.round(e.weight * 100)}%</span>
                {e.hypothesisIds.map((h) => <Badge key={h} tone="gold">{h.toUpperCase()}</Badge>)}
              </div>
            </div>
          </div>
        </li>
      ))}
    </ul>
  );
}

function Logs({ b }: { b: EvidenceBundle }) {
  const [level, setLevel] = useState<"ALL" | "WARN" | "ERROR">("ALL");
  const rows = b.logs.filter((l) => level === "ALL" || (level === "WARN" ? l.level !== "INFO" : l.level === "ERROR"));
  return (
    <Panel
      title="Log evidence"
      subtitle="Representative lines from the evidence window"
      actions={
        <div className="flex gap-1" role="group" aria-label="Log level filter">
          {(["ALL", "WARN", "ERROR"] as const).map((l) => (
            <Button key={l} size="sm" variant={level === l ? "outline" : "ghost"} aria-pressed={level === l} onClick={() => setLevel(l)}>{l === "WARN" ? "WARN+" : l}</Button>
          ))}
        </div>
      }
      bodyClassName="p-0"
    >
      {rows.length === 0 ? <EmptyState title="No log lines match" className="py-8" /> : (
        <div className="max-h-[340px] overflow-auto bg-deep font-mono text-[11.5px]">
          {rows.map((l) => (
            <div key={l.id} className="flex gap-3 whitespace-nowrap border-b border-line/50 px-5 py-2 last:border-0 md:whitespace-normal">
              <span className="shrink-0 text-mute">{fmtTime(l.ts)}</span>
              <span className={cn("w-12 shrink-0", l.level === "ERROR" ? "text-critical" : l.level === "WARN" ? "text-warning" : "text-mute")}>{l.level}</span>
              <span className="w-32 shrink-0 text-gold">{l.service}</span>
              <span className="text-ivory">{l.message}</span>
            </div>
          ))}
        </div>
      )}
    </Panel>
  );
}

function Metrics({ b }: { b: EvidenceBundle }) {
  return (
    <Panel title="Metric evidence" subtitle="30 minutes before detection">
      <div className="grid gap-5 md:grid-cols-2">
        {b.metrics.map((s) => {
          const color = s.stance === "contradicting" ? COLORS.steel : s.stance === "supporting" ? COLORS.gold : COLORS.mute;
          const data = s.points.map((p, i) => ({ m: `-${30 - i}m`, v: p.v }));
          return (
            <figure key={s.id} className="rounded-lg border border-line bg-deep p-4">
              <figcaption className="flex items-start justify-between gap-2">
                <span className="text-[13px] text-ivory">{s.label}</span>
                <Badge tone={s.stance === "contradicting" ? "info" : s.stance === "supporting" ? "gold" : "neutral"}>{s.stance}</Badge>
              </figcaption>
              <div className="mt-3 h-[120px]" role="img" aria-label={`${s.label} over the last 30 minutes`}>
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart data={data} margin={{ top: 4, right: 4, left: -22, bottom: 0 }}>
                    <CartesianGrid {...GRID} />
                    <XAxis dataKey="m" {...AXIS} interval={9} />
                    <YAxis {...AXIS} axisLine={false} />
                    <RTooltip content={<DarkTooltip unit={s.unit} />} />
                    {s.threshold != null && <ReferenceLine y={s.threshold} stroke={COLORS.critical} strokeDasharray="4 4" />}
                    <Line name={s.label} dataKey="v" stroke={color} strokeWidth={2} dot={false} />
                  </LineChart>
                </ResponsiveContainer>
              </div>
            </figure>
          );
        })}
      </div>
    </Panel>
  );
}

function Body({ incident, bundle }: { incident: Incident; bundle: EvidenceBundle }) {
  const now = useNow(1000);
  const c = bundle.confidence;
  const scored = bundle.hypotheses.length > 0;
  const dur = (incident.resolvedAt ?? now) - incident.detectedAt;
  const by = (s: EvidenceStance) => bundle.evidence.filter((e) => e.stance === s);
  const nav = useNavigate();

  return (
    <>
      <div className="panel mb-5 grid grid-cols-2 gap-5 p-5 md:grid-cols-3 xl:grid-cols-[repeat(5,auto)_1fr]">
        <KV label="Incident"><span className="font-mono text-gold">{incident.id}</span></KV>
        <KV label="Severity"><SeverityBadge severity={incident.severity} /></KV>
        <KV label="Status"><IncidentStatusBadge status={incident.status} /></KV>
        <KV label="Detected">{fmtTime(incident.detectedAt)}</KV>
        <KV label={incident.resolvedAt ? "Time to resolve" : "Investigating for"}><span className="font-mono">{fmtDuration(dur)}</span></KV>
        <KV label="Affected services">
          <span className="flex flex-wrap gap-1.5">{incident.affectedServices.map((s) => <Badge key={s}>{s}</Badge>)}</span>
        </KV>
      </div>

      {scored && c.decision === "abstain" && (
        <div role="alert" className="mb-5 flex gap-4 rounded-lg border border-warning/40 bg-warning/[0.07] p-5">
          <AlertTriangle className="mt-0.5 shrink-0 text-warning" size={20} />
          <div>
            <p className="font-display text-[22px] font-semibold uppercase tracking-[0.04em] text-warning">AI abstains</p>
            <p className="mt-1 text-[14px] leading-relaxed text-ivory">{c.abstainReason}</p>
            <p className="mt-2 text-[13px] text-mute">No recovery is recommended. A human responder should obtain the evidence listed under Confidence analysis.</p>
          </div>
        </div>
      )}

      <div className="grid gap-5 xl:grid-cols-[1.1fr_1fr]">
        <Panel title="Incident overview">
          <p className="text-[15px] leading-relaxed text-ivory">{incident.summary}</p>
          <dl className="mt-5 grid gap-4 sm:grid-cols-2">
            <KV label="Leading hypothesis">{scored ? bundle.hypotheses[0]?.title : "Not scored yet"}</KV>
            <KV label="Suspected root cause service">{incident.rootCauseId ?? "Undetermined"}</KV>
          </dl>
          <div className="mt-6 flex flex-wrap gap-3">
            <Button variant="gold" onClick={() => nav("/recovery")}>Recovery options <ArrowRight size={13} /></Button>
            <Button variant="outline" asChild><Link to="/dependencies">View dependency graph</Link></Button>
            <Button variant="outline" asChild><Link to="/agents">Agent workflow</Link></Button>
          </div>
        </Panel>

        <Panel title="Confidence analysis" subtitle={scored ? undefined : "Waiting for the Confidence Engine"}>
          {!scored ? <Skeleton className="h-40" /> : (
            <>
              <div className="flex items-end justify-between">
                <p className={cn("font-display text-[52px] font-semibold leading-none tabular-nums", c.decision === "proceed" ? "text-gold-pale" : "text-warning")}>{pct(c.overall)}</p>
                <Badge tone={c.decision === "proceed" ? "success" : "warning"}>{c.decision === "proceed" ? "Proceed" : "Abstain"} · threshold {pct(c.threshold)}</Badge>
              </div>
              <ConfidenceBar value={c.overall} threshold={c.threshold} className="mt-4" />
              <p className="mt-4 text-[13.5px] leading-relaxed text-mute">{c.explanation}</p>
              <table className="mt-5 w-full text-[12.5px]">
                <caption className="sr-only">Confidence factors</caption>
                <tbody>
                  {c.factors.map((f) => (
                    <tr key={f.label} className="border-t border-line/70">
                      <td className="py-2 pr-3 text-ivory">{f.label}<span className="block text-[11.5px] text-mute">{f.note}</span></td>
                      <td className={cn("py-2 text-right font-mono", f.delta >= 0 ? "text-success" : "text-critical")}>{f.delta >= 0 ? "+" : "−"}{Math.abs(f.delta).toFixed(2)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {c.requiredEvidence && (
                <div className="mt-5 rounded-lg border border-warning/30 bg-warning/5 p-4">
                  <p className="font-mono text-[10.5px] uppercase tracking-label text-warning">Evidence needed to proceed</p>
                  <ul className="mt-2 list-disc space-y-1.5 pl-5 text-[13px] text-ivory">{c.requiredEvidence.map((r) => <li key={r}>{r}</li>)}</ul>
                </div>
              )}
            </>
          )}
        </Panel>
      </div>

      <div className="mt-5 grid gap-5 xl:grid-cols-[1fr_1.1fr]">
        <Panel title="Root cause hypotheses">
          {!scored ? <EmptyState title="No hypotheses yet" body="The Root Cause Investigator is still gathering evidence." className="py-8" /> : (
            <ol className="space-y-4">
              {bundle.hypotheses.map((h, i) => (
                <li key={h.id} className={cn("rounded-lg border p-4", h.status === "leading" ? "border-gold/50 bg-gold/[0.06]" : "border-line bg-deep", h.status === "ruled_out" && "opacity-70")}>
                  <div className="flex items-start justify-between gap-3">
                    <p className="text-[14px] font-medium text-ivory"><span className="mr-2 font-mono text-[11px] text-gold">{h.id.toUpperCase()}</span>{h.title}</p>
                    <Badge tone={h.status === "leading" ? "gold" : h.status === "ruled_out" ? "neutral" : "info"}>{h.status.replace("_", " ")}</Badge>
                  </div>
                  <p className="mt-1.5 text-[13px] text-mute">{h.description}</p>
                  <div className="mt-3 flex items-center gap-3"><ConfidenceBar value={h.confidence} /><span className="w-10 text-right font-mono text-[12px] text-ivory">{pct(h.confidence)}</span></div>
                  {i < 2 && <ul className="mt-3 list-disc space-y-1 pl-5 text-[12.5px] text-mute">{h.explanation.map((x) => <li key={x}>{x}</li>)}</ul>}
                </li>
              ))}
            </ol>
          )}
        </Panel>

        <Panel title="Evidence" subtitle="Divided by how it bears on the leading hypothesis">
          <Tabs defaultValue="supporting">
            <TabsList>
              {(["supporting", "contradicting", "missing"] as const).map((s) => (
                <TabsTrigger key={s} value={s}>{STANCE[s].label} ({by(s).length})</TabsTrigger>
              ))}
            </TabsList>
            {(["supporting", "contradicting", "missing"] as const).map((s) => (
              <TabsContent key={s} value={s}><EvidenceList items={by(s)} stance={s} /></TabsContent>
            ))}
          </Tabs>
        </Panel>
      </div>

      <div className="mt-5 grid gap-5 xl:grid-cols-2">
        <Logs b={bundle} />
        <Panel title="Agent investigation timeline" subtitle="Derived from the agent workflow" bodyClassName="p-0">
          {bundle.timeline.length === 0 ? <EmptyState title="No events yet" className="py-8" /> : (
            <ol className="max-h-[400px] overflow-y-auto px-5 py-4">
              {bundle.timeline.map((e) => (
                <li key={e.id} className="flex gap-3 border-b border-line/50 py-2.5 last:border-0">
                  <span className="w-[64px] shrink-0 font-mono text-[10.5px] text-mute">{fmtTime(e.ts)}</span>
                  <div className="min-w-0">
                    <p className="font-mono text-[10px] uppercase tracking-label text-gold">{AGENT_NAMES[e.agentId]}</p>
                    <p className={cn("break-words text-[12.5px] leading-snug", e.kind === "warning" ? "text-warning" : e.kind === "decision" ? "text-gold-pale" : "text-ivory")}>{e.message}</p>
                  </div>
                </li>
              ))}
            </ol>
          )}
        </Panel>
      </div>

      <div className="mt-5"><Metrics b={bundle} /></div>
    </>
  );
}

export function Investigation() {
  const { id: param } = useParams();
  const nav = useNavigate();
  const { id, incidents, ready } = useActiveIncidentId(param);
  const setActive = useAppStore((s) => s.setActiveIncident);
  const inc = useIncident(id);
  const ev = useEvidence(id);
  const stream = useIncidentStream(id);

  useEffect(() => {
    if (param && id && id !== param) nav(`/incidents/${id}`, { replace: true });
  }, [param, id, nav]);
  useEffect(() => {
    if (id) setActive(id);
  }, [id, setActive]);

  return (
    <>
      <PageHeader
        eyebrow="Incident Investigation"
        title="Evidence, not guesses"
        subtitle="Every hypothesis is scored against supporting, contradicting and missing evidence. When the evidence is not enough, the agents abstain."
        source={inc.data?.source}
        actions={<><IncidentSwitcherBar onChange={(v) => nav(`/incidents/${v}`)} /><SimulateIncidentButton size="md" /></>}
      />
      {ready && incidents.length === 0 ? (
        <div className="panel"><EmptyState title="No incidents" body="Simulate an incident to see the agents investigate it." action={<SimulateIncidentButton />} /></div>
      ) : (
        <QueryBoundary query={inc} skeleton={<Skeleton className="h-[600px]" />}>
          {(d) => (
            <QueryBoundary query={ev} skeleton={<Skeleton className="h-[500px]" />}>
              {(b) => (
                <>
                  <p className="mb-4 font-mono text-[10px] uppercase tracking-label text-mute">
                    Updates: {stream === "demo" ? "polling the demo provider" : stream === "open" ? "WebSocket connected" : stream === "connecting" ? "connecting WebSocket" : stream === "closed" ? "WebSocket closed, polling" : "—"}
                  </p>
                  <Body incident={d.incident} bundle={b} />
                </>
              )}
            </QueryBoundary>
          )}
        </QueryBoundary>
      )}
    </>
  );
}
