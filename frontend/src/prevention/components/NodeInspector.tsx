import type { InfrastructureGraph, NodeSimState, Weakness } from "../types";
import { nameOf } from "../utils/graph";
import { pct } from "../utils/format";
import { Btn, SeverityBadge, StateBadge, Tag } from "./ui";

const Yes = () => <span className="text-success">Yes</span>;
const No = () => <span className="text-mute">No</span>;

export function NodeInspector({ graph, nodeId, sim, weaknesses, onClose }: {
  graph: InfrastructureGraph; nodeId: string; sim?: NodeSimState; weaknesses: Weakness[]; onClose: () => void;
}) {
  const n = graph.nodes.find((x) => x.id === nodeId);
  if (!n) return null;
  const r = n.resilience;
  const deps = graph.edges.filter((e) => e.source === n.id);
  const callers = graph.edges.filter((e) => e.target === n.id);
  const mine = weaknesses.filter((w) => w.componentId === n.id);
  const row = (k: string, v: React.ReactNode) => (
    <div className="flex items-center justify-between border-b border-line/60 py-1.5 text-[13px] last:border-0"><dt className="text-mute">{k}</dt><dd className="text-ivory">{v}</dd></div>
  );
  return (
    <aside className="panel p-5" aria-label={`${n.label} details`}>
      <div className="flex items-start justify-between gap-3">
        <div>
          <h3 className="font-display text-[24px] font-semibold text-ivory">{n.label}</h3>
          <div className="mt-1.5 flex flex-wrap gap-1.5"><Tag>{n.kind}</Tag>{n.external && <Tag>third party</Tag>}{n.entryPoint && <Tag>entry point</Tag>}</div>
        </div>
        <Btn size="sm" variant="quiet" onClick={onClose}>Close</Btn>
      </div>
      <p className="mt-3 text-[13px] leading-relaxed text-mute">{n.description}</p>

      {sim && (
        <div className="mt-4 rounded-md border border-line bg-deep/70 p-3">
          <div className="flex items-center justify-between"><span className="text-[12px] text-mute">Simulated state</span><StateBadge state={sim.state} /></div>
          {sim.reason && <p className="mt-2 text-[12.5px] leading-relaxed text-ivory/85">{sim.reason}</p>}
          {sim.hop !== null && <p className="mt-1 text-[11px] text-mute">{sim.hop === 0 ? "Origin of impact" : `Reached ${sim.hop} hop${sim.hop > 1 ? "s" : ""} from the fault`}</p>}
        </div>
      )}

      <h4 className="mt-5 text-[12px] font-medium text-gold">Resilience configuration</h4>
      <dl className="mt-1">
        {row("Replicas", r.replicas)}{row("Automatic failover", r.failover ? <Yes /> : <No />)}
        {row("Fallback provider", r.fallbackProvider ? <Yes /> : <No />)}{row("Rate limiting", r.rateLimit ? <Yes /> : <No />)}
        {row("Connection pooling", r.connectionPool ? <Yes /> : <No />)}{row("Queue isolation", r.queueIsolation ? <Yes /> : <No />)}
      </dl>
      <h4 className="mt-5 text-[12px] font-medium text-gold">Assumptions (synthetic)</h4>
      <dl className="mt-1">
        {row("Availability", pct(n.baseAvailability, 2))}{row("Recovery time", `${n.mttrMinutes} min`)}{row("Load headroom", `${n.loadHeadroom}× normal`)}{row("Criticality weight", n.criticality)}
      </dl>

      <h4 className="mt-5 text-[12px] font-medium text-gold">Depends on</h4>
      {deps.length ? <ul className="mt-1.5 space-y-1 text-[13px] text-ivory/90">{deps.map((e) => (
        <li key={e.id}>{nameOf(graph, e.target)} <span className="text-mute">· {e.strength}{e.protections.circuitBreaker ? " · breaker" : ""}{e.protections.fallback ? " · fallback" : ""}</span></li>
      ))}</ul> : <p className="mt-1 text-[13px] text-mute">No dependencies.</p>}
      <h4 className="mt-4 text-[12px] font-medium text-gold">Depended on by</h4>
      {callers.length ? <ul className="mt-1.5 space-y-1 text-[13px] text-ivory/90">{callers.map((e) => <li key={e.id}>{nameOf(graph, e.source)} <span className="text-mute">· {e.strength}</span></li>)}</ul> : <p className="mt-1 text-[13px] text-mute">Nothing calls it.</p>}

      <h4 className="mt-5 text-[12px] font-medium text-gold">Detected weaknesses</h4>
      {mine.length ? <ul className="mt-2 space-y-2">{mine.map((w) => (
        <li key={w.id} className="flex items-start justify-between gap-2 text-[13px] text-ivory/90"><span>{w.title}</span><SeverityBadge severity={w.severity} /></li>
      ))}</ul> : <p className="mt-1 text-[13px] text-mute">None detected for this component.</p>}
    </aside>
  );
}
