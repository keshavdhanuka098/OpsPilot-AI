import type {
  AgentId,
  ConfidenceAnalysis,
  EvidenceItem,
  Hypothesis,
  NodeState,
  PropagationFrame,
  RecoveryStrategy,
  ServiceId,
  ServiceMetrics,
  Severity,
} from "../../types";
import { ALL_HEALTHY } from "./catalog";

export type ToolDef = {
  atSec: number;
  name: string;
  args: string;
  status: "ok" | "error" | "retrying";
  durationMs: number;
  result: string;
};

export type StepDef = {
  agentId: AgentId;
  task: string;
  startSec: number;
  endSec: number;
  /** "timed" runs on the clock; "never" stays idle; "on-demand" and "approval" are driven by operator state. */
  mode: "timed" | "never" | "on-demand" | "approval" | "after-execution";
  finalStatus: "completed" | "failed";
  input: string;
  output: string;
  idleNote?: string;
  tools: ToolDef[];
  errors: { atSec: number; message: string; recovered: boolean }[];
  retries: number;
  trace: { atSec: number; message: string; kind: "info" | "tool" | "error" | "decision" }[];
};

export type LogDef = { offsetSec: number; level: "INFO" | "WARN" | "ERROR"; service: ServiceId; message: string };

export type SeriesDef = {
  id: string;
  label: string;
  service: ServiceId;
  unit: string;
  threshold?: number;
  stance: "supporting" | "contradicting" | "neutral";
  base: number;
  peak: number;
  riseMinute: number; // minutes into a 30-minute window
  riseSpan: number;
  noise: number;
};

export type ScenarioDef = {
  id: string;
  title: string;
  description: string;
  expectsAbstention: boolean;
  severity: Severity;
  summary: string;
  rootCauseId: ServiceId | null;
  affectedServices: ServiceId[];
  states: Record<ServiceId, NodeState>;
  metrics: Record<ServiceId, ServiceMetrics>;
  notes: Partial<Record<ServiceId, string>>;
  staleTelemetry: ServiceId[];
  frames: PropagationFrame[];
  logs: LogDef[];
  series: SeriesDef[];
  evidence: EvidenceItem[];
  hypotheses: Hypothesis[];
  confidence: ConfidenceAnalysis;
  strategies: RecoveryStrategy[];
  strategiesReadySec: number;
  steps: StepDef[];
  /** Sim trajectory shape per strategy: [floor, rebound?] */
  trajectories: Record<string, { floor: number; rebound?: number; risks: string[]; assumptions: string[]; confidence: number }>;
};

const m = (latencyMs: number | null, errorRate: number | null, utilization: number | null): ServiceMetrics => ({
  latencyMs,
  errorRate,
  utilization,
});

const idleStep = (agentId: AgentId, task: string, idleNote: string, mode: StepDef["mode"] = "never"): StepDef => ({
  agentId,
  task,
  startSec: 0,
  endSec: 0,
  mode,
  finalStatus: "completed",
  input: "—",
  output: "—",
  idleNote,
  tools: [],
  errors: [],
  retries: 0,
  trace: [],
});

/* ============================================================================
   Scenario A — Database pool exhaustion driven by Inventory Sync (confident)
   ============================================================================ */

