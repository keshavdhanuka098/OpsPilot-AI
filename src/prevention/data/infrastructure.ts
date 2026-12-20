import { deepFreeze } from "../engine/graph";
import type { InfraEdge, InfraNode, InfrastructureGraph } from "../types";

const none = { replicas: 1, failover: false, fallbackProvider: false, rateLimit: false, connectionPool: false, queueIsolation: false };
const noProt = { circuitBreaker: false, fallback: false };

const nodes: InfraNode[] = [
  {
    id: "checkout-service", label: "Checkout Service", kind: "service", external: false, entryPoint: true,
    description: "Customer-facing checkout API. Orchestrates order creation and payment.",
    criticality: 1, baseAvailability: 0.9995, mttrMinutes: 12, loadHeadroom: 2.2,
    resilience: { ...none, replicas: 2 }, position: { x: 0, y: 200 },
  },
  {
    id: "order-service", label: "Order Service", kind: "service", external: false, entryPoint: true,
    description: "Creates, stores and tracks orders; also serves order history.",
    criticality: 0.9, baseAvailability: 0.9995, mttrMinutes: 15, loadHeadroom: 2.4,
    resilience: { ...none, replicas: 2 }, position: { x: 300, y: 95 },
  },
  {
    id: "payment-gateway", label: "Payment Gateway", kind: "gateway", external: true, entryPoint: false,
    description: "Third-party payment processor. Single provider, no secondary route.",
    criticality: 1, baseAvailability: 0.9995, mttrMinutes: 30, loadHeadroom: 3.5,
    resilience: { ...none }, position: { x: 300, y: 320 },
  },
  {
    id: "inventory-service", label: "Inventory Service", kind: "service", external: false, entryPoint: true,
    description: "Stock levels and reservations. Single instance.",
    criticality: 0.75, baseAvailability: 0.999, mttrMinutes: 20, loadHeadroom: 3,
    resilience: { ...none }, position: { x: 600, y: -60 },
  },
  {
    id: "primary-database", label: "Primary Database", kind: "database", external: false, entryPoint: false,
    description: "Relational store for orders and stock. Single primary, no standby.",
    criticality: 1, baseAvailability: 0.999, mttrMinutes: 45, loadHeadroom: 2.6,
    resilience: { ...none }, position: { x: 900, y: 20 },
  },
  {
    id: "message-queue", label: "Message Queue", kind: "queue", external: false, entryPoint: false,
    description: "Asynchronous events (order confirmations, stock updates). Shared by all producers.",
    criticality: 0.5, baseAvailability: 0.9995, mttrMinutes: 20, loadHeadroom: 3,
    resilience: { ...none }, position: { x: 900, y: 170 },
  },
  {
    id: "external-api", label: "External API", kind: "external", external: true, entryPoint: false,
    description: "Third-party tax and fraud-screening API.",
    criticality: 0.6, baseAvailability: 0.998, mttrMinutes: 25, loadHeadroom: 4,
    resilience: { ...none }, position: { x: 900, y: 320 },
  },
];

const edge = (
  id: string, source: string, target: string, strength: "hard" | "soft", label: string,
  loadFactor: number, baseLatencyMs: number, budgetMs: number, timeoutMs: number,
): InfraEdge => ({ id, source, target, strength, protections: { ...noProt }, loadFactor, baseLatencyMs, budgetMs, timeoutMs, label });

const edges: InfraEdge[] = [
  edge("e1", "checkout-service", "order-service", "hard", "creates order", 1, 40, 400, 2000),
  edge("e2", "checkout-service", "payment-gateway", "hard", "charges card", 1, 180, 800, 3000),
  edge("e3", "order-service", "inventory-service", "hard", "reserves stock", 1.5, 30, 250, 1500),
  edge("e4", "order-service", "primary-database", "hard", "reads / writes", 1, 12, 100, 1000),
  edge("e5", "inventory-service", "primary-database", "hard", "reads / writes", 0.8, 12, 100, 1000),
  edge("e6", "order-service", "message-queue", "soft", "publishes events", 1, 8, 100, 500),
  edge("e7", "inventory-service", "message-queue", "soft", "publishes events", 1, 8, 100, 500),
  edge("e8", "payment-gateway", "external-api", "hard", "fraud screening", 1, 400, 1500, 5000),
  edge("e9", "order-service", "external-api", "soft", "tax estimate", 0.6, 350, 1500, 5000),
];

export const BASE_GRAPH: InfrastructureGraph = deepFreeze({
  id: "infra-demo-ecommerce",
  name: "Northwind Commerce Platform (synthetic)",
  version: "fixture-1.0",
  currency: "USD",
  synthetic: true,
  nodes,
  edges,
  journeys: [
    {
      id: "place-order", label: "Place an order", revenuePerMinute: 1800, entryNodeId: "checkout-service",
      required: ["checkout-service", "order-service", "inventory-service", "payment-gateway", "primary-database", "external-api"],
      optional: ["message-queue"],
    },
    {
      id: "check-availability", label: "Check stock availability", revenuePerMinute: 300, entryNodeId: "inventory-service",
      required: ["inventory-service", "primary-database"], optional: [],
    },
    {
      id: "track-orders", label: "Track and manage orders", revenuePerMinute: 120, entryNodeId: "order-service",
      required: ["order-service", "primary-database"], optional: [],
    },
  ],
});

/** Fixed reference date for the "last assessment" shown on the overview. */
export const FIXTURE_LAST_ASSESSMENT = "2026-12-18T09:30:00Z";
