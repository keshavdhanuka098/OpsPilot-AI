import type {
  ActivityItem,
  AgentRun,
  AgentStatus,
  Approval,
  DependencyGraph,
  EvidenceBundle,
  Execution,
  Incident,
  IncidentStatus,
  InvestigationEvent,
  MetricSeries,
  NodeState,
  RecoveryStrategy,
  Service,
  ServiceId,
  ServiceMetrics,
  SimulationResult,
} from "../../types";
import { AGENT_BY_ID, AGENTS, ALL_HEALTHY, EDGES, SERVICE_CATALOG, SERVICE_ORDER, hashString, prng } from "./catalog";
import { SCENARIOS, type ScenarioDef, type StepDef } from "./scenarios";

/** Compressed wall-clock seconds a demo recovery takes to play out. Labelled as compressed in the UI. */
export const DEMO_EXECUTION_SEC = 24;
const REPORTER_SEC = 6;

export type DemoIncident = {
  id: string;
  scenarioId: string;
  startedAt: number;
  approvals: Approval[];
  simulations: SimulationResult[];
  execution: Execution | null;
};

export const scenarioOf = (di: DemoIncident): ScenarioDef => {
  const s = SCENARIOS[di.scenarioId];
  if (!s) throw new Error(`Unknown scenario ${di.scenarioId}`);
  return s;
};

const elapsedSec = (di: DemoIncident, now: number) => Math.max(0, (now - di.startedAt) / 1000);

export const executionDone = (di: DemoIncident, now: number) =>
  !!di.execution && now - di.execution.startedAt >= DEMO_EXECUTION_SEC * 1000;

export function incidentStatus(di: DemoIncident, now: number): IncidentStatus {
  const sc = scenarioOf(di);
  if (di.execution) return executionDone(di, now) ? "resolved" : "executing";
  const t = elapsedSec(di, now);
  if (sc.expectsAbstention) return t >= 45 ? "abstained" : "investigating";
  return t >= sc.strategiesReadySec ? "awaiting_approval" : "investigating";
}

export function deriveIncident(di: DemoIncident, now: number): Incident {
  const sc = scenarioOf(di);
  const status = incidentStatus(di, now);
  return {
    id: di.id,
    title: sc.title,
    severity: sc.severity,
    status,
    summary: sc.summary,
    scenarioId: sc.id,
    affectedServices: sc.affectedServices,
    rootCauseId: sc.rootCauseId,
    detectedAt: di.startedAt,
    resolvedAt: status === "resolved" && di.execution ? di.execution.startedAt + DEMO_EXECUTION_SEC * 1000 : null,
    abstained: sc.expectsAbstention,
  };
}

/* ---------------------------------- graph ---------------------------------- */

const DEPTH: Record<ServiceId, number> = {
  "inventory-sync": 0,
  "payment-gateway": 0,
  "database-pool": 1,
  "inventory-api": 2,
  "order-service": 3,
  checkout: 4,
};

const lerp = (a: number | null, b: number | null, k: number) =>
  a == null || b == null ? null : Math.round((a + (b - a) * k) * 10) / 10;

function metricsFor(sid: ServiceId, state: NodeState, sc: ScenarioDef): ServiceMetrics {
  const healthy = SERVICE_CATALOG[sid].healthy;
  if (state === "unknown") return { latencyMs: null, errorRate: null, utilization: null };
  if (state === "healthy") return healthy;
  const bad = sc.metrics[sid];
  if (state === sc.states[sid] && bad.latencyMs != null) return bad;
  const k = state === "degraded" ? 0.45 : 0.9;
  const target = bad.latencyMs != null ? bad : healthy;
  return {
    latencyMs: lerp(healthy.latencyMs, target.latencyMs, k),
    errorRate: lerp(healthy.errorRate, target.errorRate, k),
    utilization: lerp(healthy.utilization, target.utilization, k),
  };
}