const poolExhaustion: ScenarioDef = {
  id: "pool-exhaustion",
  title: "Checkout failures from database pool exhaustion",
  description:
    "A configuration change raises Inventory Sync concurrency, exhausts the shared pool and cascades into Checkout. Evidence is strong; the agents proceed to recovery planning.",
  expectsAbstention: false,
  severity: "critical",
  summary:
    "Checkout error rate rose from 0.2% to 14.2%. Order Service and Inventory API are starved of database connections held by Inventory Sync workers.",
  rootCauseId: "inventory-sync",
  affectedServices: ["inventory-sync", "database-pool", "inventory-api", "order-service", "checkout"],
  states: {
    "inventory-sync": "critical",
    "database-pool": "critical",
    "inventory-api": "degraded",
    "order-service": "degraded",
    "payment-gateway": "healthy",
    checkout: "critical",
  },
  metrics: {
    "inventory-sync": m(4200, 2.1, 91),
    "database-pool": m(1850, 7.4, 98),
    "inventory-api": m(1320, 5.2, 64),
    "order-service": m(940, 6.8, 71),
    "payment-gateway": m(180, 0.3, 33),
    checkout: m(2650, 14.2, 58),
  },
  notes: {
    "inventory-sync": "Worker concurrency raised 4 → 32 by config revision 8f31c2.",
    "database-pool": "98 of 100 connections active; 41 callers waiting.",
  },
  staleTelemetry: [],
  frames: [
    { atSec: 0, label: "Baseline: all services nominal", states: { ...ALL_HEALTHY } },
    { atSec: 1, label: "Config change raises Inventory Sync concurrency 4 → 32", states: { "inventory-sync": "degraded" } },
    { atSec: 2, label: "Sync workers saturate the Database Pool", states: { "inventory-sync": "critical", "database-pool": "degraded" } },
    { atSec: 3, label: "Pool exhausted — callers queue and time out", states: { "database-pool": "critical" } },
    { atSec: 4, label: "Inventory API and Order Service starve", states: { "inventory-api": "degraded", "order-service": "degraded" } },
    { atSec: 5, label: "Checkout fails on order placement", states: { checkout: "critical" } },
  ],
  logs: [
    { offsetSec: -660, level: "WARN", service: "inventory-sync", message: "worker pool resized: workers=32 (was 4) — config rev 8f31c2" },
    { offsetSec: -540, level: "INFO", service: "inventory-sync", message: "batch sku-reconcile started shards=64 concurrency=32" },
    { offsetSec: -420, level: "WARN", service: "database-pool", message: "acquire wait 1.2s active=88/100 waiting=17" },
    { offsetSec: -360, level: "WARN", service: "inventory-api", message: "reservation lookup slow p99=1.3s" },
    { offsetSec: -300, level: "ERROR", service: "database-pool", message: "timeout acquiring connection after 3000ms caller=order-service" },
    { offsetSec: -270, level: "ERROR", service: "order-service", message: "OrderRepository.insert failed: PoolTimeout" },
    { offsetSec: -240, level: "ERROR", service: "database-pool", message: "pool saturated active=98/100 waiting=41" },
    { offsetSec: -180, level: "ERROR", service: "checkout", message: "POST /checkout 504 upstream=order-service" },
    { offsetSec: -120, level: "WARN", service: "inventory-sync", message: "shard 51 retry 2/5: connection acquire timeout" },
    { offsetSec: -60, level: "INFO", service: "payment-gateway", message: "authorisations nominal p99=180ms" },
    { offsetSec: -20, level: "ERROR", service: "checkout", message: "error rate 14.2% exceeds SLO threshold 2.0%" },
  ],
  series: [
    { id: "pool-util", label: "Database Pool — active connections", service: "database-pool", unit: "%", threshold: 90, stance: "supporting", base: 46, peak: 98, riseMinute: 21, riseSpan: 4, noise: 2 },
    { id: "sync-workers", label: "Inventory Sync — busy workers", service: "inventory-sync", unit: "%", stance: "supporting", base: 36, peak: 91, riseMinute: 19, riseSpan: 2, noise: 2 },
    { id: "checkout-err", label: "Checkout — error rate", service: "checkout", unit: "%", threshold: 2, stance: "supporting", base: 0.2, peak: 14.2, riseMinute: 26, riseSpan: 4, noise: 0.3 },
    { id: "order-p99", label: "Order Service — p99 latency", service: "order-service", unit: "ms", threshold: 800, stance: "supporting", base: 140, peak: 940, riseMinute: 23, riseSpan: 5, noise: 25 },
    { id: "pay-p99", label: "Payment Gateway — p99 latency", service: "payment-gateway", unit: "ms", threshold: 400, stance: "contradicting", base: 175, peak: 182, riseMinute: 30, riseSpan: 1, noise: 6 },
  ],
  evidence: [
    { id: "ev-1", kind: "change", stance: "supporting", title: "Worker concurrency raised 4 → 32", detail: "Config revision 8f31c2 changed INVENTORY_SYNC_WORKERS eleven minutes before detection.", service: "inventory-sync", weight: 0.9, hypothesisIds: ["h1"] },
    { id: "ev-2", kind: "metric", stance: "supporting", title: "Pool utilisation rose 46% → 98% within 90 seconds of the sync batch starting", detail: "Saturation begins at the first large shard and holds until detection.", service: "database-pool", weight: 0.85, hypothesisIds: ["h1"] },
    { id: "ev-3", kind: "trace", stance: "supporting", title: "63% of held connections are tagged app=inventory-sync", detail: "Sampled connection owners at saturation. Order Service holds 22; Inventory API holds 9.", service: "database-pool", weight: 0.8, hypothesisIds: ["h1"] },
    { id: "ev-4", kind: "log", stance: "supporting", title: "Timeouts originate from pool acquisition, not from queries", detail: "Callers log PoolTimeout; no slow-query warnings from the database during the window.", service: "order-service", weight: 0.7, hypothesisIds: ["h1"] },
    { id: "ev-5", kind: "metric", stance: "supporting", title: "Checkout errors lag pool saturation by about three minutes", detail: "Ordering is consistent with downstream propagation, not an independent fault.", service: "checkout", weight: 0.6, hypothesisIds: ["h1"] },
    { id: "ev-6", kind: "metric", stance: "contradicting", title: "Payment Gateway latency is flat", detail: "p99 stayed at 175–182 ms. Rules out upstream payment back-pressure.", service: "payment-gateway", weight: 0.75, hypothesisIds: ["h3"] },
    { id: "ev-7", kind: "change", stance: "contradicting", title: "No Order Service deploy in the last 24 hours", detail: "A regression or leak introduced by a release is unlikely.", service: "order-service", weight: 0.55, hypothesisIds: ["h2"] },
    { id: "ev-8", kind: "metric", stance: "contradicting", title: "Order Service connection count is also elevated", detail: "22 connections held. Consistent with pool starvation, but a leak would look similar. Weakly contradicts the leading hypothesis.", service: "order-service", weight: 0.3, hypothesisIds: ["h1"] },
    { id: "ev-9", kind: "metric", stance: "contradicting", title: "Database CPU at 41%", detail: "The database itself is not under-provisioned.", service: "database-pool", weight: 0.5, hypothesisIds: ["h4"] },
    { id: "ev-10", kind: "telemetry", stance: "missing", title: "No pg_stat_activity snapshot at saturation", detail: "Query-level breakdown was not captured, so connection holders are inferred from tags.", service: "database-pool", weight: 0.25, hypothesisIds: ["h1"] },
    { id: "ev-11", kind: "log", stance: "missing", title: "Sync logs for shards 48–63 unavailable", detail: "Log shipping lag of 9 minutes for the last 16 shards.", service: "inventory-sync", weight: 0.2, hypothesisIds: ["h1"] },
  ],
  hypotheses: [
    { id: "h1", title: "Inventory Sync concurrency exhausted the database pool", description: "Raising workers from 4 to 32 let the batch hold most connections, starving Order Service and Inventory API.", confidence: 0.87, status: "leading", explanation: ["A configuration change precedes saturation by minutes.", "Connection ownership matches the sync workload.", "Failures propagate along the dependency graph in the expected order."] },
    { id: "h2", title: "Order Service connection leak", description: "A leak in Order Service holds connections open until the pool is exhausted.", confidence: 0.08, status: "plausible", explanation: ["Elevated connection count is compatible with a leak.", "No recent deploy and a clear alternative holder reduce likelihood."] },
    { id: "h3", title: "Payment Gateway back-pressure", description: "Slow authorisations hold Checkout requests and Order Service threads.", confidence: 0.03, status: "ruled_out", explanation: ["Payment latency and error rate are flat throughout."] },
    { id: "h4", title: "Database under-provisioned", description: "The database cannot serve normal load.", confidence: 0.02, status: "ruled_out", explanation: ["CPU 41% and no slow-query warnings."] },
  ],
  confidence: {
    overall: 0.87,
    threshold: 0.6,
    decision: "proceed",
    explanation:
      "Independent signals from a change record, metrics, traces and logs agree on one mechanism, and the strongest alternatives are contradicted. Two missing artefacts lower confidence slightly but do not block action.",
    factors: [
      { label: "Prior (base rate for pool-exhaustion incidents)", delta: 0.15, note: "Similar to INC-1873 in memory." },
      { label: "Evidence agreement", delta: 0.34, note: "Five supporting items; none rule the hypothesis out." },
      { label: "Temporal correlation", delta: 0.21, note: "Change → saturation → downstream errors in order." },
      { label: "Causal mechanism plausibility", delta: 0.17, note: "Known failure pattern; mechanism is directly observable." },
      { label: "Source diversity", delta: 0.1, note: "Change record, metrics, traces and logs." },
      { label: "Contradicting evidence", delta: -0.06, note: "Elevated Order Service connection count." },
      { label: "Missing evidence", delta: -0.04, note: "No query-level snapshot; partial sync logs." },
    ],
  },
  strategiesReadySec: 50,
  strategies: [
    {
      id: "throttle-sync",
      name: "Throttle Inventory Sync",
      action: "Roll back INVENTORY_SYNC_WORKERS to 4 and drain in-flight shards gracefully.",
      summary: "Removes the cause. Pool pressure releases as shards finish; the sync backlog catches up afterwards.",
      steps: ["Revert config revision 8f31c2", "Pause new shard assignment", "Drain in-flight shards (max 90 s)", "Resume at concurrency 4"],
      remainingBlastPct: 15,
      remainingBlastServices: ["inventory-sync"],
      businessImpact: { level: "low", score: 18, note: "Inventory freshness lags by several minutes. Checkout recovers." },
      operationalRisk: { level: "low", score: 15, note: "Config revert is a well-trodden path used in INC-1873." },
      estRecoveryMin: 6,
      reversibility: "full",
      rollbackAvailable: true,
      rollbackNote: "Re-apply revision 8f31c2 from the change log.",
      recommended: true,
      safety: { status: "approval_required", reason: "Changes live configuration." },
      afterStates: { "inventory-sync": "degraded", "database-pool": "healthy", "inventory-api": "healthy", "order-service": "healthy", "payment-gateway": "healthy", checkout: "healthy" },
    },
    {
      id: "scale-pool",
      name: "Scale pool and restart sync",
      action: "Raise pool size 100 → 200 and restart Inventory Sync workers.",
      summary: "Adds headroom but leaves the cause in place. Requires rolling restarts of dependants.",
      steps: ["Raise pool maximum to 200", "Rolling restart of Order Service pods", "Restart Inventory Sync workers", "Observe connection ownership"],
      remainingBlastPct: 38,
      remainingBlastServices: ["database-pool", "inventory-api"],
      businessImpact: { level: "medium", score: 42, note: "Brief elevated latency during rolling restarts." },
      operationalRisk: { level: "medium", score: 52, note: "Database max_connections headroom becomes the new constraint." },
      estRecoveryMin: 12,
      reversibility: "partial",
      rollbackAvailable: true,
      rollbackNote: "Pool size can be reduced; connection resets cannot be undone.",
      recommended: false,
      safety: { status: "approval_required", reason: "Restarts production workloads." },
      afterStates: { "inventory-sync": "healthy", "database-pool": "degraded", "inventory-api": "degraded", "order-service": "healthy", "payment-gateway": "healthy", checkout: "healthy" },
    },
    {
      id: "failover-replica",
      name: "Fail over to read replica and isolate sync",
      action: "Route reads to the replica and suspend Inventory Sync.",
      summary: "Contains the blast radius quickly but introduces replication-lag risk and cannot be rolled back cleanly.",
      steps: ["Suspend Inventory Sync", "Promote read routing to replica", "Validate replication lag", "Re-enable writes"],
      remainingBlastPct: 52,
      remainingBlastServices: ["inventory-sync", "database-pool", "order-service", "checkout"],
      businessImpact: { level: "medium", score: 58, note: "Stale reads raise oversell risk for low-stock SKUs." },
      operationalRisk: { level: "high", score: 74, note: "Failover under load; replication lag is unmeasured." },
      estRecoveryMin: 18,
      reversibility: "partial",
      rollbackAvailable: false,
      rollbackNote: "Failing back requires a maintenance window.",
      recommended: false,
      safety: { status: "approval_required", reason: "Failover affects data consistency." },
      afterStates: { "inventory-sync": "degraded", "database-pool": "degraded", "inventory-api": "healthy", "order-service": "degraded", "payment-gateway": "healthy", checkout: "degraded" },
    },
    {
      id: "restart-order",
      name: "Restart Order Service pods",
      action: "Restart all Order Service pods to release connections.",
      summary: "Treats the symptom. Connections are reclaimed by Inventory Sync within minutes and in-flight orders are dropped.",
      steps: ["Restart all Order Service pods"],
      remainingBlastPct: 85,
      remainingBlastServices: ["inventory-sync", "database-pool", "inventory-api", "order-service", "checkout"],
      businessImpact: { level: "high", score: 81, note: "In-flight orders are lost; checkout remains degraded." },
      operationalRisk: { level: "medium", score: 46, note: "Restart storm can worsen pool contention." },
      estRecoveryMin: 4,
      reversibility: "none",
      rollbackAvailable: false,
      rollbackNote: "Dropped orders cannot be restored.",
      recommended: false,
      safety: { status: "blocked", reason: "Blocked by safety policy: does not address the root cause and drops in-flight orders." },
      afterStates: { "inventory-sync": "critical", "database-pool": "critical", "inventory-api": "degraded", "order-service": "degraded", "payment-gateway": "healthy", checkout: "degraded" },
    },
  ],
  trajectories: {
    "throttle-sync": { floor: 0.4, confidence: 0.91, risks: ["Sync backlog may take about 40 minutes to clear."], assumptions: ["Shards drain within 90 seconds.", "No new deploys during the recovery window."] },
    "scale-pool": { floor: 1.8, confidence: 0.78, risks: ["Database max_connections headroom is unverified.", "Restarts add transient latency."], assumptions: ["Database can accept 200 connections.", "Rolling restart completes within budget."] },
    "failover-replica": { floor: 3.1, confidence: 0.64, risks: ["Replication lag unmeasured.", "Cannot roll back without maintenance window.", "Oversell risk for low-stock SKUs."], assumptions: ["Replica is within 5 s of primary.", "Read traffic fits replica capacity."] },
    "restart-order": { floor: 6, rebound: 13.5, confidence: 0.88, risks: ["Error rate rebounds once Inventory Sync reclaims the pool.", "In-flight orders are dropped."], assumptions: ["Inventory Sync keeps running at concurrency 32."] },
  },
  steps: [
    {
      agentId: "sentinel", task: "Detect anomaly in Checkout error rate", startSec: 0, endSec: 6, mode: "timed", finalStatus: "completed",
      input: '{"signal":"checkout.error_rate","threshold_pct":2.0,"window":"5m"}',
      output: "Incident opened. Checkout error rate 14.2% vs baseline 0.2%; Order Service p99 940 ms.",
      tools: [
        { atSec: 1, name: "query_metrics", args: 'checkout.error_rate window=5m', status: "ok", durationMs: 412, result: "14.2% (baseline 0.2%)" },
        { atSec: 3, name: "query_metrics", args: "order-service.latency_p99", status: "ok", durationMs: 388, result: "940 ms (baseline 140 ms)" },
      ],
      errors: [], retries: 0,
      trace: [{ atSec: 0, message: "SLO breach observed on Checkout error rate.", kind: "info" }, { atSec: 5, message: "Opened incident and handed off to Dependency Intelligence.", kind: "decision" }],
    },
    {
      agentId: "dependency", task: "Map blast radius from Checkout alerts", startSec: 6, endSec: 14, mode: "timed", finalStatus: "completed",
      input: '{"seed":"checkout","depth":3}',
      output: "Blast radius: 5 of 6 services. Payment Gateway unaffected. Upstream chain: Checkout ← Order Service ← Database Pool ← Inventory Sync.",
      tools: [
        { atSec: 7, name: "get_service_graph", args: "seed=checkout depth=3", status: "ok", durationMs: 220, result: "6 nodes, 6 edges" },
        { atSec: 10, name: "trace_sample", args: "order-service → database-pool", status: "ok", durationMs: 940, result: "pool acquire dominates 71% of span time" },
      ],
      errors: [], retries: 0,
      trace: [{ atSec: 6, message: "Walking dependency graph upstream from Checkout.", kind: "info" }, { atSec: 13, message: "Identified Database Pool as the shared bottleneck.", kind: "decision" }],
    },
    {
      agentId: "root-cause", task: "Test causal hypotheses against logs, traces and changes", startSec: 14, endSec: 34, mode: "timed", finalStatus: "completed",
      input: '{"seed":"database-pool","evidence":["logs","traces","deploys","metrics"]}',
      output: "Leading hypothesis: Inventory Sync concurrency 4 → 32 exhausted the pool. Three alternatives rejected or weakened.",
      tools: [
        { atSec: 16, name: "query_logs", args: "service=database-pool window=15m", status: "error", durationMs: 8000, result: "timed out after 8000 ms" },
        { atSec: 22, name: "query_logs", args: "service=database-pool window=15m (retry 1)", status: "ok", durationMs: 1840, result: "212 lines, 41 waiters" },
        { atSec: 25, name: "diff_deploys", args: "window=24h", status: "ok", durationMs: 640, result: "config rev 8f31c2 on inventory-sync" },
        { atSec: 28, name: "query_metrics", args: "database-pool.wait_time", status: "ok", durationMs: 402, result: "rise begins 90 s after change" },
        { atSec: 31, name: "get_traces", args: "connection owners at saturation", status: "ok", durationMs: 1210, result: "63% app=inventory-sync" },
      ],
      errors: [{ atSec: 16, message: "query_logs timed out after 8000 ms (retry 1 of 3 succeeded)", recovered: true }],
      retries: 1,
      trace: [{ atSec: 14, message: "Seeding hypotheses from Dependency Intelligence output.", kind: "info" }, { atSec: 16, message: "Log query timed out; retrying.", kind: "error" }, { atSec: 25, message: "Found config revision 8f31c2 eleven minutes before detection.", kind: "decision" }],
    },
    {
      agentId: "confidence", task: "Score hypotheses and decide whether to proceed", startSec: 34, endSec: 40, mode: "timed", finalStatus: "completed",
      input: '{"hypotheses":4,"threshold":0.60}',
      output: "Confidence 0.87 ≥ 0.60 threshold. Decision: proceed to recovery planning.",
      tools: [{ atSec: 36, name: "score_hypotheses", args: "n=4 threshold=0.60", status: "ok", durationMs: 530, result: "h1=0.87 h2=0.08 h3=0.03 h4=0.02" }],
      errors: [], retries: 0,
      trace: [{ atSec: 39, message: "Decision: proceed. Missing evidence noted but non-blocking.", kind: "decision" }],
    },
    {
      agentId: "strategist", task: "Propose recovery strategies", startSec: 40, endSec: 50, mode: "timed", finalStatus: "completed",
      input: '{"root_cause":"inventory-sync","constraints":["no data loss","approval required"]}',
      output: "Four strategies proposed. One blocked by safety policy. Recommended: Throttle Inventory Sync.",
      tools: [
        { atSec: 42, name: "retrieve_similar_incidents", args: "INC-1873 pool exhaustion", status: "ok", durationMs: 360, result: "2 matches; throttling resolved both" },
        { atSec: 47, name: "policy_check", args: "strategies=4", status: "ok", durationMs: 90, result: "restart-order blocked" },
      ],
      errors: [], retries: 0,
      trace: [{ atSec: 49, message: "Blocked 'Restart Order Service pods': treats symptom, drops in-flight orders.", kind: "decision" }],
    },
    idleStep("simulation", "Predict outcomes of candidate strategies", "Waiting for an operator to request a simulation.", "on-demand"),
    { ...idleStep("execution", "Execute approved recovery action", "No approved action.", "approval"), startSec: 50, endSec: 50 },
    { ...idleStep("reporter", "Write post-incident record", "Runs after execution completes.", "after-execution") },
  ],
};

