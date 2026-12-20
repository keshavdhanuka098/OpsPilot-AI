import { deepFreeze } from "../engine/graph";
import type { Improvement } from "../types";

export const IMPROVEMENTS: Improvement[] = deepFreeze([
  {
    id: "db-failover", title: "Introduce database failover",
    summary: "Add a synchronous standby with automatic promotion for the primary database.",
    patches: [{ op: "node", nodeId: "primary-database", set: { failover: true, replicas: 2 } }],
    complexity: "medium", operationalRisk: "medium", reversibility: "moderate",
    effort: "1–2 weeks", riskNotes: "Replication lag and split-brain must be tested; failover drills required.",
    targetNodeIds: ["primary-database"],
  },
  {
    id: "circuit-breakers", title: "Introduce circuit breakers",
    summary: "Wrap every synchronous dependency call in a circuit breaker so callers fail fast.",
    patches: [{ op: "edges", where: "hard-unprotected", set: { circuitBreaker: true } }],
    complexity: "low", operationalRisk: "low", reversibility: "easy",
    effort: "3–5 days", riskNotes: "Thresholds need tuning to avoid tripping on normal latency spikes.",
    targetNodeIds: ["checkout-service", "order-service", "inventory-service", "payment-gateway"],
  },
  {
    id: "payment-fallback", title: "Configure a secondary payment provider",
    summary: "Route payments to a second provider when the primary is unavailable.",
    patches: [{ op: "node", nodeId: "payment-gateway", set: { fallbackProvider: true } }],
    complexity: "high", operationalRisk: "medium", reversibility: "moderate",
    effort: "3–4 weeks", riskNotes: "Reconciliation and a second contract are required.",
    targetNodeIds: ["payment-gateway"],
  },
  {
    id: "external-fallback", title: "Configure fallbacks for the external API",
    summary: "Serve cached tax rates and a rules-based fraud check when the third-party API is unavailable.",
    patches: [{ op: "edges", where: "to-nodes", toNodeIds: ["external-api"], set: { fallback: true } }],
    complexity: "low", operationalRisk: "low", reversibility: "easy",
    effort: "1 week", riskNotes: "Cached data can be stale; rules-based fraud screening is less accurate.",
    targetNodeIds: ["external-api", "payment-gateway", "order-service"],
  },
  {
    id: "inventory-redundancy", title: "Add inventory service redundancy",
    summary: "Run a second inventory instance in another zone behind the same endpoint.",
    patches: [{ op: "node", nodeId: "inventory-service", set: { replicas: 2 } }],
    complexity: "medium", operationalRisk: "low", reversibility: "easy",
    effort: "3–5 days", riskNotes: "Stock reservation logic must be safe under concurrent instances.",
    targetNodeIds: ["inventory-service"],
  },
  {
    id: "queue-isolation", title: "Implement queue isolation",
    summary: "Cluster the broker and give each producer an isolated partition with a dead-letter queue.",
    patches: [{ op: "node", nodeId: "message-queue", set: { queueIsolation: true, replicas: 2 } }],
    complexity: "medium", operationalRisk: "low", reversibility: "moderate",
    effort: "1 week", riskNotes: "Consumers must handle redelivery and ordering across partitions.",
    targetNodeIds: ["message-queue"],
  },
  {
    id: "connection-pooling", title: "Add database connection pooling",
    summary: "Place a connection pooler in front of the database to cap concurrent connections.",
    patches: [{ op: "node", nodeId: "primary-database", set: { connectionPool: true } }],
    complexity: "low", operationalRisk: "low", reversibility: "easy",
    effort: "2–3 days", riskNotes: "Pool sizing needs load testing; long transactions can starve the pool.",
    targetNodeIds: ["primary-database"],
  },
  {
    id: "rate-limiting", title: "Introduce rate limiting at checkout",
    summary: "Shed excess traffic at the entry point so downstream services see a bounded load.",
    patches: [{ op: "node", nodeId: "checkout-service", set: { rateLimit: true } }],
    complexity: "low", operationalRisk: "low", reversibility: "easy",
    effort: "2–3 days", riskNotes: "Some legitimate customers are throttled during a surge.",
    targetNodeIds: ["checkout-service"],
  },
] as Improvement[]);
