/** Domain types shared by services, stores and UI. Mirrors the API contract in README. */

export type EnvironmentId = "simulation" | "staging" | "production";

export type ServiceId =
  | "inventory-sync"
  | "database-pool"
  | "order-service"
  | "payment-gateway"
  | "checkout"
  | "inventory-api";

export type NodeState = "healthy" | "degraded" | "critical" | "unknown";
export type Severity = "critical" | "high" | "medium" | "low";
export type IncidentStatus =
  | "investigating"
  | "awaiting_approval"
  | "executing"
  | "resolved"
  | "abstained"
  | "failed"
  | "escalated";

/** Where a payload came from. Every response is wrapped with this; the UI always shows it. */
export type DataSource = {
  kind: "live" | "demo";
  label: string;
  environment: EnvironmentId;
  fetchedAt: number;
};
export type Envelope<T> = { data: T; source: DataSource };

/* ------------------------------ services & graph ----------------------------- */

export type ServiceMetrics = {
  latencyMs: number | null;
  errorRate: number | null; // percent
  utilization: number | null; // percent
};

export type Service = {
  id: ServiceId;
  name: string;
  kind: string;
  state: NodeState;
  metrics: ServiceMetrics;
  owner: string;
  lastTelemetryAt: number | null;
  note?: string;
};

export type DependencyEdge = { id: string; from: ServiceId; to: ServiceId; label: string };

export type PropagationFrame = {
  atSec: number;
  label: string;
  states: Partial<Record<ServiceId, NodeState>>;
};

export type DependencyGraph = {
  incidentId: string | null;
  services: Service[];
  edges: DependencyEdge[];
  rootCauseId: ServiceId | null;
  affectedIds: ServiceId[];
  frames: PropagationFrame[];
  /** Present while / after a recovery has been executed. */
  recovery?: { startedAt: number; afterStates: Record<ServiceId, NodeState>; compressedSec: number };
  /** Backend graph analysis (NetworkX): paths, direct deps, blast radius, business impact. */
  analysis?: GraphAnalysis;
};

export type GraphAnalysis = {
  directDependencies: ServiceId[];
  directDependents: ServiceId[];
  downstream: ServiceId[];
  criticalPaths: { target: ServiceId; path: ServiceId[]; transmission: number; hops: number }[];
  businessImpact: { score: number; level: Level; businessCriticalAffected: ServiceId[] };
  blastPct: number;
  unknown: ServiceId[];
};

/* -------------------------------- incidents --------------------------------- */

export type Incident = {
  id: string;
  title: string;
  severity: Severity;
  status: IncidentStatus;
  summary: string;
  scenarioId: string;
  affectedServices: ServiceId[];
  rootCauseId: ServiceId | null;
  detectedAt: number;
  resolvedAt: number | null;
  abstained: boolean;
};

export type EvidenceStance = "supporting" | "contradicting" | "missing";
export type EvidenceKind = "log" | "metric" | "trace" | "change" | "telemetry";

export type EvidenceItem = {
  id: string;
  kind: EvidenceKind;
  stance: EvidenceStance;
  title: string;
  detail: string;
  service: ServiceId | null;
  weight: number; // 0..1
  hypothesisIds: string[];
};

export type LogLine = {
  id: string;
  ts: number;
  level: "INFO" | "WARN" | "ERROR";
  service: ServiceId;
  message: string;
};

export type MetricSeries = {
  id: string;
  label: string;
  service: ServiceId;
  unit: string;
  threshold?: number;
  points: { t: number; v: number }[];
  /** Whether this series supports or contradicts the leading hypothesis. */
  stance: "supporting" | "contradicting" | "neutral";
};

export type Hypothesis = {
  id: string;
  title: string;
  description: string;
  confidence: number;
  status: "leading" | "plausible" | "ruled_out";
  explanation: string[];
};

export type ConfidenceFactor = { label: string; delta: number; note: string };

