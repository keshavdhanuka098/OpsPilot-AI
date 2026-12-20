import type { AgentId, DependencyEdge, NodeState, ServiceId, ServiceMetrics } from "../../types";

/** Static topology of the demo estate. Edge direction = direction of impact (provider → consumer). */
export const SERVICE_ORDER: ServiceId[] = [
  "inventory-sync",
  "database-pool",
  "inventory-api",
  "order-service",
  "payment-gateway",
  "checkout",
];

export const SERVICE_CATALOG: Record<
  ServiceId,
  { name: string; kind: string; owner: string; healthy: ServiceMetrics }
> = {
  "inventory-sync": {
    name: "Inventory Sync",
    kind: "Batch worker",
    owner: "Supply Platform",
    healthy: { latencyMs: 900, errorRate: 0.1, utilization: 38 },
  },
  "database-pool": {
    name: "Database Pool",
    kind: "Connection pool",
    owner: "Data Platform",
    healthy: { latencyMs: 12, errorRate: 0.0, utilization: 46 },
  },
  "inventory-api": {
    name: "Inventory API",
    kind: "HTTP service",
    owner: "Supply Platform",
    healthy: { latencyMs: 95, errorRate: 0.1, utilization: 37 },
  },
  "order-service": {
    name: "Order Service",
    kind: "HTTP service",
    owner: "Commerce Core",
    healthy: { latencyMs: 140, errorRate: 0.2, utilization: 42 },
  },
  "payment-gateway": {
    name: "Payment Gateway",
    kind: "External integration",
    owner: "Payments",
    healthy: { latencyMs: 175, errorRate: 0.3, utilization: 33 },
  },
  checkout: {
    name: "Checkout",
    kind: "HTTP service",
    owner: "Commerce Core",
    healthy: { latencyMs: 310, errorRate: 0.2, utilization: 35 },
  },
};

export const EDGES: DependencyEdge[] = [
  { id: "e-sync-pool", from: "inventory-sync", to: "database-pool", label: "holds connections" },
  { id: "e-pool-api", from: "database-pool", to: "inventory-api", label: "serves queries" },
  { id: "e-pool-order", from: "database-pool", to: "order-service", label: "serves queries" },
  { id: "e-api-order", from: "inventory-api", to: "order-service", label: "stock lookups" },
  { id: "e-order-checkout", from: "order-service", to: "checkout", label: "places orders" },
  { id: "e-pay-checkout", from: "payment-gateway", to: "checkout", label: "authorises payments" },
];

export const ALL_HEALTHY: Record<ServiceId, NodeState> = {
  "inventory-sync": "healthy",
  "database-pool": "healthy",
  "inventory-api": "healthy",
  "order-service": "healthy",
  "payment-gateway": "healthy",
  checkout: "healthy",
};

export const AGENTS: { id: AgentId; name: string; role: string }[] = [
  { id: "sentinel", name: "Sentinel Agent", role: "Watches telemetry and opens incidents" },
  { id: "dependency", name: "Dependency Intelligence Agent", role: "Maps blast radius across the service graph" },
  { id: "root-cause", name: "Root Cause Investigator", role: "Builds and tests causal hypotheses" },
  { id: "confidence", name: "Confidence Engine", role: "Scores hypotheses and abstains when evidence is thin" },
  { id: "strategist", name: "Recovery Strategist", role: "Proposes recovery actions" },
  { id: "simulation", name: "Simulation Agent", role: "Predicts outcomes before anything changes" },
  { id: "execution", name: "Execution Agent", role: "Executes approved actions only" },
  { id: "reporter", name: "Intelligence Reporter", role: "Writes the post-incident record" },
];

export const AGENT_BY_ID = Object.fromEntries(AGENTS.map((a) => [a.id, a])) as Record<
  AgentId,
  (typeof AGENTS)[number]
>;

/** Deterministic PRNG so demo series are stable between renders. */
export function prng(seed: number) {
  let s = seed >>> 0 || 1;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 0xffffffff;
  };
}

export function hashString(str: string) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}