export function statesAt(di: DemoIncident, now: number): Record<ServiceId, NodeState> {
  const sc = scenarioOf(di);
  if (!di.execution) return { ...sc.states };
  const strategy = sc.strategies.find((s) => s.id === di.execution!.strategyId);
  if (!strategy) return { ...sc.states };
  const e = (now - di.execution.startedAt) / 1000;
  const out = { ...sc.states };
  for (const sid of SERVICE_ORDER) {
    if (e >= (DEPTH[sid] * DEMO_EXECUTION_SEC) / 5) out[sid] = strategy.afterStates[sid];
  }
  return out;
}

export function buildServices(states: Record<ServiceId, NodeState>, sc: ScenarioDef | null, now: number): Service[] {
  return SERVICE_ORDER.map((sid) => {
    const cat = SERVICE_CATALOG[sid];
    const state = states[sid];
    const stale = sc?.staleTelemetry.includes(sid) ?? false;
    return {
      id: sid,
      name: cat.name,
      kind: cat.kind,
      owner: cat.owner,
      state,
      metrics: sc ? metricsFor(sid, state, sc) : cat.healthy,
      lastTelemetryAt: stale || state === "unknown" ? now - 24 * 60_000 : now - 4_000,
      note: sc?.notes[sid],
    };
  });
}

export function incidentGraph(di: DemoIncident, now: number): DependencyGraph {
  const sc = scenarioOf(di);
  const states = statesAt(di, now);
  const after = di.execution ? sc.strategies.find((s) => s.id === di.execution!.strategyId)?.afterStates : undefined;
  return {
    incidentId: di.id,
    services: buildServices(states, sc, now),
    edges: EDGES,
    rootCauseId: sc.rootCauseId,
    affectedIds: sc.affectedServices,
    frames: sc.frames,
    recovery: di.execution && after ? { startedAt: di.execution.startedAt, afterStates: after, compressedSec: DEMO_EXECUTION_SEC } : undefined,
  };
}

const RANK: Record<NodeState, number> = { healthy: 0, unknown: 1, degraded: 2, critical: 3 };

/** Estate view: worst state per service across all unresolved incidents. */
export function estateGraph(all: DemoIncident[], now: number): DependencyGraph {
  const open = all.filter((d) => incidentStatus(d, now) !== "resolved");
  if (open.length === 0) {
    return { incidentId: null, services: buildServices({ ...ALL_HEALTHY }, null, now), edges: EDGES, rootCauseId: null, affectedIds: [], frames: [] };
  }
  const graphs = open.map((d) => incidentGraph(d, now));
  const services = SERVICE_ORDER.map((sid) => {
    const candidates = graphs.map((g) => g.services.find((s) => s.id === sid)!);
    return candidates.reduce((worst, c) => (RANK[c.state] > RANK[worst.state] ? c : worst));
  });
  const focus = graphs[graphs.length - 1]!;
  return {
    incidentId: focus.incidentId,
    services,
    edges: EDGES,
    rootCauseId: focus.rootCauseId,
    affectedIds: [...new Set(graphs.flatMap((g) => g.affectedIds))],
    frames: focus.frames,
    recovery: focus.recovery,
  };
}

/* --------------------------------- workflow --------------------------------- */