export type ConfidenceAnalysis = {
  overall: number;
  threshold: number;
  decision: "proceed" | "abstain";
  explanation: string;
  factors: ConfidenceFactor[];
  abstainReason?: string;
  requiredEvidence?: string[];
};

export type InvestigationEvent = {
  id: string;
  ts: number;
  agentId: AgentId;
  kind: "info" | "tool" | "warning" | "decision";
  message: string;
};

export type EvidenceBundle = {
  incidentId: string;
  logs: LogLine[];
  metrics: MetricSeries[];
  evidence: EvidenceItem[];
  hypotheses: Hypothesis[];
  confidence: ConfidenceAnalysis;
  timeline: InvestigationEvent[];
};

/* --------------------------------- recovery --------------------------------- */

export type Level = "low" | "medium" | "high";

export type RecoveryStrategy = {
  id: string;
  name: string;
  action: string;
  summary: string;
  steps: string[];
  remainingBlastPct: number;
  remainingBlastServices: ServiceId[];
  businessImpact: { level: Level; score: number; note: string };
  operationalRisk: { level: Level; score: number; note: string };
  estRecoveryMin: number;
  reversibility: "full" | "partial" | "none";
  rollbackAvailable: boolean;
  rollbackNote: string;
  recommended: boolean;
  safety: { status: "approval_required" | "blocked"; reason: string };
  afterStates: Record<ServiceId, NodeState>;
  /** false = the model predicts this strategy does NOT restore the service. */
  recovers?: boolean;
  rationale?: string;
  modelConfidence?: number;
  policyRules?: string[];
};

export type SimulationResult = {
  id: string;
  incidentId: string;
  strategyId: string;
  ranAt: number;
  durationMs: number;
  modelConfidence: number;
  predictedRecoveryMin: number;
  residualBlastPct: number;
  afterStates: Record<ServiceId, NodeState>;
  trajectory: { minute: number; errorRate: number }[];
  risks: string[];
  assumptions: string[];
  details: string[];
  recovers?: boolean;
};

export type Approval = {
  id: string;
  incidentId: string;
  strategyId: string;
  /** queued/pending: waiting (TrueFoundry: held at the MCP Gateway). approved: decided AND authorised by the backend. The rest are terminal and mean nothing was executed. */
  status: "queued" | "pending" | "approved" | "rejected" | "expired" | "cancelled" | "failed";
  requestedAt: number;
  decidedAt: number | null;
  decidedBy: string | null;
  note?: string | null;
  requestedBy?: string;
  expiresAt?: number;
  backend?: "local" | "truefoundry";
  decidedAuth?: string | null;
  consumedAt?: number | null;
  /* TrueFoundry MCP Tool Approval correlation, set by the backend only. */
  gatewayStatus?: string | null;
  gatewayRequestId?: string | null;
  gatewayPendingSeenAt?: number | null;
  gatewayLastPolledAt?: number | null;
  gatewayConflict?: string | null;
  failureReason?: string | null;
  /** null when TrueFoundry did not expose who approved (its documented tool response does not). Never guessed. */
  approverIdentity?: string | null;
  executionId?: string | null;
  polls?: number | null;
};

export type Execution = {
  id: string;
  incidentId: string;
  strategyId: string;
  approvalId: string;
  startedAt: number;
  status: "executing" | "verifying" | "completed" | "rolled_back" | "failed";
  completedAt: number | null;
  /** Backend executions are always "simulated" in this build. */
  mode?: "simulated";
  notice?: string;
  steps?: ExecutionStep[];
  verification?: ExecutionVerification | null;
  rollback?: { startedAt?: number; reason?: string; verified?: boolean; summary?: string; steps?: ExecutionStep[] } | null;
  failureReason?: string | null;
  executedBy?: string;
};

export type ExecutionStep = {
  label: string;
  status: "pending" | "running" | "ok" | "failed" | "rolled_back" | "skipped";
  durationMs: number | null;
  error: string | null;
  undo: string | null;
};

