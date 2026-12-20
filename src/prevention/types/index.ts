/**
 * Prevention Mode — shared types.
 *
 * These double as the wire contract for the future FastAPI backend. Property names are
 * camelCase; the Pydantic models should use `alias_generator=to_camel` with
 * `populate_by_name=True` (see docs/PREVENTION_MODE.md).
 */

/* ------------------------------------------------------------------ */
/* Infrastructure graph                                               */
/* ------------------------------------------------------------------ */

export type NodeKind = "service" | "database" | "queue" | "gateway" | "external";
export type HealthState = "healthy" | "at_risk" | "degraded" | "failed" | "isolated";
/** Ordinal impact: 0 healthy, 1 at risk, 2 degraded, 3 failed. */
export type Level = 0 | 1 | 2 | 3;
export type EdgeStrength = "hard" | "soft";
export type Severity = "critical" | "high" | "medium" | "low";

export interface NodeResilience {
  /** Independent instances / failure domains. 1 = none. */
  replicas: number;
  /** Automatic failover to a standby (stateful components). */
  failover: boolean;
  /** A secondary provider can take over (third-party components). */
  fallbackProvider: boolean;
  rateLimit: boolean;
  connectionPool: boolean;
  queueIsolation: boolean;
}

export interface InfraNode {
  id: string;
  label: string;
  kind: NodeKind;
  description: string;
  /** Operated by a third party. */
  external: boolean;
  /** Customer-facing entry point. */
  entryPoint: boolean;
  /** Fixture weight 0..1 used when weighting scores. */
  criticality: number;
  /** Assumed steady-state availability (0..1). An assumption, not a measurement. */
  baseAvailability: number;
  /** Assumed mean time to recover, minutes. */
  mttrMinutes: number;
  /** Multiple of normal load one instance tolerates. */
  loadHeadroom: number;
  resilience: NodeResilience;
  position: { x: number; y: number };
}

export interface EdgeProtections {
  circuitBreaker: boolean;
  fallback: boolean;
}

/** `source` calls / depends on `target`. Failures travel from target to source. */
export interface InfraEdge {
  id: string;
  source: string;
  target: string;
  strength: EdgeStrength;
  protections: EdgeProtections;
  /** Calls into target per request arriving at source. */
  loadFactor: number;
  baseLatencyMs: number;
  budgetMs: number;
  timeoutMs: number;
  label: string;
}

export interface UserJourney {
  id: string;
  label: string;
  revenuePerMinute: number;
  /** Component customers enter through; journey throughput follows its (propagated) level. */
  entryNodeId: string;
  /** Components on the path; used for the series-availability calculation. */
  required: string[];
  optional: string[];
}

export interface InfrastructureGraph {
  id: string;
  name: string;
  version: string;
  currency: string;
  /** Always true for the prototype fixtures. */
  synthetic: boolean;
  nodes: InfraNode[];
  edges: InfraEdge[];
  journeys: UserJourney[];
}

/* ------------------------------------------------------------------ */
/* Scenarios                                                          */
/* ------------------------------------------------------------------ */

export type ScenarioCategory = "outage" | "load" | "latency" | "degradation";
export type ScenarioMagnitude = "moderate" | "severe" | "critical";

export type Injection =
  | { type: "fault"; nodeId: string; level: 2 | 3; absorbable: boolean; cause: string }
  | { type: "load"; nodeId: string; multiplier: number; cause: string }
  | { type: "latency"; edgeIds: string[] | "all"; addedMs: number; cause: string };

export interface Scenario {
  id: string;
  title: string;
  category: ScenarioCategory;
  description: string;
  initialConditions: string[];
  targetNodeIds: string[];
  targetLabel: string;
  magnitude: ScenarioMagnitude;
  expectedConsequences: string[];
  injections: Injection[];
  /** Used when the duration is not derived from a component's recovery time. */
  assumedDurationMinutes: number;
}

/* ------------------------------------------------------------------ */
/* Simulation                                                         */
/* ------------------------------------------------------------------ */

export interface NodeSimState {
  nodeId: string;
  state: HealthState;
  level: Level;
  /** Propagation distance from the injected fault (0 = injected). null = unaffected. */
  hop: number | null;
  origin: "injected" | "propagated" | "unaffected" | "unreachable";
  causedBy: { nodeId: string; edgeId: string } | null;
  reason: string;
}