function stepRun(di: DemoIncident, step: StepDef, now: number, sc: ScenarioDef): AgentRun {
  const meta = AGENT_BY_ID[step.agentId];
  const t = elapsedSec(di, now);
  const base = {
    agentId: step.agentId,
    name: meta.name,
    role: meta.role,
    toolsCalled: [] as AgentRun["toolsCalled"],
    errors: [] as AgentRun["errors"],
    trace: [] as AgentRun["trace"],
    retryCount: 0,
  };
  const abs = (s: number) => di.startedAt + s * 1000;
  const idle = (status: AgentStatus, task = step.task, note = step.idleNote): AgentRun => ({
    ...base, status, task, startedAt: null, completedAt: null,
    input: "—", output: note ?? "—",
  });

  // --- timed steps
  if (step.mode === "timed") {
    if (t < step.startSec) return idle("queued", step.task, "Waiting for upstream agents.");
    const done = t >= step.endSec;
    const running = !done;
    const frac = Math.min(1, (t - step.startSec) / (step.endSec - step.startSec));
    const status: AgentStatus = running ? "running" : step.finalStatus === "failed" ? "failed" : "completed";
    const tools = step.tools.filter((x) => x.atSec <= t).map((x, i) => ({
      id: `${di.id}-${step.agentId}-t${i}`, name: x.name, args: x.args, status: x.status,
      durationMs: x.durationMs, at: abs(x.atSec), result: x.result,
    }));
    const errors = step.errors.filter((x) => x.atSec <= t).map((x) => ({ at: abs(x.atSec), message: x.message, recovered: x.recovered }));
    const trace = step.trace.filter((x) => x.atSec <= t).map((x) => ({ at: abs(x.atSec), message: x.message, kind: x.kind }));
    return {
      ...base, status, task: step.task,
      startedAt: abs(step.startSec),
      completedAt: done ? abs(step.endSec) : null,
      toolsCalled: tools, errors, trace,
      retryCount: Math.round(step.retries * (done ? 1 : frac)),
      input: step.input,
      output: running ? "In progress…" : step.output,
    };
  }

  if (step.mode === "never") return idle("idle");

  if (step.mode === "on-demand") {
    if (di.simulations.length === 0) {
      return idle(t < sc.strategiesReadySec ? "queued" : "idle", step.task, t < sc.strategiesReadySec ? "Waiting for strategies." : step.idleNote);
    }
    const sims = [...di.simulations].sort((a, b) => a.ranAt - b.ranAt);
    const first = sims[0]!;
    const last = sims[sims.length - 1]!;
    return {
      ...base, status: "completed", task: step.task,
      startedAt: first.ranAt, completedAt: last.ranAt + last.durationMs,
      toolsCalled: sims.map((s) => ({
        id: s.id, name: "run_simulation", args: `strategy=${s.strategyId}`, status: "ok" as const,
        durationMs: s.durationMs, at: s.ranAt,
        result: `recovery ≈ ${s.predictedRecoveryMin} min, residual blast ${s.residualBlastPct}%`,
      })),
      input: JSON.stringify({ strategies: sims.map((s) => s.strategyId) }),
      output: `${sims.length} simulation${sims.length > 1 ? "s" : ""} completed. Nothing was changed.`,
      trace: sims.map((s) => ({ at: s.ranAt, message: `Simulated ${s.strategyId}: model confidence ${Math.round(s.modelConfidence * 100)}%.`, kind: "info" as const })),
    };
  }

  if (step.mode === "approval") {
    if (sc.strategies.length === 0) return idle("idle");
    if (t < step.startSec) return idle("queued", step.task, "Waiting for strategies.");
    const ex = di.execution;
    const strategy = ex ? sc.strategies.find((s) => s.id === ex.strategyId) : undefined;
    if (!ex || !strategy) {
      const approved = di.approvals.find((a) => a.status === "approved");
      const pending = di.approvals.find((a) => a.status === "pending");
      return {
        ...base, status: "awaiting_approval",
        task: approved ? "Approved — awaiting operator confirmation to execute" : pending ? "Awaiting human approval decision" : "Awaiting a human approval request",
        startedAt: null, completedAt: null,
        input: approved ? JSON.stringify({ approvalId: approved.id, strategyId: approved.strategyId }) : "—",
        output: "Will not act without an approved request from the backend.",
        trace: di.approvals.map((a) => ({ at: a.requestedAt, message: `Approval ${a.id} ${a.status}.`, kind: "decision" as const })),
      };
    }
    const e = (now - ex.startedAt) / 1000;
    const done = e >= DEMO_EXECUTION_SEC;
    const doneSteps = Math.min(strategy.steps.length, Math.ceil((e / DEMO_EXECUTION_SEC) * strategy.steps.length));
    return {
      ...base, status: done ? "completed" : "running",
      task: `Execute “${strategy.name}”`,
      startedAt: ex.startedAt, completedAt: done ? ex.startedAt + DEMO_EXECUTION_SEC * 1000 : null,
      toolsCalled: strategy.steps.slice(0, done ? strategy.steps.length : doneSteps).map((s, i) => ({
        id: `${ex.id}-s${i}`, name: "apply_step", args: s, status: "ok" as const, durationMs: 1200,
        at: ex.startedAt + ((i + 1) / strategy.steps.length) * DEMO_EXECUTION_SEC * 1000, result: "applied (simulated)",
      })),
      input: JSON.stringify({ approvalId: ex.approvalId, strategyId: ex.strategyId }),
      output: done ? `Applied ${strategy.steps.length} steps in the demo provider. No real infrastructure was changed.` : "In progress…",
      trace: [{ at: ex.startedAt, message: `Executing with approval ${ex.approvalId}.`, kind: "decision" as const }],
    };
  }

  // after-execution
  const ex = di.execution;
  if (!ex) return idle(sc.strategies.length ? "queued" : "idle", step.task, "Runs after execution completes.");
  const doneAt = ex.startedAt + DEMO_EXECUTION_SEC * 1000;
  if (now < doneAt) return idle("queued", step.task, "Runs after execution completes.");
  const r = (now - doneAt) / 1000;
  const done = r >= REPORTER_SEC;
  return {
    ...base, status: done ? "completed" : "running", task: step.task,
    startedAt: doneAt, completedAt: done ? doneAt + REPORTER_SEC * 1000 : null,
    toolsCalled: done ? [{ id: `${di.id}-rep`, name: "write_report", args: "type=post-incident", status: "ok" as const, durationMs: 1400, at: doneAt + 3000, result: "record stored in Incident Memory" }] : [],
    input: JSON.stringify({ incident: di.id, outcome: "resolved" }),
    output: done ? "Post-incident record written to Incident Memory." : "In progress…",
    trace: done ? [{ at: doneAt + 5000, message: "Stored record and lessons in Incident Memory.", kind: "info" as const }] : [],
  };
}

