import { Expand, Pause, Play, RotateCcw } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { CascadeList } from "../components/app/CascadeList";
import { IncidentSwitcherBar } from "../components/app/IncidentSwitcher";
import { EmptyState, Fade, KV, PageHeader, Panel, QueryBoundary, StateBadge } from "../components/app/common";
import { ServiceInspector } from "../components/app/ServiceInspector";
import { Badge } from "../components/ui/badge";
import { FlowGraph, type Highlights } from "../components/graph/FlowGraph";
import { Button } from "../components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../components/ui/select";
import { Skeleton } from "../components/ui/skeleton";
import { Switch } from "../components/ui/switch";
import { useActiveIncidentId, useDependencies } from "../hooks/queries";
import { STATE_META } from "../lib/status";
import { cn } from "../lib/utils";
import type { DependencyGraph, NodeState, ServiceId } from "../types";

const ALL: ServiceId[] = ["inventory-sync", "database-pool", "inventory-api", "order-service", "payment-gateway", "checkout"];

/** Fold propagation frames into the cumulative state at frame `i`. */
function stateAtFrame(graph: DependencyGraph, i: number) {
  const out = Object.fromEntries(ALL.map((s) => [s, "healthy"])) as Record<ServiceId, NodeState>;
  for (let k = 0; k <= i; k++) Object.assign(out, graph.frames[k]?.states ?? {});
  return out;
}

function Toggle({ id, label, checked, onChange }: { id: string; label: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label htmlFor={id} className="flex cursor-pointer items-center gap-3 text-[12.5px] text-ivory">
      <Switch id={id} checked={checked} onCheckedChange={onChange} />
      {label}
    </label>
  );
}

function AnalysisPanel({ a, names }: { a: NonNullable<DependencyGraph["analysis"]>; names: Record<string, string> }) {
  const n = (id: string) => names[id] ?? id;
  const list = (xs: string[]) => (xs.length ? xs.map(n).join(", ") : "none");
  return (
    <Panel className="mt-5" title="Graph analysis" subtitle="Computed by the backend dependency graph (NetworkX) from the observed state">
      <dl className="grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
        <KV label="Blast radius">{a.blastPct}% of the estate</KV>
        <KV label="Business impact"><span className="capitalize">{a.businessImpact.level}</span> <span className="text-mute">({a.businessImpact.score})</span></KV>
        <KV label="Direct dependencies"><span className="text-[13px]">{list(a.directDependencies)}</span></KV>
        <KV label="Direct dependents"><span className="text-[13px]">{list(a.directDependents)}</span></KV>
      </dl>
      <p className="mt-4 text-[13px] text-mute">Business-critical services affected: <span className="text-ivory">{list(a.businessImpact.businessCriticalAffected)}</span>{a.unknown.length > 0 && <> · telemetry unknown for <span className="text-warning">{list(a.unknown)}</span> (treated as unknown, not healthy)</>}</p>
      {a.criticalPaths.length > 0 && (
        <>
          <h3 className="app-section mt-5">Critical paths</h3>
          <ul className="mt-2 space-y-2">
            {a.criticalPaths.map((c) => (
              <li key={c.path.join(">")} className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-line px-3 py-2 text-[12.5px] text-ivory">
                <span>{c.path.map(n).join(" → ")}</span>
                <span className="app-num text-[11px] text-mute">{c.hops} hops · transmission {c.transmission}</span>
              </li>
            ))}
          </ul>
        </>
      )}
    </Panel>
  );
}

