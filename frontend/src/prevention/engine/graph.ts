import type { InfraEdge, InfraNode, InfrastructureGraph } from "../types";
import {
  FAST_RECOVERY_MINUTES,
  POOL_CAPACITY_GAIN,
  QUEUE_ISOLATION_CAPACITY_GAIN,
  REPLICA_CAPACITY_GAIN,
} from "./constants";

export function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const v of Object.values(value as Record<string, unknown>)) deepFreeze(v);
  }
  return value;
}

/** Independent deep copy. Simulations and what-if runs always operate on one of these. */
export function cloneGraph(g: InfrastructureGraph): InfrastructureGraph {
  return JSON.parse(JSON.stringify(g)) as InfrastructureGraph;
}

export function stableStringify(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stableStringify).join(",")}]`;
  if (v && typeof v === "object") {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stableStringify(o[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(v);
}

/** cyrb53 hash → 14 hex chars. Used to prove a graph was not mutated. */
export function hashString(str: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  const n = 4294967296 * (2097151 & h2) + (h1 >>> 0);
  return n.toString(16).padStart(14, "0");
}

export const fingerprint = (g: InfrastructureGraph) => hashString(stableStringify(g));

export interface GraphIndex {
  nodes: Map<string, InfraNode>;
  /** Edges whose target is the key (i.e. the callers of that node). */
  incoming: Map<string, InfraEdge[]>;
  /** Edges whose source is the key (i.e. its dependencies). */
  outgoing: Map<string, InfraEdge[]>;
}

export function indexGraph(g: InfrastructureGraph): GraphIndex {
  const nodes = new Map<string, InfraNode>();
  const incoming = new Map<string, InfraEdge[]>();
  const outgoing = new Map<string, InfraEdge[]>();
  for (const n of g.nodes) {
    nodes.set(n.id, n);
    incoming.set(n.id, []);
    outgoing.set(n.id, []);
  }
  const edges = [...g.edges].sort((a, b) => a.id.localeCompare(b.id));
  for (const e of edges) {
    incoming.get(e.target)?.push(e);
    outgoing.get(e.source)?.push(e);
  }
  return { nodes, incoming, outgoing };
}

export function entryNodeIds(g: InfrastructureGraph, idx: GraphIndex): string[] {
  return g.nodes
    .filter((n) => n.entryPoint || (idx.incoming.get(n.id)?.length ?? 0) === 0)
    .map((n) => n.id);
}

export const isProtected = (e: InfraEdge) => e.protections.circuitBreaker || e.protections.fallback;

/** True when a failure of this node would be at least partly absorbed. */
export function hasRedundancy(n: InfraNode, idx: GraphIndex): boolean {
  const r = n.resilience;
  if (r.replicas >= 2 || r.failover || r.fallbackProvider) return true;
  const callers = idx.incoming.get(n.id) ?? [];
  const hard = callers.filter((e) => e.strength === "hard");
  return hard.length > 0 && hard.every((e) => e.protections.fallback);
}

/** Transitive callers that fail hard when `nodeId` fails (hard edges without protection). */
export function unmitigatedDependents(idx: GraphIndex, nodeId: string): string[] {
  const seen = new Set<string>();
  const queue = [nodeId];
  while (queue.length) {
    const cur = queue.shift()!;
    for (const e of idx.incoming.get(cur) ?? []) {
      if (e.strength === "hard" && !isProtected(e) && !seen.has(e.source) && e.source !== nodeId) {
        seen.add(e.source);
        queue.push(e.source);
      }
    }
  }
  return [...seen].sort();
}

export function recoveryMinutes(n: InfraNode): number {
  return n.resilience.failover || n.resilience.fallbackProvider ? FAST_RECOVERY_MINUTES : n.mttrMinutes;
}

export function capacityOf(n: InfraNode): number {
  const r = n.resilience;
  let c = n.loadHeadroom * (1 + REPLICA_CAPACITY_GAIN * (r.replicas - 1));
  if (r.connectionPool) c *= POOL_CAPACITY_GAIN;
  if (r.queueIsolation) c *= QUEUE_ISOLATION_CAPACITY_GAIN;
  return c;
}