export function deriveRuns(di: DemoIncident, now: number): AgentRun[] {
  const sc = scenarioOf(di);
  return AGENTS.map((a) => {
    const step = sc.steps.find((s) => s.agentId === a.id);
    if (!step) throw new Error(`No step for ${a.id}`);
    return stepRun(di, step, now, sc);
  });
}

export function activeAgentCount(runs: AgentRun[]) {
  return runs.filter((r) => r.status === "running" || r.status === "awaiting_approval" || r.status === "queued").length;
}

/* ---------------------------------- strategies ----------------------------- */

export function strategiesFor(di: DemoIncident, now: number): RecoveryStrategy[] {
  const sc = scenarioOf(di);
  return elapsedSec(di, now) >= sc.strategiesReadySec ? sc.strategies : [];
}

/* ---------------------------------- evidence ------------------------------- */

function buildSeries(di: DemoIncident, sc: ScenarioDef): MetricSeries[] {
  return sc.series.map((d) => {
    const r = prng(hashString(di.id + d.id));
    const points = Array.from({ length: 31 }, (_, i) => {
      const k = Math.min(1, Math.max(0, (i - d.riseMinute) / Math.max(0.0001, d.riseSpan)));
      const eased = k * k * (3 - 2 * k);
      const v = d.base + (d.peak - d.base) * eased + (r() - 0.5) * 2 * d.noise;
      return { t: di.startedAt - (30 - i) * 60_000, v: Math.max(0, Math.round(v * 10) / 10) };
    });
    return { id: d.id, label: d.label, service: d.service, unit: d.unit, threshold: d.threshold, points, stance: d.stance };
  });
}