export type ExecutionVerification = {
  checkedAt: number;
  passed: boolean;
  source: string;
  before: Record<ServiceId, NodeState>;
  after: Record<ServiceId, NodeState>;
  predicted: Record<ServiceId, NodeState>;
  residualImpactPct: number;
  predictedResidualPct: number;
  summary: string;
};

export type IncidentDetail = {
  incident: Incident;
  graph: DependencyGraph;
  strategies: RecoveryStrategy[];
  simulations: SimulationResult[];
  approvals: Approval[];
  execution: Execution | null;
  recommendationRationale?: string;
  analysis?: GraphAnalysis;
  environment?: EnvironmentId;
  synthetic?: boolean;
};

/* ---------------------------------- agents ---------------------------------- */

export type AgentId =
  | "sentinel"
  | "dependency"
  | "root-cause"
  | "confidence"
  | "strategist"
  | "simulation"
  | "execution"
  | "reporter";

export type AgentStatus = "idle" | "queued" | "running" | "completed" | "failed" | "awaiting_approval";

export type ToolCall = {
  id: string;
  name: string;
  args: string;
  status: "ok" | "error" | "retrying";
  durationMs: number;
  at: number;
  result: string;
};

export type AgentError = { at: number; message: string; recovered: boolean };

export type AgentRun = {
  agentId: AgentId;
  name: string;
  role: string;
  status: AgentStatus;
  task: string;
  startedAt: number | null;
  completedAt: number | null;
  toolsCalled: ToolCall[];
  input: string;
  output: string;
  retryCount: number;
  errors: AgentError[];
  trace: { at: number; message: string; kind: "info" | "tool" | "error" | "decision" }[];
};

export type AgentWorkflow = { incidentId: string; runs: AgentRun[]; engine: string };

/* ----------------------------- memory & reports ----------------------------- */

export type MemoryRecord = {
  id: string;
  title: string;
  rootCause: string;
  severity: Severity;
  affectedServices: ServiceId[];
  recoveryAction: string;
  resolutionMin: number | null;
  outcome: "resolved" | "partial" | "rolled_back" | "abstained" | "escalated";
  occurredAt: number;
  summary: string;
  lessons: string[];
  tags: string[];
  source?: "seed" | "incident" | string;
  synthetic?: boolean;
};

export type SimilarIncident = { record: MemoryRecord; similarity: number; reasons: string[] };

export type DateRange = { from: string; to: string }; // ISO yyyy-mm-dd

export type Report = {
  id: string;
  range: DateRange;
  generatedAt: number;
  incidentFrequency: { date: string; count: number }[];
  mttd: { date: string; minutes: number }[];
  mttr: { date: string; minutes: number }[];
  rootCauseAccuracy: { evaluated: number; correct: number };
  simulationResults: { strategy: string; runs: number; recovered: number }[];
  unsafeBlocks: { date: string; count: number }[];
  unsafeBlockReasons: { reason: string; count: number }[];
  toolRecovery: { tool: string; attempts: number; recovered: number }[];
  agentPerformance: { agentId: AgentId; name: string; runs: number; avgSec: number; failures: number }[];
  provenance?: string[];
};

export type AuditEntry = {
  seq: number;
  ts: number;
  actor: string;
  auth: string;
  event: string;
  incident: string | null;
  data: Record<string, unknown>;
  hash: string;
  prevHash: string;
};
export type AuditTrail = { incidentId: string; chainOk: boolean; firstBadSeq: number | null; entries: AuditEntry[] };

/** Structured per-incident report: GET /api/reports/{incidentId}. */
export type IncidentReport = {
  id: string;
  incidentId: string;
  generatedAt: number;
  mode: string;
  provenance: string[];
  outcome: string;
  executiveSummary: string;
  timeline: { ts: number; source: string; kind: string; message: string }[];
  rootCause: { abstained: boolean; statement: string | null; confidence: number; threshold: number; decision: string; explanation: string; [k: string]: unknown };
  evidence: { supporting: { title: string; detail: string }[]; contradicting: { title: string; detail: string }[]; missing: { title: string; detail: string }[] };
  affectedServices: { id: ServiceId; name: string; state: NodeState }[];
  blastRadius: { affected: ServiceId[]; pct: number; root: ServiceId | null; [k: string]: unknown };
  businessImpact: { score: number; level: Level; businessCriticalAffected: ServiceId[] };
  strategies: { id: string; name: string; recommended: boolean; [k: string]: unknown }[];
  recommendationRationale: string;
  approvals: Approval[];
  execution: Execution | null;
  verification: ExecutionVerification | null;
  lessons: string[];
  similarIncidents: { id: string; title: string; outcome: string; note: string }[];
};