/* ============================================================================
   Scenario B — Intermittent checkout timeouts; evidence insufficient → abstain
   ============================================================================ */

const paymentTimeouts: ScenarioDef = {
  id: "payment-timeouts",
  title: "Intermittent checkout timeouts, cause undetermined",
  description:
    "Checkout times out intermittently while Payment Gateway telemetry is unavailable. Confidence stays below threshold, so the agents abstain and ask for specific evidence.",
  expectsAbstention: true,
  severity: "high",
  summary:
    "Checkout error rate is 3.9% with intermittent payment authorisation timeouts, but Payment Gateway telemetry has been missing for 24 minutes.",
  rootCauseId: null,
  affectedServices: ["checkout", "payment-gateway", "order-service"],
  states: {
    "inventory-sync": "healthy",
    "database-pool": "healthy",
    "inventory-api": "healthy",
    "order-service": "degraded",
    "payment-gateway": "unknown",
    checkout: "degraded",
  },
  metrics: {
    "inventory-sync": m(900, 0.1, 38),
    "database-pool": m(12, 0.0, 46),
    "inventory-api": m(95, 0.1, 37),
    "order-service": m(420, 1.1, 49),
    "payment-gateway": m(null, null, null),
    checkout: m(1480, 3.9, 41),
  },
  notes: { "payment-gateway": "No telemetry received for 24 minutes (collector offline)." },
  staleTelemetry: ["payment-gateway"],
  frames: [
    { atSec: 0, label: "Baseline: all services nominal", states: { ...ALL_HEALTHY } },
    { atSec: 1, label: "Payment Gateway telemetry stops arriving", states: { "payment-gateway": "unknown" } },
    { atSec: 2, label: "Checkout begins timing out intermittently", states: { checkout: "degraded" } },
    { atSec: 3, label: "Order Service shows light degradation", states: { "order-service": "degraded" } },
  ],
  logs: [
    { offsetSec: -1500, level: "WARN", service: "payment-gateway", message: "metrics exporter heartbeat lost" },
    { offsetSec: -900, level: "ERROR", service: "checkout", message: "payment.authorize timeout after 2500ms" },
    { offsetSec: -840, level: "ERROR", service: "checkout", message: "payment.authorize timeout after 2500ms" },
    { offsetSec: -600, level: "WARN", service: "checkout", message: "guest cart fetch slow p99=1.6s" },
    { offsetSec: -420, level: "ERROR", service: "checkout", message: "payment.authorize timeout after 2500ms" },
    { offsetSec: -300, level: "WARN", service: "order-service", message: "downstream checkout retries elevated" },
    { offsetSec: -120, level: "INFO", service: "database-pool", message: "pool nominal active=46/100 waiting=0" },
    { offsetSec: -30, level: "ERROR", service: "checkout", message: "error rate 3.9% exceeds SLO threshold 2.0%" },
  ],
  series: [
    { id: "checkout-err", label: "Checkout — error rate", service: "checkout", unit: "%", threshold: 2, stance: "supporting", base: 0.2, peak: 3.9, riseMinute: 8, riseSpan: 14, noise: 0.9 },
    { id: "checkout-p99", label: "Checkout — p99 latency", service: "checkout", unit: "ms", threshold: 1000, stance: "supporting", base: 310, peak: 1480, riseMinute: 8, riseSpan: 14, noise: 140 },
    { id: "pool-util", label: "Database Pool — active connections", service: "database-pool", unit: "%", threshold: 90, stance: "contradicting", base: 46, peak: 47, riseMinute: 30, riseSpan: 1, noise: 2 },
    { id: "order-p99", label: "Order Service — p99 latency", service: "order-service", unit: "ms", threshold: 800, stance: "neutral", base: 140, peak: 420, riseMinute: 14, riseSpan: 10, noise: 30 },
  ],
  evidence: [
    { id: "ev-1", kind: "log", stance: "supporting", title: "61% of Checkout failures are payment.authorize timeouts", detail: "Sampled 300 failures over 20 minutes.", service: "checkout", weight: 0.55, hypothesisIds: ["h1"] },
    { id: "ev-2", kind: "metric", stance: "supporting", title: "Checkout error spikes align with timeouts", detail: "Correlation 0.71 over 20 minutes; correlation is not causation.", service: "checkout", weight: 0.4, hypothesisIds: ["h1"] },
    { id: "ev-3", kind: "log", stance: "contradicting", title: "39% of failures are not payment-related", detail: "Guest cart fetch also slow (p99 1.6 s). Payment latency alone does not explain these.", service: "checkout", weight: 0.5, hypothesisIds: ["h1"] },
    { id: "ev-4", kind: "metric", stance: "contradicting", title: "Database pool utilisation is normal at 46%", detail: "Rules out pool misconfiguration as a driver.", service: "database-pool", weight: 0.7, hypothesisIds: ["h3"] },
    { id: "ev-5", kind: "telemetry", stance: "missing", title: "Payment Gateway latency and error metrics", detail: "Collector offline for 24 minutes. Dependency Intelligence failed after 3 retries. This is the decisive missing signal.", service: "payment-gateway", weight: 0.9, hypothesisIds: ["h1", "h4"] },
    { id: "ev-6", kind: "trace", stance: "missing", title: "Provider-side traces for slow authorisations", detail: "No tracing context is propagated beyond the gateway boundary.", service: "payment-gateway", weight: 0.6, hypothesisIds: ["h1"] },
    { id: "ev-7", kind: "metric", stance: "missing", title: "Edge TLS handshake timings", detail: "Not instrumented, so an edge regression cannot be confirmed or excluded.", service: null, weight: 0.5, hypothesisIds: ["h2"] },
  ],
  hypotheses: [
    { id: "h1", title: "Payment Gateway upstream latency", description: "Slow authorisations time out Checkout requests.", confidence: 0.41, status: "plausible", explanation: ["Most failures are authorisation timeouts.", "Gateway metrics are missing, so the hypothesis cannot be confirmed.", "A third of failures are unexplained by it."] },
    { id: "h2", title: "Edge or TLS handshake regression", description: "Connection setup is slow between Checkout and external hosts.", confidence: 0.22, status: "plausible", explanation: ["Would explain non-payment failures too.", "No handshake telemetry exists to test it."] },
    { id: "h4", title: "Transient network partition", description: "Short-lived packet loss on the egress path.", confidence: 0.14, status: "plausible", explanation: ["Intermittent pattern fits.", "No network evidence collected either way."] },
    { id: "h3", title: "Checkout connection pool misconfiguration", description: "Checkout's own pool is too small.", confidence: 0.09, status: "ruled_out", explanation: ["Pool utilisation is normal."] },
  ],
  confidence: {
    overall: 0.41,
    threshold: 0.6,
    decision: "abstain",
    explanation:
      "The leading hypothesis explains only part of the failures and the decisive telemetry is missing. Acting now would be a guess, so the agents abstain rather than recommend a recovery.",
    factors: [
      { label: "Prior (base rate)", delta: 0.15, note: "Payment timeouts are common but not specific." },
      { label: "Evidence agreement", delta: 0.14, note: "Two supporting items, both correlational." },
      { label: "Temporal correlation", delta: 0.15, note: "Timeouts coincide with error spikes." },
      { label: "Source diversity", delta: 0.03, note: "Only logs and metrics from Checkout." },
      { label: "Contradicting evidence", delta: -0.04, note: "39% of failures are unexplained." },
      { label: "Missing critical telemetry", delta: -0.02, note: "Gateway metrics and traces are absent; they also prevent a higher score." },
    ],
    abstainReason: "Confidence 0.41 is below the 0.60 action threshold and decisive Payment Gateway telemetry is missing.",
    requiredEvidence: [
      "Restore the Payment Gateway metrics collector and re-run Dependency Intelligence.",
      "Obtain provider-side traces for authorisations slower than 2 seconds.",
      "Add TLS handshake timing at the edge to confirm or exclude a connection-setup regression.",
    ],
  },
  strategiesReadySec: 0,
  strategies: [],
  trajectories: {},
  steps: [
    {
      agentId: "sentinel", task: "Detect anomaly in Checkout error rate", startSec: 0, endSec: 5, mode: "timed", finalStatus: "completed",
      input: '{"signal":"checkout.error_rate","threshold_pct":2.0,"window":"5m"}',
      output: "Incident opened. Checkout error rate 3.9% vs baseline 0.2%.",
      tools: [{ atSec: 1, name: "query_metrics", args: "checkout.error_rate window=5m", status: "ok", durationMs: 401, result: "3.9% (baseline 0.2%)" }],
      errors: [], retries: 0,
      trace: [{ atSec: 4, message: "Opened incident; handing off to Dependency Intelligence.", kind: "decision" }],
    },
    {
      agentId: "dependency", task: "Map blast radius and collect Payment Gateway metrics", startSec: 5, endSec: 24, mode: "timed", finalStatus: "failed",
      input: '{"seed":"checkout","depth":3,"include":["payment-gateway"]}',
      output: "Partial graph only. Payment Gateway metrics could not be collected after 3 retries.",
      tools: [
        { atSec: 7, name: "get_service_graph", args: "seed=checkout depth=3", status: "ok", durationMs: 230, result: "6 nodes, 6 edges" },
        { atSec: 10, name: "query_metrics", args: "payment-gateway.latency_p99", status: "error", durationMs: 5000, result: "collector unreachable" },
        { atSec: 14, name: "query_metrics", args: "payment-gateway.latency_p99 (retry 1)", status: "retrying", durationMs: 5000, result: "collector unreachable" },
        { atSec: 18, name: "query_metrics", args: "payment-gateway.latency_p99 (retry 2)", status: "retrying", durationMs: 5000, result: "collector unreachable" },
        { atSec: 22, name: "query_metrics", args: "payment-gateway.latency_p99 (retry 3)", status: "error", durationMs: 5000, result: "collector unreachable; giving up" },
      ],
      errors: [
        { atSec: 10, message: "Payment Gateway collector unreachable", recovered: false },
        { atSec: 22, message: "Retries exhausted (3 of 3). Marking Payment Gateway state as unknown.", recovered: false },
      ],
      retries: 3,
      trace: [{ atSec: 10, message: "Metrics collector for Payment Gateway did not respond.", kind: "error" }, { atSec: 23, message: "Escalating gap to Root Cause Investigator as missing evidence.", kind: "decision" }],
    },
    {
      agentId: "root-cause", task: "Test hypotheses with available evidence", startSec: 24, endSec: 40, mode: "timed", finalStatus: "completed",
      input: '{"seed":"checkout","known_gaps":["payment-gateway.metrics"]}',
      output: "Four hypotheses; none above 0.45. Decisive telemetry missing.",
      tools: [
        { atSec: 26, name: "query_logs", args: "service=checkout window=20m", status: "ok", durationMs: 1320, result: "300 failures sampled" },
        { atSec: 31, name: "query_metrics", args: "database-pool.utilization", status: "ok", durationMs: 380, result: "46% flat" },
        { atSec: 36, name: "diff_deploys", args: "window=6h", status: "ok", durationMs: 510, result: "no relevant changes" },
      ],
      errors: [], retries: 0,
      trace: [{ atSec: 31, message: "Ruled out pool misconfiguration (utilisation normal).", kind: "decision" }, { atSec: 39, message: "Unable to separate payment latency from edge issues without gateway telemetry.", kind: "info" }],
    },
    {
      agentId: "confidence", task: "Score hypotheses and decide whether to proceed", startSec: 40, endSec: 45, mode: "timed", finalStatus: "completed",
      input: '{"hypotheses":4,"threshold":0.60}',
      output: "Confidence 0.41 < 0.60 threshold. Decision: ABSTAIN. Requested three evidence items.",
      tools: [{ atSec: 42, name: "score_hypotheses", args: "n=4 threshold=0.60", status: "ok", durationMs: 480, result: "h1=0.41 h2=0.22 h4=0.14 h3=0.09" }],
      errors: [], retries: 0,
      trace: [{ atSec: 44, message: "Abstaining: insufficient evidence to recommend recovery.", kind: "decision" }],
    },
    idleStep("strategist", "Propose recovery strategies", "Withheld: Confidence Engine abstained."),
    idleStep("simulation", "Predict outcomes of candidate strategies", "Nothing to simulate: no strategies were proposed."),
    idleStep("execution", "Execute approved recovery action", "No action proposed, nothing to execute."),
    {
      agentId: "reporter", task: "Write abstention report", startSec: 45, endSec: 53, mode: "timed", finalStatus: "completed",
      input: '{"incident":"checkout-timeouts","decision":"abstain"}',
      output: "Abstention report written: evidence gaps and the three requested artefacts.",
      tools: [{ atSec: 48, name: "write_report", args: "type=abstention", status: "ok", durationMs: 920, result: "report saved" }],
      errors: [], retries: 0,
      trace: [{ atSec: 52, message: "Report ready for a human responder.", kind: "info" }],
    },
  ],
};

export const SCENARIOS: Record<string, ScenarioDef> = {
  [poolExhaustion.id]: poolExhaustion,
  [paymentTimeouts.id]: paymentTimeouts,
};
export const SCENARIO_LIST = [poolExhaustion, paymentTimeouts];