export function buildEvidence(di: DemoIncident, now: number): EvidenceBundle {
  const sc = scenarioOf(di);
  const runs = deriveRuns(di, now);
  const timeline: InvestigationEvent[] = [];
  for (const run of runs) {
    run.trace.forEach((tr, i) => timeline.push({ id: `${run.agentId}-tr${i}`, ts: tr.at, agentId: run.agentId, kind: tr.kind === "error" ? "warning" : tr.kind === "decision" ? "decision" : "info", message: tr.message }));
    run.toolsCalled.forEach((tc) => timeline.push({ id: tc.id + "-tl", ts: tc.at, agentId: run.agentId, kind: tc.status === "ok" ? "tool" : "warning", message: `${tc.name}(${tc.args}) → ${tc.result}` }));
  }
  timeline.sort((a, b) => a.ts - b.ts);
  const t = elapsedSec(di, now);
  const showAnalysis = t >= (sc.expectsAbstention ? 40 : 34);
  return {
    incidentId: di.id,
    logs: sc.logs.map((l, i) => ({ id: `${di.id}-l${i}`, ts: di.startedAt + l.offsetSec * 1000, level: l.level, service: l.service, message: l.message })),
    metrics: buildSeries(di, sc),
    evidence: sc.evidence,
    hypotheses: showAnalysis ? sc.hypotheses : [],
    confidence: showAnalysis ? sc.confidence : { overall: 0, threshold: sc.confidence.threshold, decision: "abstain", explanation: "Confidence Engine has not scored the hypotheses yet.", factors: [] },
    timeline,
  };
}

/* ---------------------------------- feeds ---------------------------------- */

export function buildActivity(all: DemoIncident[], now: number): ActivityItem[] {
  const out: ActivityItem[] = [];
  for (const di of all) {
    const sc = scenarioOf(di);
    out.push({ id: `${di.id}-det`, ts: di.startedAt, incidentId: di.id, tone: sc.severity === "critical" ? "critical" : "warning", message: `${di.id} detected: ${sc.title}` });
    for (const run of deriveRuns(di, now)) {
      if (run.status === "completed" || run.status === "failed") {
        out.push({ id: `${di.id}-${run.agentId}-done`, ts: run.completedAt ?? now, incidentId: di.id, tone: run.status === "failed" ? "warning" : "info", message: `${run.name} ${run.status === "failed" ? "failed" : "completed"}: ${run.output.split(".")[0]}` });
      }
    }
    const status = incidentStatus(di, now);
    if (status === "abstained") out.push({ id: `${di.id}-abs`, ts: di.startedAt + 45_000, incidentId: di.id, tone: "warning", message: `${di.id}: AI abstained — confidence below threshold` });
    if (status === "awaiting_approval") out.push({ id: `${di.id}-await`, ts: di.startedAt + 50_000, incidentId: di.id, tone: "warning", message: `${di.id}: recovery awaiting human approval` });
    for (const a of di.approvals) {
      out.push({ id: a.id + "-req", ts: a.requestedAt, incidentId: di.id, tone: "info", message: `Approval ${a.id} requested for ${a.strategyId}` });
      if (a.decidedAt) out.push({ id: a.id + "-dec", ts: a.decidedAt, incidentId: di.id, tone: a.status === "approved" ? "success" : "warning", message: `Approval ${a.id} ${a.status} by ${a.decidedBy}` });
    }
    if (di.execution) out.push({ id: di.execution.id, ts: di.execution.startedAt, incidentId: di.id, tone: "info", message: `${di.id}: recovery execution started (demo provider)` });
    if (status === "resolved" && di.execution) out.push({ id: di.id + "-res", ts: di.execution.startedAt + DEMO_EXECUTION_SEC * 1000, incidentId: di.id, tone: "success", message: `${di.id} resolved` });
  }
  return out.filter((x) => x.ts <= now).sort((a, b) => b.ts - a.ts);
}