export type BackendHealth = {
  ok: boolean;
  version?: string;
  telemetryMode?: string;
  authMode?: string;
  approvalBackend?: string;
  truefoundry?: { configured: boolean; tool: string; pollIntervalS: number; inFlightApprovalId: string | null } | null;
  environments?: EnvironmentId[];
  auditChainOk?: boolean;
  notice?: string;
};

/* --------------------------------- dashboard -------------------------------- */

export type ActivityItem = {
  id: string;
  ts: number;
  incidentId: string | null;
  tone: "critical" | "warning" | "info" | "success";
  message: string;
};

export type AgentActivityItem = {
  agentId: AgentId;
  name: string;
  status: AgentStatus;
  task: string;
  incidentId: string | null;
};

export type NotificationItem = {
  id: string;
  ts: number;
  tone: "critical" | "warning" | "info" | "success";
  title: string;
  body: string;
  href: string;
};

export type RecentIncident = {
  id: string;
  title: string;
  severity: Severity;
  status: IncidentStatus | "historical";
  occurredAt: number;
  resolutionMin: number | null;
  href: string;
};

export type Dashboard = {
  metrics: {
    activeIncidents: number;
    criticalIncidents: number;
    infrastructureHealthPct: number;
    servicesMonitored: number;
    agentsActive: number;
    agentsTotal: number;
    mttrMin: number | null;
  };
  incidents: Incident[];
  recent: RecentIncident[];
  activity: ActivityItem[];
  agentActivity: AgentActivityItem[];
  services: Service[];
  graph: DependencyGraph;
  performance: { t: string; latencyMs: number; errorRate: number }[];
  recoveryAnalytics: { label: string; minutes: number }[];
  timeline: ActivityItem[];
  notifications: NotificationItem[];
};

/* --------------------------------- requests --------------------------------- */

export type SimulateIncidentRequest = { scenarioId: string };
export type RunSimulationsRequest = { incidentId: string; strategyIds: string[] };
export type ApprovalRequest =
  | { incidentId: string; strategyId: string; decision: "request" }
  | { approvalId: string; decision: "approve" | "reject"; note?: string }
  | { approvalId: string; decision: "cancel" };
export type ExecuteRequest = { incidentId: string; strategyId: string; approvalId: string };

export type ScenarioOption = { id: string; title: string; description: string; expectsAbstention: boolean };

/** Messages on WS /ws/incidents/{id}. */
export type IncidentStreamMessage =
  | { type: "incident"; incident: Incident }
  | { type: "agent"; run: AgentRun }
  | { type: "graph"; graph: DependencyGraph }
  | { type: "activity"; item: ActivityItem }
  | { type: "approval"; approval: Approval }
  | { type: "execution"; execution: Execution }
  | { type: "report"; incidentId: string }
  | { type: "hello"; [k: string]: unknown }
  | { type: "ping"; [k: string]: unknown };


/* ------------------------- predictive recovery intelligence ------------------------- */

export type PredScenarioName = "best" | "expected" | "worst";
export type PredWeights = { effectiveness: number; safety: number; impact: number; reversibility: number };
export type PredictRecoveryRequest = { incidentId: string; strategyIds?: string[]; weights?: PredWeights; useLlm?: boolean };