/** One-glance answer to: what failed first, how far has it spread, how bad is it. Derived from the graph payload only. */
function CascadeSummary({ graph, states }: { graph: DependencyGraph; states?: Partial<Record<ServiceId, NodeState>> }) {
  const root = graph.services.find((x) => x.id === graph.rootCauseId);
  const total = graph.services.length;
  const bad = graph.services.filter((x) => (states?.[x.id] ?? x.state) !== "healthy").length;
  const affected = graph.affectedIds.length;
  const pct = graph.analysis?.blastPct ?? (total ? Math.round((affected / total) * 100) : 0);
  if (!graph.incidentId) return null;
  return (
    <dl className="grid gap-px overflow-hidden rounded-lg border border-line bg-line sm:grid-cols-2 lg:grid-cols-4">
      {[
        ["Root cause", root ? <span className="flex items-center gap-2"><span className="rounded bg-gold px-1.5 py-0.5 text-[10px] font-semibold text-obsidian">Root</span>{root.name}</span> : <span className="text-mute">Not determined</span>],
        ["Services affected", <span key="a"><span className="app-num text-[18px] font-semibold">{affected}</span><span className="text-mute"> of {total}</span></span>],
        ["Blast radius", <span key="b" className="app-num text-[18px] font-semibold">{pct}%</span>],
        ["Not healthy right now", <span key="c"><span className="app-num text-[18px] font-semibold">{bad}</span><span className="text-mute"> of {total}{states ? " (replay frame)" : ""}</span></span>],
      ].map(([label, value]) => (
        <div key={label as string} className="bg-charcoal px-5 py-3.5">
          <dt className="app-label">{label}</dt>
          <dd className="mt-1 text-[14px] text-ivory">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function Body({ graph, scope }: { graph: DependencyGraph; scope: "incident" | "estate" }) {
  const [params, setParams] = useSearchParams();
  const selected = (params.get("service") as ServiceId | null) ?? null;
  const setSelected = (id: ServiceId | null) => {
    const p = new URLSearchParams(params);
    if (id) p.set("service", id);
    else p.delete("service");
    setParams(p, { replace: true });
  };
  const [hl, setHl] = useState<Highlights>({ dependencies: true, rootCause: true, affected: false });
  const [fit, setFit] = useState(0);
  const [frame, setFrame] = useState<number | null>(null);
  const [playing, setPlaying] = useState(false);
  const frames = graph.frames;

  useEffect(() => {
    if (!playing) return;
    const t = setInterval(() => {
      setFrame((f) => {
        const next = (f ?? -1) + 1;
        if (next >= frames.length) {
          setPlaying(false);
          return frames.length - 1;
        }
        return next;
      });
    }, 1300);
    return () => clearInterval(t);
  }, [playing, frames.length]);

  const override = useMemo(() => (frame == null ? undefined : stateAtFrame(graph, frame)), [frame, graph]);
  const replaying = frame != null;
  const rec = graph.recovery;
  const recElapsed = rec ? (Date.now() - rec.startedAt) / 1000 : 0;

  return (
    <>
      <CascadeSummary graph={graph} states={override} />
      <Panel
        className="mt-5"
        bodyClassName="p-0"
        title="Dependency graph"
        subtitle={graph.incidentId ? (scope === "incident" ? `Incident ${graph.incidentId}` : `Estate view · focus ${graph.incidentId}`) : "No open incidents"}
        actions={
          <>
            <Button size="sm" variant="outline" onClick={() => setFit((n) => n + 1)}><Expand size={12} /> Fit to view</Button>
          </>
        }
      >
        <div className="flex flex-wrap items-center gap-x-7 gap-y-3 border-b border-line/80 px-5 py-3.5">
          <Toggle id="hl-dep" label="Highlight dependencies" checked={hl.dependencies} onChange={(v) => setHl({ ...hl, dependencies: v })} />
          <Toggle id="hl-root" label="Highlight root cause" checked={hl.rootCause} onChange={(v) => setHl({ ...hl, rootCause: v })} />
          <Toggle id="hl-aff" label="Highlight affected services" checked={hl.affected} onChange={(v) => setHl({ ...hl, affected: v })} />
          <div className="ml-auto flex flex-wrap items-center gap-2">
            <Button size="sm" variant="gold" disabled={frames.length < 2} onClick={() => { if (playing) { setPlaying(false); } else { if (frame == null || frame >= frames.length - 1) setFrame(0); setPlaying(true); } }}>
              {playing ? <Pause size={12} /> : <Play size={12} />} {playing ? "Pause" : "Replay propagation"}
            </Button>
            {replaying && <Button size="sm" variant="outline" onClick={() => { setPlaying(false); setFrame(null); }}><RotateCcw size={12} /> Return to current</Button>}
          </div>
        </div>
        {replaying && (
          <div className="border-b border-gold/20 bg-gold/[0.06] px-5 py-3" aria-live="polite">
            <p className="text-[12px] font-medium text-gold-pale">Replay · step {frame! + 1} of {frames.length}</p>
            <Fade k={String(frame)}><p className="mt-1 text-[14px] text-ivory">{frames[frame!]?.label}</p></Fade>
            <input type="range" min={0} max={frames.length - 1} value={frame!} onChange={(e) => { setPlaying(false); setFrame(Number(e.target.value)); }} aria-label="Replay position" className="mt-3 w-full accent-[#C9A96E]" />
          </div>
        )}
        {rec && !replaying && (
          <div className="border-b border-success/20 bg-success/[0.05] px-5 py-3 text-[12.5px] text-success" aria-live="polite">
            Recovery {recElapsed < rec.compressedSec ? "in progress" : "complete"} · states transition upstream to downstream (timeline is compressed; simulated environment)
          </div>
        )}
        <div className="h-[min(66vh,640px)] min-h-[440px]">
          <FlowGraph graph={graph} states={override} selectedId={selected} onSelect={setSelected} highlights={hl} showMiniMap fitSignal={fit} />
        </div>
        <ul className="flex flex-wrap items-center gap-x-6 gap-y-2 border-t border-line/80 px-5 py-3 text-[12px] text-mute">
          {(Object.keys(STATE_META) as NodeState[]).map((s) => (
            <li key={s} className="flex items-center gap-2"><span className="h-2 w-2 rounded-full" style={{ background: STATE_META[s].hex }} />{STATE_META[s].label}</li>
          ))}
          <li className="flex items-center gap-2"><span className="rounded bg-gold px-1.5 py-px text-[10px] font-semibold text-obsidian">Root cause</span></li>
          <li className="flex items-center gap-2"><span className="h-0.5 w-5 rounded bg-critical" aria-hidden="true" />Failure path</li>
          <li className="flex items-center gap-2"><span className="grid h-4 w-4 place-items-center rounded-full border border-warning/60 font-mono text-[9px] text-warning" aria-hidden="true">1</span>Hops from root cause</li>
          <li className="ml-auto hidden lg:block">Click a node to inspect · scroll to zoom · drag to pan</li>
        </ul>
      </Panel>

      {graph.analysis && <AnalysisPanel a={graph.analysis} names={Object.fromEntries(graph.services.map((x) => [x.id, x.name]))} />}

      <div className="mt-5 grid gap-5 lg:grid-cols-2">
        <Panel title="Cascade order" subtitle="Services on the failure path, nearest the root cause first" bodyClassName="p-0">
          {graph.rootCauseId ? <CascadeList graph={graph} states={override} selectedId={selected} onSelect={setSelected} /> : <EmptyState title="No cascade" body="No root cause is identified, so there is no failure path to order." className="py-10" />}
        </Panel>
        <Panel title="Failure propagation" subtitle="Order in which services degraded. Select a step to replay it.">
          {frames.length === 0 ? <p className="text-[13px] text-mute">No propagation recorded. All services are nominal.</p> : (
            <ol className="space-y-2">
              {frames.map((f, i) => (
                <li key={i}>
                  <button onClick={() => { setPlaying(false); setFrame(i); }} className={cn("flex w-full items-start gap-3 rounded-md border px-3 py-2.5 text-left text-[13px] transition-colors", frame === i ? "border-gold bg-gold/10" : "border-line hover:border-gold/40")}>
                    <span className="app-num mt-px text-[11px] text-gold-pale">{String(i + 1).padStart(2, "0")}</span>
                    <span className="text-ivory">{f.label}</span>
                  </button>
                </li>
              ))}
            </ol>
          )}
        </Panel>
      </div>

      <Panel className="mt-5" title="All services" subtitle="Select to inspect" bodyClassName="p-0">
        <ul className="grid divide-y divide-line/70 md:grid-cols-2 md:divide-y-0">
          {graph.services.map((s) => (
            <li key={s.id} className="md:border-b md:border-line/70">
              <button onClick={() => setSelected(s.id)} className="flex w-full items-center justify-between gap-3 px-5 py-3 text-left hover:bg-ivory/[0.03]">
                <span className="flex items-center gap-2 text-[13.5px] text-ivory">{s.name}{graph.rootCauseId === s.id && <Badge tone="gold">Root cause</Badge>}</span>
                <StateBadge state={override?.[s.id] ?? s.state} />
              </button>
            </li>
          ))}
        </ul>
      </Panel>
      <ServiceInspector graph={graph} serviceId={selected} states={override} onClose={() => setSelected(null)} onSelect={setSelected} hideOpenLink />
    </>
  );
}

export function Dependencies() {
  const { id, incidents } = useActiveIncidentId();
  const [scope, setScope] = useState<"incident" | "estate">("estate");
  const q = useDependencies(scope === "incident" ? id : null);
  return (
    <>
      <PageHeader
        eyebrow="Dependency Intelligence"
        title="Map the blast radius"
        subtitle="See how a failure travels through the estate, which service started it and which services it reaches."
        source={q.data?.source}
        actions={
          <>
            <Select value={scope} onValueChange={(v) => setScope(v as "incident" | "estate")}>
              <SelectTrigger aria-label="Graph scope" className="w-[190px]"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="estate">Estate (all open)</SelectItem>
                <SelectItem value="incident" disabled={incidents.length === 0}>Single incident</SelectItem>
              </SelectContent>
            </Select>
            {scope === "incident" && <IncidentSwitcherBar />}
          </>
        }
      />
      <QueryBoundary query={q} skeleton={<Skeleton className="h-[640px]" />}>{(g) => <Body graph={g} scope={scope} />}</QueryBoundary>
    </>
  );
}
