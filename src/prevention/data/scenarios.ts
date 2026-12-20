import { deepFreeze } from "../engine/graph";
import { BASE_GRAPH } from "./infrastructure";
import type { Scenario } from "../types";

export const SCENARIOS: Scenario[] = deepFreeze([
  {
    id: "db-failure", title: "Database failure", category: "outage", magnitude: "critical",
    description: "The primary database host is lost. All reads and writes to it stop.",
    initialConditions: ["Normal weekday traffic", "Single primary, no standby", "No read replicas"],
    targetNodeIds: ["primary-database"], targetLabel: "Primary Database", assumedDurationMinutes: 45,
    expectedConsequences: ["Order and inventory services lose their datastore", "Checkout cannot create orders", "Queue and payment path become unreachable"],
    injections: [{ type: "fault", nodeId: "primary-database", level: 3, absorbable: true, cause: "Primary database host lost" }],
  },
  {
    id: "payment-outage", title: "Payment Gateway outage", category: "outage", magnitude: "critical",
    description: "The third-party payment provider stops accepting requests.",
    initialConditions: ["Single payment provider", "No secondary route configured"],
    targetNodeIds: ["payment-gateway"], targetLabel: "Payment Gateway", assumedDurationMinutes: 30,
    expectedConsequences: ["Checkout cannot take payment", "Browsing and order tracking keep working"],
    injections: [{ type: "fault", nodeId: "payment-gateway", level: 3, absorbable: true, cause: "Payment provider outage" }],
  },
  {
    id: "inventory-failure", title: "Inventory service failure", category: "outage", magnitude: "severe",
    description: "The inventory service crashes after a bad release.",
    initialConditions: ["Single inventory instance", "Order service calls inventory synchronously"],
    targetNodeIds: ["inventory-service"], targetLabel: "Inventory Service", assumedDurationMinutes: 20,
    expectedConsequences: ["Orders cannot reserve stock", "Availability checks fail", "Checkout fails through order service"],
    injections: [{ type: "fault", nodeId: "inventory-service", level: 3, absorbable: true, cause: "Inventory service crash" }],
  },
  {
    id: "traffic-spike", title: "Sudden traffic spike", category: "load", magnitude: "severe",
    description: "A promotion drives checkout traffic to 2.5× normal within minutes.",
    initialConditions: ["2.5× normal checkout traffic", "No rate limiting at the edge", "Fixed capacity"],
    targetNodeIds: ["checkout-service"], targetLabel: "Checkout Service", assumedDurationMinutes: 25,
    expectedConsequences: ["Inventory and database approach saturation", "Queue backlog grows", "Latency rises across the order path"],
    injections: [{ type: "load", nodeId: "checkout-service", multiplier: 2.5, cause: "Promotion-driven surge, 2.5× checkout traffic" }],
  },
  {
    id: "external-timeout", title: "Third-party API timeout", category: "outage", magnitude: "moderate",
    description: "The tax and fraud API stops responding; calls hang until they time out.",
    initialConditions: ["Fraud screening is on the payment path", "Tax estimate is requested by order service"],
    targetNodeIds: ["external-api"], targetLabel: "External API", assumedDurationMinutes: 25,
    expectedConsequences: ["Payment cannot complete fraud screening", "Order service loses tax estimates"],
    injections: [{ type: "fault", nodeId: "external-api", level: 3, absorbable: true, cause: "Third-party API timing out" }],
  },
  {
    id: "queue-failure", title: "Message queue failure", category: "outage", magnitude: "moderate",
    description: "The shared message broker becomes unavailable.",
    initialConditions: ["One broker shared by order and inventory", "Producers publish synchronously"],
    targetNodeIds: ["message-queue"], targetLabel: "Message Queue", assumedDurationMinutes: 20,
    expectedConsequences: ["Event publishing fails for all producers", "Order flow slows as producers wait"],
    injections: [{ type: "fault", nodeId: "message-queue", level: 3, absorbable: true, cause: "Message broker unavailable" }],
  },
  {
    id: "latency-increase", title: "Network latency increase", category: "latency", magnitude: "moderate",
    description: "A network incident adds 350 ms to every internal call.",
    initialConditions: ["+350 ms on all dependency calls", "Existing latency budgets unchanged"],
    targetNodeIds: [], targetLabel: "Internal network", assumedDurationMinutes: 30,
    expectedConsequences: ["Database-bound calls exceed their budgets", "Order and inventory slow down", "Checkout inherits the delay"],
    injections: [{ type: "latency", edgeIds: "all", addedMs: 350, cause: "+350 ms on every internal call" }],
  },
  {
    id: "platform-degradation", title: "Complete service degradation", category: "degradation", magnitude: "severe",
    description: "Shared platform saturation slows every component at once.",
    initialConditions: ["All seven components degraded", "Shared underlying capacity"],
    targetNodeIds: BASE_GRAPH.nodes.map((n) => n.id), targetLabel: "Whole platform", assumedDurationMinutes: 30,
    expectedConsequences: ["Every component slows", "Components with redundancy hold up better"],
    injections: BASE_GRAPH.nodes.map((n) => ({
      type: "fault" as const, nodeId: n.id, level: 2 as const, absorbable: true, cause: "Platform-wide degradation",
    })),
  },
] as Scenario[]);