export type PredCustomerRow = { service: string; name: string; avgFailedPct: number; endFailedPct: number; rejectedPct: number; userFailurePct: number };
export type PredScenarioResult = {
  recovers: boolean;
  beyondHorizon: boolean;
  recoveryMin: number | null;
  estimatedMin: number;
  residualPct: number;
  affected: string[];
  afterStates: Record<ServiceId, NodeState>;
  businessScore: number;
  trajectory: { minute: number; errorRate: number }[];
  customer: { userFailurePct: number; rejectedPct: number; services: PredCustomerRow[] };
};
export type PredConsequence = {
  phase: "immediate" | "secondary";
  type: string;
  service: string;
  name: string;
  direction: "improves" | "worsens";
  text: string;
  source: "computed" | "assumption";
  before?: number;
  after?: number;
  depth?: number | null;
  magnitude?: number;
};
export type PredTransferItem = { type: string; to: string[]; magnitude: number; source: "computed" | "assumption"; modelled: boolean; text: string };
export type PredStrategy = {
  id: string;
  kind: string;
  target: string;
  name: string;
  action: string;
  summary: string;
  steps: string[];
  reversibility: "full" | "partial" | "none";
  rollbackAvailable: boolean;
  rollbackNote: string;
  policy: { status: string; reason: string };
  scenarios: Record<PredScenarioName, PredScenarioResult>;
  consequences: { immediate: PredConsequence[]; secondary: PredConsequence[]; windows: { immediateMin: number[]; secondaryMin: number[] } };
  cascade: {
    score: number;
    level: Level;
    unit: string;
    actionInduced: { service: string; name: string; origin: string; delta: number; stressBefore: number; stressPeak: number; depth: number; path: string[]; crossesIntoDegraded: boolean }[];
    worstCaseHarm: { service: string; name: string; stressIfInaction: number; stressWorstCase: number; delta: number }[];
  };
  transfer: {
    detected: boolean;
    severity: number;
    level: Level;
    transfersToServices: string[];
    transfersToCustomers: boolean;
    movedInTime: boolean;
    items: PredTransferItem[];
    note: string;
  };
  causeRemoved: boolean;
  scores: {
    effectiveness: number;
    safety: number;
    reversibility: number;
    impact: number;
    composite: number;
    detail: Record<string, number>;
  };
  eligible: boolean;
  ineligibleReasons: string[];
  recommended: boolean;
  partialMitigation: boolean;
  rank: number;
};
export type PredictiveRecovery = {
  kind: "simulated_estimate";
  guaranteed: false;
  executed: false;
  engineVersion: string;
  incidentId: string;
  disclaimer: string;
  alertService: string;
  rootCause: string;
  horizonMin: number;
  generatedAt: number;
  reproducibilityHash: string;
  scenarioDefinitions: Record<PredScenarioName, string>;
  baseline: { label: string; scenarios: Record<PredScenarioName, { residualPct: number; businessScore: number; failedPct: number; affected: string[] }> };
  dependencyAnalysis: {
    customerFacing: string[];
    atRisk: string[];
    services: { id: string; name: string; role: string; state: string; downstream: string[]; pagerank: number; singlePointOfFailure: boolean; exposurePct: number }[];
    cascadeChains: { service: string; name: string; depth: number; path: string[]; transmission: number; state: string; atRisk: boolean }[];
  };
  strategies: PredStrategy[];
  ranking: {
    weights: PredWeights;
    defaultWeights: PredWeights;
    order: string[];
    recommended: string | null;
    bestPartialMitigation: string | null;
    margin: number | null;
    sensitivity: { profiles: { profile: string; topChoice: string | null }[]; stability: number | null; note: string };
    explanation: string;
    comparisons: { versus: string; versusName: string; saferThanAlternative: boolean; safetyRecommended: number; safetyAlternative: number; advantages: string[]; tradeOffs: string[]; text: string }[];
    dimensions: Record<keyof PredWeights, string>;
  };
  assumptions: string[];
  llm: {
    status: string;
    role: string;
    model?: string;
    narrative?: { summary: string | null; tradeoffs: { strategy: string; text: string }[]; caveats: string[] } | null;
    audit?: { rejected: { item: string; reason: string }[] };
  };
};
