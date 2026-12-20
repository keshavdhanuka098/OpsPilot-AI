import { ApiError } from "../errors";
import type { OpsApi } from "../api";
import type {
  Approval,
  Dashboard,
  Execution,
  Incident,
  IncidentDetail,
  MemoryRecord,
  NotificationItem,
  RecentIncident,
  SimulationResult,
} from "../../types";
import { SERVICE_ORDER } from "./catalog";
import {
  DEMO_EXECUTION_SEC,
  buildActivity,
  buildEvidence,
  deriveIncident,
  deriveRuns,
  estateGraph,
  incidentGraph,
  incidentStatus,
  scenarioOf,
  strategiesFor,
  type DemoIncident,
} from "./engine";
import { historyRecords, similarTo } from "./memory";
import { buildDemoReport } from "./reports";
import { SCENARIOS, SCENARIO_LIST } from "./scenarios";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const latency = () => sleep(180 + Math.random() * 220);

/** In-memory "backend". Lives for the page session only. */
const seedAt = Date.now() - 18 * 60_000;
const store: { incidents: DemoIncident[]; counter: number; seq: number } = {
  incidents: [{ id: "INC-2041", scenarioId: "pool-exhaustion", startedAt: seedAt, approvals: [], simulations: [], execution: null }],
  counter: 2041,
  seq: 0,
};

const nid = (p: string) => `${p}-${(++store.seq).toString().padStart(3, "0")}`;
const find = (id: string): DemoIncident => {
  const di = store.incidents.find((i) => i.id === id);
  if (!di) throw new ApiError(`Incident ${id} not found`, 404);
  return di;
};

function memoryRecords(now: number): MemoryRecord[] {
  const live: MemoryRecord[] = store.incidents
    .filter((d) => incidentStatus(d, now) === "resolved" && d.execution)
    .map((d) => {
      const sc = scenarioOf(d);
      const strat = sc.strategies.find((s) => s.id === d.execution!.strategyId);
      return {
        id: d.id, title: sc.title, rootCause: sc.hypotheses[0]?.title ?? "Undetermined", severity: sc.severity,
        affectedServices: sc.affectedServices, recoveryAction: strat?.name ?? "—",
        resolutionMin: Math.max(1, Math.round((d.execution!.startedAt + DEMO_EXECUTION_SEC * 1000 - d.startedAt) / 60_000)),
        outcome: "resolved" as const, occurredAt: d.startedAt, summary: sc.summary,
        lessons: ["Recorded by the demo provider (simulated resolution)."],
        tags: sc.id === "pool-exhaustion" ? ["pool-exhaustion", "config-change", "batch"] : ["payment"],
      };
    });
  return [...live, ...historyRecords(now)].sort((a, b) => b.occurredAt - a.occurredAt);
}

function detail(di: DemoIncident, now: number): IncidentDetail {
  return {
    incident: deriveIncident(di, now),
    graph: incidentGraph(di, now),
    strategies: strategiesFor(di, now),
    simulations: di.simulations,
    approvals: di.approvals,
    execution: di.execution
      ? { ...di.execution, status: now - di.execution.startedAt >= DEMO_EXECUTION_SEC * 1000 ? "completed" : "executing", completedAt: now - di.execution.startedAt >= DEMO_EXECUTION_SEC * 1000 ? di.execution.startedAt + DEMO_EXECUTION_SEC * 1000 : null }
      : null,
  };
}

