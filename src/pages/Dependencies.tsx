import { Expand, Pause, Play, RotateCcw } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { IncidentSwitcherBar } from "../components/app/IncidentSwitcher";
import { Fade, PageHeader, Panel, QueryBoundary, StateBadge } from "../components/app/common";
import { ServiceInspector } from "../components/app/ServiceInspector";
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
        <div><dt className="font-mono text-[10px] uppercase tracking-label text-mute">Blast radius</dt><dd className="mt-1 text-[14px] text-ivory">{a.blastPct}% of the estate</dd></div>
        <div><dt className="font-mono text-[10px] uppercase tracking-label text-mute">Business impact</dt><dd className="mt-1 text-[14px] capitalize text-ivory">{a.businessImpact.level} <span className="text-mute">({a.businessImpact.score})</span></dd></div>
        <div><dt className="font-mono text-[10px] uppercase tracking-label text-mute">Direct dependencies</dt><dd className="mt-1 text-[13px] text-ivory">{list(a.directDependencies)}</dd></div>
        <div><dt className="font-mono text-[10px] uppercase tracking-label text-mute">Direct dependents</dt><dd className="mt-1 text-[13px] text-ivory">{list(a.directDependents)}</dd></div>
      </dl>
      <p className="mt-4 text-[13px] text-mute">Business-critical services affected: <span className="text-ivory">{list(a.businessImpact.businessCriticalAffected)}</span>{a.unknown.length > 0 && <> · telemetry unknown for <span className="text-warning">{list(a.unknown)}</span> (treated as unknown, not healthy)</>}</p>
      {a.criticalPaths.length > 0 && (
        <>
          <h3 className="mt-5 font-mono text-[10.5px] uppercase tracking-label text-gold">Critical paths</h3>
          <ul className="mt-2 space-y-2">
            {a.criticalPaths.map((c) => (
              <li key={c.path.join(">")} className="rounded-md border border-line px-3 py-2 text-[12.5px] text-ivory">
                {c.path.map(n).join(" → ")} <span className="ml-2 font-mono text-[11px] text-mute">{c.hops} hops · transmission {c.transmission}</span>
              </li>
            ))}
          </ul>
        </>
      )}
    </Panel>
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
      <Panel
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
            <p className="font-mono text-[10.5px] uppercase tracking-label text-gold">Replay · step {frame! + 1} of {frames.length}</p>
            <Fade k={String(frame)}><p className="mt-1 text-[14px] text-ivory">{frames[frame!]?.label}</p></Fade>
            <input type="range" min={0} max={frames.length - 1} value={frame!} onChange={(e) => { setPlaying(false); setFrame(Number(e.target.value)); }} aria-label="Replay position" className="mt-3 w-full accent-[#C9A96E]" />
          </div>
        )}
        {rec && !replaying && (
          <div className="border-b border-success/20 bg-success/[0.05] px-5 py-3 font-mono text-[10.5px] uppercase tracking-label text-success" aria-live="polite">
            Recovery {recElapsed < rec.compressedSec ? "in progress" : "complete"} · states transition upstream to downstream (timeline is compressed; simulated environment)
          </div>
        )}
        <div className="h-[min(66vh,640px)] min-h-[440px]">
          <FlowGraph graph={graph} states={override} selectedId={selected} onSelect={setSelected} highlights={hl} showMiniMap fitSignal={fit} />
        </div>
        <ul className="flex flex-wrap gap-x-6 gap-y-2 border-t border-line/80 px-5 py-3 font-mono text-[10.5px] uppercase tracking-label text-mute">
          {(Object.keys(STATE_META) as NodeState[]).map((s) => (
            <li key={s} className="flex items-center gap-2"><span className="h-2 w-2 rounded-full" style={{ background: STATE_META[s].hex }} />{STATE_META[s].label}</li>
          ))}
          <li className="ml-auto normal-case tracking-normal">Click a node to inspect · scroll to zoom · drag to pan</li>
        </ul>
      </Panel>

      {graph.analysis && <AnalysisPanel a={graph.analysis} names={Object.fromEntries(graph.services.map((x) => [x.id, x.name]))} />}

      <div className="mt-5 grid gap-5 lg:grid-cols-2">
        <Panel title="Failure propagation" subtitle="Order in which services degraded">
          {frames.length === 0 ? <p className="text-[13px] text-mute">No propagation recorded. All services are nominal.</p> : (
            <ol className="space-y-2">
              {frames.map((f, i) => (
                <li key={i}>
                  <button onClick={() => { setPlaying(false); setFrame(i); }} className={cn("flex w-full items-start gap-3 rounded-md border px-3 py-2.5 text-left text-[13px] transition-colors", frame === i ? "border-gold bg-gold/10" : "border-line hover:border-gold/40")}>
                    <span className="font-mono text-[11px] text-gold">{String(i + 1).padStart(2, "0")}</span>
                    <span className="text-ivory">{f.label}</span>
                  </button>
                </li>
              ))}
            </ol>
          )}
        </Panel>
        <Panel title="Services" subtitle="Select to inspect" bodyClassName="p-0">
          <ul className="divide-y divide-line/70">
            {graph.services.map((s) => (
              <li key={s.id}>
                <button onClick={() => setSelected(s.id)} className="flex w-full items-center justify-between gap-3 px-5 py-3 text-left hover:bg-ivory/[0.03]">
                  <span className="text-[13.5px] text-ivory">{s.name}</span>
                  <StateBadge state={override?.[s.id] ?? s.state} />
                </button>
              </li>
            ))}
          </ul>
        </Panel>
      </div>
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