export interface PropagationWave {
  hop: number;
  nodeIds: string[];
  edgeIds: string[];
}

export interface PropagationPath {
  id: string;
  /** Ordered from failure origin outward to the affected caller. */
  nodeIds: string[];
  edgeIds: string[];
  terminalNodeId: string;
  terminalState: HealthState;
  hops: number;
  customerFacing: boolean;
  label: string;
}

export interface JourneyImpact {
  journeyId: string;
  label: string;
  /** 0..1 share of normal throughput still available. */
  capacity: number;
  lossPerMinute: number;
}

export interface BusinessImpact {
  journeys: JourneyImpact[];
  totalRevenuePerMinute: number;
  lossPerMinute: number;
  revenueAtRiskPct: number;
  durationMinutes: number;
  estimatedLoss: number;
  currency: string;
}

export type ImpactSeverity = "minor" | "moderate" | "major" | "critical";

export interface SimulationResult {
  scenarioId: string;
  scenarioTitle: string;
  /** Fingerprint of the graph copy the simulation ran on (after improvements). */
  graphFingerprint: string;
  appliedImprovementIds: string[];
  /** The simulation's own copy of the graph (original is never mutated). */
  simulatedGraph: InfrastructureGraph;
  nodes: NodeSimState[];
  waves: PropagationWave[];
  propagationEdgeIds: string[];
  paths: PropagationPath[];
  counts: { failed: number; degraded: number; atRisk: number; isolated: number; healthy: number };
  impact: BusinessImpact;
  severity: ImpactSeverity;
  /** Protections that actually reduced impact in this run. */
  mitigations: string[];
  summary: string;
  assumptions: string[];
  simulated: true;
}

/* ------------------------------------------------------------------ */
/* Scoring                                                            */
/* ------------------------------------------------------------------ */

export type ScoreCategoryId =
  | "availability"
  | "concentration"
  | "spof"
  | "redundancy"
  | "propagation"
  | "recovery";

export interface ScoreConfig {
  weights: Record<ScoreCategoryId, number>;
  targetNines: number;
  severityPenalty: Record<Severity, number>;
  recoveryBestMinutes: number;
  recoveryWorstMinutes: number;
}

export interface ScoreConfigOverride {
  weights?: Partial<Record<ScoreCategoryId, number>>;
  targetNines?: number;
  severityPenalty?: Partial<Record<Severity, number>>;
  recoveryBestMinutes?: number;
  recoveryWorstMinutes?: number;
}

export interface Deduction {
  reason: string;
  points: number;
  componentIds: string[];
}

export interface CategoryScore {
  id: ScoreCategoryId;
  label: string;
  weight: number;
  score: number;
  method: string;
  summary: string;
  deductions: Deduction[];
  opportunities: string[];
}

export interface ResilienceScore {
  overall: number;
  rating: "Resilient" | "Robust" | "Moderate" | "Exposed" | "Fragile";
  categories: CategoryScore[];
  config: ScoreConfig;
  formula: string;
  notice: string;
}

/* ------------------------------------------------------------------ */
/* Weaknesses, improvements, recommendations                          */
/* ------------------------------------------------------------------ */

export type WeaknessType =
  | "single_point_of_failure"
  | "database_no_failover"
  | "dependency_concentration"
  | "missing_redundancy"
  | "external_no_fallback"
  | "cascade_amplifier"
  | "missing_circuit_breaker"
  | "unbounded_load"
  | "connection_exhaustion"
  | "shared_queue_coupling";

export interface Weakness {
  /** Deterministic: `${type}:${componentId}`. */
  id: string;
  componentId: string;
  componentName: string;
  type: WeaknessType;
  severity: Severity;
  title: string;
  explanation: string;
  affectedServiceIds: string[];
  recommendedAction: string;
  evidence: string[];
}

export type Complexity = "low" | "medium" | "high";
export type Reversibility = "easy" | "moderate" | "hard";

export type Patch =
  | { op: "node"; nodeId: string; set: Partial<NodeResilience> }
  | {
      op: "edges";
      where: "hard-unprotected" | "to-nodes";
      toNodeIds?: string[];
      set: Partial<EdgeProtections>;
    };

export interface Improvement {
  id: string;
  title: string;
  summary: string;
  patches: Patch[];
  complexity: Complexity;
  operationalRisk: Complexity;
  reversibility: Reversibility;
  effort: string;
  riskNotes: string;
  targetNodeIds: string[];
}