export const demoApi: OpsApi = {
  async getDashboard(): Promise<Dashboard> {
    await latency();
    const now = Date.now();
    const incidents = store.incidents.map((d) => deriveIncident(d, now)).sort((a, b) => b.detectedAt - a.detectedAt);
    const open = incidents.filter((i) => i.status !== "resolved");
    const graph = estateGraph(store.incidents, now);
    const healthScore = graph.services.reduce((a, s) => a + (s.state === "healthy" ? 1 : s.state === "degraded" || s.state === "unknown" ? 0.5 : 0), 0);
    const mem = memoryRecords(now);
    const mttrs = mem.filter((r) => r.outcome === "resolved" && r.resolutionMin != null).map((r) => r.resolutionMin!);
    const focus = [...store.incidents].reverse().find((d) => incidentStatus(d, now) !== "resolved");
    const runs = focus ? deriveRuns(focus, now) : [];

    const recent: RecentIncident[] = [
      ...incidents.map((i) => ({
        id: i.id, title: i.title, severity: i.severity, status: i.status, occurredAt: i.detectedAt,
        resolutionMin: i.resolvedAt ? Math.round((i.resolvedAt - i.detectedAt) / 60_000) : null, href: `/incidents/${i.id}`,
      })),
      ...historyRecords(now).slice(0, 4).map((r) => ({
        id: r.id, title: r.title, severity: r.severity, status: "historical" as const, occurredAt: r.occurredAt,
        resolutionMin: r.resolutionMin, href: `/memory?record=${r.id}`,
      })),
    ];

    const activity = buildActivity(store.incidents, now);
    const notifications: NotificationItem[] = [
      { id: "n-demo", ts: now, tone: "info", title: "Demo provider active", body: "All data is simulated. No live infrastructure is connected.", href: "/settings" },
    ];
    for (const i of open) {
      if (i.status === "awaiting_approval") notifications.push({ id: `n-${i.id}-appr`, ts: i.detectedAt + 50_000, tone: "warning", title: `${i.id}: approval needed`, body: "Recovery strategies are ready for a human decision.", href: "/recovery" });
      if (i.status === "abstained") notifications.push({ id: `n-${i.id}-abs`, ts: i.detectedAt + 45_000, tone: "warning", title: `${i.id}: AI abstained`, body: "Evidence is insufficient to recommend a recovery.", href: `/incidents/${i.id}` });
      if (i.severity === "critical") notifications.push({ id: `n-${i.id}-crit`, ts: i.detectedAt, tone: "critical", title: `${i.id}: critical incident`, body: i.title, href: `/incidents/${i.id}` });
    }
    for (const d of store.incidents) {
      if (deriveRuns(d, now).some((r) => r.status === "failed")) notifications.push({ id: `n-${d.id}-fail`, ts: now - 1000, tone: "warning", title: `${d.id}: an agent failed`, body: "Dependency Intelligence Agent exhausted its retries.", href: "/agents" });
      if (incidentStatus(d, now) === "resolved") notifications.push({ id: `n-${d.id}-ok`, ts: now, tone: "success", title: `${d.id} resolved`, body: "Recovery completed in the demo provider.", href: "/memory" });
    }

    const perf = (focus ? buildEvidence(focus, now).metrics : []).filter((s) => s.id === "checkout-err" || s.id === "checkout-p99");
    const err = perf.find((s) => s.id === "checkout-err");
    const p99 = perf.find((s) => s.id === "checkout-p99") ?? buildEvidence(focus ?? store.incidents[0]!, now).metrics.find((s) => s.service === "order-service");
    const performance = Array.from({ length: 31 }, (_, i) => ({
      t: `-${30 - i}m`,
      errorRate: err?.points[i]?.v ?? 0.2,
      latencyMs: Math.round(((p99?.points[i]?.v ?? 310) * (p99?.service === "order-service" ? 2 : 1))),
    }));

    return {
      metrics: {
        activeIncidents: open.length,
        criticalIncidents: open.filter((i) => i.severity === "critical").length,
        infrastructureHealthPct: Math.round((healthScore / SERVICE_ORDER.length) * 100),
        servicesMonitored: SERVICE_ORDER.length,
        agentsActive: runs.filter((r) => r.status === "running" || r.status === "awaiting_approval").length,
        agentsTotal: 8,
        mttrMin: mttrs.length ? Math.round(mttrs.reduce((a, b) => a + b, 0) / mttrs.length) : null,
      },
      incidents,
      recent: recent.sort((a, b) => b.occurredAt - a.occurredAt).slice(0, 7),
      activity: activity.slice(0, 10),
      agentActivity: focus ? runs.map((r) => ({ agentId: r.agentId, name: r.name, status: r.status, task: r.task, incidentId: focus.id })) : [],
      services: graph.services,
      graph,
      performance,
      recoveryAnalytics: mem.filter((r) => r.resolutionMin != null).slice(0, 8).reverse().map((r) => ({ label: r.id, minutes: r.resolutionMin! })),
      timeline: activity.slice(0, 20),
      notifications: notifications.sort((a, b) => b.ts - a.ts),
    };
  },

  async listScenarios() {
    await latency();
    return SCENARIO_LIST.map((s) => ({ id: s.id, title: s.title, description: s.description, expectsAbstention: s.expectsAbstention }));
  },

  async simulateIncident({ scenarioId }): Promise<Incident> {
    await latency();
    if (!SCENARIOS[scenarioId]) throw new ApiError(`Unknown scenario “${scenarioId}”`, 400);
    const di: DemoIncident = { id: `INC-${++store.counter}`, scenarioId, startedAt: Date.now(), approvals: [], simulations: [], execution: null };
    store.incidents.push(di);
    return deriveIncident(di, Date.now());
  },

  async getIncident(id): Promise<IncidentDetail> {
    await latency();
    return detail(find(id), Date.now());
  },

  async predictRecovery(): Promise<never> {
    // Predictive Recovery Intelligence is a backend computation (Python + NetworkX). The demo provider does not imitate it.
    throw new ApiError("Predictive Recovery Intelligence is computed by the backend (Python + NetworkX). Connect a live backend to use it; demo data is never substituted.", 501);
  },

  async getEvidence(id) {
    await latency();
    return buildEvidence(find(id), Date.now());
  },

  async getWorkflow(id) {
    await latency();
    return { incidentId: id, runs: deriveRuns(find(id), Date.now()), engine: "Demo workflow engine (time-derived from simulated scenario; not a live agent run)" };
  },

  async getDependencies(incidentId) {
    await latency();
    const now = Date.now();
    return incidentId ? incidentGraph(find(incidentId), now) : estateGraph(store.incidents, now);
  },

  async runSimulations({ incidentId, strategyIds }): Promise<SimulationResult[]> {
    await sleep(900 + strategyIds.length * 250);
    const di = find(incidentId);
    const sc = scenarioOf(di);
    const now = Date.now();
    if (strategiesFor(di, now).length === 0) throw new ApiError("No strategies are available for this incident yet.", 409);
    const out: SimulationResult[] = strategyIds.map((sid) => {
      const strat = sc.strategies.find((s) => s.id === sid);
      const shape = sc.trajectories[sid];
      if (!strat || !shape) throw new ApiError(`Unknown strategy “${sid}”`, 404);
      const start = sc.metrics.checkout.errorRate ?? 14;
      const tau = Math.max(1, strat.estRecoveryMin / 3);
      const trajectory = Array.from({ length: 16 }, (_, i) => {
        const minute = i * 2;
        let e = shape.floor + (start - shape.floor) * Math.exp(-minute / tau);
        if (shape.rebound && minute > strat.estRecoveryMin) {
          e = shape.floor + (shape.rebound - shape.floor) * (1 - Math.exp(-(minute - strat.estRecoveryMin) / 7));
        }
        return { minute, errorRate: Math.round(e * 10) / 10 };
      });
      const res: SimulationResult = {
        id: nid("SIM"), incidentId, strategyId: sid, ranAt: Date.now(), durationMs: 1100 + Math.round(Math.random() * 900),
        modelConfidence: shape.confidence, predictedRecoveryMin: strat.estRecoveryMin,
        residualBlastPct: strat.remainingBlastPct, afterStates: strat.afterStates, trajectory,
        risks: shape.risks, assumptions: shape.assumptions,
        details: [
          `Model replays the dependency graph with ${strat.steps.length} change step${strat.steps.length > 1 ? "s" : ""} applied.`,
          `Predicted Checkout error rate after ${strat.estRecoveryMin} min: ${trajectory.find((p) => p.minute >= strat.estRecoveryMin)?.errorRate ?? shape.floor}%.`,
          shape.rebound ? "The model predicts a rebound once the cause reasserts itself." : "No rebound predicted within the 30-minute horizon.",
          "This simulation ran against a copy of the scenario state. Nothing was changed.",
        ],
      };
      return res;
    });
    di.simulations = [...di.simulations.filter((s) => !strategyIds.includes(s.strategyId)), ...out];
    return out;
  },

  async submitApproval(req): Promise<Approval> {
    await latency();
    const now = Date.now();
    if (req.decision === "request") {
      const di = find(req.incidentId);
      const strat = strategiesFor(di, now).find((s) => s.id === req.strategyId);
      if (!strat) throw new ApiError("Strategy not found for this incident.", 404);
      if (strat.safety.status === "blocked") throw new ApiError(`Blocked by safety policy. ${strat.safety.reason}`, 409);
      const existing = di.approvals.find((a) => a.strategyId === req.strategyId && !["rejected", "expired", "cancelled", "failed"].includes(a.status));
      if (existing) return existing;
      const a: Approval = { id: nid("APR"), incidentId: di.id, strategyId: req.strategyId, status: "pending", requestedAt: now, decidedAt: null, decidedBy: null };
      di.approvals.push(a);
      return a;
    }
    for (const di of store.incidents) {
      const a = di.approvals.find((x) => x.id === req.approvalId);
      if (a) {
        if (a.status !== "pending") throw new ApiError(`Approval is already ${a.status}.`, 409);
        a.status = req.decision === "approve" ? "approved" : req.decision === "cancel" ? "cancelled" : "rejected";
        a.decidedAt = now;
        a.decidedBy = "Demo operator";
        if (req.decision !== "cancel") a.note = req.note;
        return a;
      }
    }
    throw new ApiError("Approval not found.", 404);
  },

  async executeRecovery({ incidentId, strategyId, approvalId }): Promise<Execution> {
    await latency();
    const di = find(incidentId);
    const now = Date.now();
    const strat = strategiesFor(di, now).find((s) => s.id === strategyId);
    if (!strat) throw new ApiError("Strategy not found.", 404);
    if (strat.safety.status === "blocked") throw new ApiError(`Blocked by safety policy. ${strat.safety.reason}`, 409);
    const approval = di.approvals.find((a) => a.id === approvalId);
    if (!approval || approval.strategyId !== strategyId || approval.status !== "approved") {
      throw new ApiError("Execution refused: an approved backend approval for this strategy is required.", 403);
    }
    if (di.execution) throw new ApiError("A recovery is already running or completed for this incident.", 409);
    di.execution = { id: nid("EXE"), incidentId, strategyId, approvalId, startedAt: now, status: "executing", completedAt: null };
    return di.execution;
  },

  async getReport(id, range) {
    await latency();
    return buildDemoReport(id, range, Date.now());
  },

  async listMemory() {
    await latency();
    return memoryRecords(Date.now());
  },

  async getSimilar(id) {
    await latency();
    const now = Date.now();
    const pool = memoryRecords(now);
    const di = store.incidents.find((i) => i.id === id);
    if (di) {
      const sc = scenarioOf(di);
      return similarTo({ title: sc.title, rootCause: sc.hypotheses[0]?.title ?? "", services: sc.affectedServices, tags: sc.id === "pool-exhaustion" ? ["pool-exhaustion", "config-change", "batch"] : ["payment", "abstention", "telemetry-gap"] }, pool, id);
    }
    const rec = pool.find((r) => r.id === id);
    if (!rec) throw new ApiError("Incident not found", 404);
    return similarTo({ title: rec.title, rootCause: rec.rootCause, services: rec.affectedServices, tags: rec.tags }, pool, id);
  },

  async getAudit() {
    throw new ApiError("The audit trail is recorded by the OpsPilot backend. The demo provider keeps none.", 501);
  },

  async getIncidentReport() {
    throw new ApiError("Structured incident reports are produced by the OpsPilot backend. The demo provider does not generate them.", 501);
  },

  async ping() {
    await sleep(120);
    return { ok: true as const, version: "demo-provider" };
  },
};

