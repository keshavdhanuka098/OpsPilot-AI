import type { HealthState, InfrastructureGraph, SimulationResult, Weakness } from "../types";

export { fingerprint } from "../engine/graph";
export { overallFrom } from "../engine/score";
export { isCriticalSpof, isSpof } from "../engine/weaknesses";

export const baselineStates = (g: InfrastructureGraph): Record<string, HealthState> =>
  Object.fromEntries(g.nodes.map((n) => [n.id, "healthy" as HealthState]));

export const maxHop = (r: SimulationResult) => r.nodes.reduce((m, n) => Math.max(m, n.hop ?? 0), 0);

/** States revealed up to and including `hop` (hop < 0 reveals nothing; null reveals everything). */
export function revealedStates(r: SimulationResult, hop: number | null): Record<string, HealthState> {
  const out: Record<string, HealthState> = {};
  for (const n of r.nodes) out[n.nodeId] = hop === null || (n.hop !== null && n.hop <= hop) ? n.state : "healthy";
  return out;
}

/** Edges that carried propagation into nodes revealed so far. */
export function revealedEdges(r: SimulationResult, hop: number | null): Set<string> {
  const s = new Set<string>();
  for (const w of r.waves) if (hop === null || w.hop <= hop) w.edgeIds.forEach((e) => s.add(e));
  return s;
}

export function weaknessCountByNode(ws: Weakness[]): Record<string, number> {
  const m: Record<string, number> = {};
  for (const w of ws) m[w.componentId] = (m[w.componentId] ?? 0) + 1;
  return m;
}

export const nameOf = (g: InfrastructureGraph, id: string) => g.nodes.find((n) => n.id === id)?.label ?? id;

/** Components whose resilience configuration or outgoing edge protections differ between two graphs. */
export function changedNodeIds(a: InfrastructureGraph, b: InfrastructureGraph): Set<string> {
  const out = new Set<string>();
  for (const n of b.nodes) {
    const o = a.nodes.find((x) => x.id === n.id);
    if (!o || JSON.stringify(o.resilience) !== JSON.stringify(n.resilience)) out.add(n.id);
  }
  for (const e of b.edges) {
    const o = a.edges.find((x) => x.id === e.id);
    if (!o || JSON.stringify(o.protections) !== JSON.stringify(e.protections)) out.add(e.source);
  }
  return out;
}

const KEY_LABEL: Record<string, string> = {
  replicas: "replicas", failover: "automatic failover", fallbackProvider: "secondary provider",
  rateLimit: "rate limiting", connectionPool: "connection pooling", queueIsolation: "queue isolation",
};

/** Human-readable list of what differs between a graph and its improved copy. */
export function describeChanges(a: InfrastructureGraph, b: InfrastructureGraph): string[] {
  const out: string[] = [];
  for (const n of b.nodes) {
    const o = a.nodes.find((x) => x.id === n.id);
    if (!o) continue;
    for (const k of Object.keys(n.resilience) as (keyof typeof n.resilience)[]) {
      if (o.resilience[k] !== n.resilience[k]) {
        const f = (v: unknown) => (typeof v === "boolean" ? (v ? "on" : "off") : String(v));
        out.push(`${n.label}: ${KEY_LABEL[k] ?? k} ${f(o.resilience[k])} → ${f(n.resilience[k])}`);
      }
    }
  }
  for (const e of b.edges) {
    const o = a.edges.find((x) => x.id === e.id);
    if (!o) continue;
    if (!o.protections.circuitBreaker && e.protections.circuitBreaker) out.push(`${nameOf(b, e.source)} → ${nameOf(b, e.target)}: circuit breaker added`);
    if (!o.protections.fallback && e.protections.fallback) out.push(`${nameOf(b, e.source)} → ${nameOf(b, e.target)}: fallback added`);
  }
  return out;
}