export interface ScenarioEffect {
  scenarioId: string;
  lossBefore: number;
  lossAfter: number;
  impactedBefore: number;
  impactedAfter: number;
}

export interface Recommendation {
  id: string;
  rank: number;
  priority: "P1" | "P2" | "P3";
  improvementId: string;
  title: string;
  problem: string;
  proposal: string;
  expectedBenefit: string;
  complexity: Complexity;
  operationalRisk: Complexity;
  reversibility: Reversibility;
  effort: string;
  affectedServiceIds: string[];
  weaknessIds: string[];
  resolvedWeaknessIds: string[];
  scoreBefore: number;
  scoreAfter: number;
  scoreDelta: number;
  scenarioEffects: ScenarioEffect[];
}

/* ------------------------------------------------------------------ */
/* What-if comparison                                                 */
/* ------------------------------------------------------------------ */

export interface ScenarioComparison {
  scenarioId: string;
  title: string;
  before: SimulationResult;
  after: SimulationResult;
}

export interface ConfigSnapshot {
  score: ResilienceScore;
  weaknesses: Weakness[];
  remainingSpofs: Weakness[];
}

export interface ImprovementComparison {
  improvementIds: string[];
  improvements: Improvement[];
  improvedGraph: InfrastructureGraph;
  before: ConfigSnapshot;
  after: ConfigSnapshot;
  scenarios: ScenarioComparison[];
  operationalRisk: Complexity;
  projected: true;
  notice: string;
}

/* ------------------------------------------------------------------ */
/* Report                                                             */
/* ------------------------------------------------------------------ */

export interface ReportScenarioRow {
  scenarioId: string;
  title: string;
  severity: ImpactSeverity;
  failed: number;
  degraded: number;
  isolated: number;
  estimatedLoss: number;
  affectedServiceIds: string[];
}

export interface ResilienceReport {
  id: string;
  title: "SIMULATED INFRASTRUCTURE RESILIENCE ASSESSMENT";
  generatedAt: string;
  infrastructure: {
    id: string;
    name: string;
    version: string;
    fingerprint: string;
    nodeCount: number;
    edgeCount: number;
    services: { id: string; label: string; kind: NodeKind; external: boolean }[];
  };
  score: ResilienceScore;
  scenarios: ReportScenarioRow[];
  weaknesses: Weakness[];
  singlePointsOfFailure: Weakness[];
  affectedServices: { id: string; label: string; scenarioCount: number; worstState: HealthState }[];
  recommendations: Recommendation[];
  comparison: ImprovementComparison | null;
  rehearsalScenarioId: string | null;
  assumptions: string[];
  limitations: string[];
}

/* ------------------------------------------------------------------ */
/* API contract (future FastAPI endpoints)                            */
/* ------------------------------------------------------------------ */

/** POST /api/prevention/scan */
export interface ScanRequest {
  infrastructureId?: string;
  scoreConfig?: ScoreConfigOverride;
}
export interface ScanResponse {
  scanId: string;
  scannedAt: string;
  graph: InfrastructureGraph;
  score: ResilienceScore;
  weaknesses: Weakness[];
  recommendations: Recommendation[];
  improvements: Improvement[];
  scenarios: Scenario[];
  notice: string;
}

/** GET /api/prevention/scenarios */
export type ScenariosResponse = Scenario[];

/** POST /api/prevention/simulate */
export interface SimulateRequest {
  scenarioId: string;
  appliedImprovementIds?: string[];
}
export type SimulateResponse = SimulationResult;

/** GET /api/prevention/weaknesses */
export type WeaknessesResponse = Weakness[];

/** GET /api/prevention/resilience-score */
export type ResilienceScoreResponse = ResilienceScore;

/** GET /api/prevention/recommendations */
export type RecommendationsResponse = Recommendation[];

/** POST /api/prevention/improvements/simulate */
export interface ImprovementSimulationRequest {
  improvementIds: string[];
  scenarioIds?: string[];
  scoreConfig?: ScoreConfigOverride;
}
export type ImprovementSimulationResponse = ImprovementComparison;

/** POST /api/prevention/reports  (proposed extension — creates a report) */
export interface CreateReportRequest {
  improvementIds?: string[];
  rehearsalScenarioId?: string;
  scoreConfig?: ScoreConfigOverride;
}
/** GET /api/prevention/reports/{id} */
export type ReportResponse = ResilienceReport;
