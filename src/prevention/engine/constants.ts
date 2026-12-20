import type { HealthState, Level } from "../types";

/** All tunable simulation-model parameters live here so they can be shown in reports. */
export const LEVEL_STATE: HealthState[] = ["healthy", "at_risk", "degraded", "failed"];
export const STATE_LEVEL: Record<HealthState, Level> = {
  healthy: 0,
  at_risk: 1,
  degraded: 2,
  failed: 3,
  isolated: 0,
};

/** Level a caller reaches when its dependency is at level [index]. */
export const HARD_PROPAGATION: Level[] = [0, 1, 2, 3];
export const SOFT_PROPAGATION: Level[] = [0, 0, 1, 2];

export const CIRCUIT_BREAKER_REDUCTION = 1;
export const FALLBACK_REDUCTION = 2;
export const QUEUE_ISOLATION_REDUCTION = 1;

export const REPLICA_ABSORPTION = 1;
export const FAILOVER_ABSORPTION = 2;
export const FALLBACK_PROVIDER_ABSORPTION = 2;

export const RATE_LIMIT_CAP = 1.5;
export const REPLICA_CAPACITY_GAIN = 0.6;
export const POOL_CAPACITY_GAIN = 1.4;
export const QUEUE_ISOLATION_CAPACITY_GAIN = 1.25;
export const UTILISATION = { atRisk: 0.8, degraded: 1.0, failed: 1.4 };

/** Share of a journey's throughput retained per component level. */
export const JOURNEY_FACTOR = [1, 0.92, 0.55, 0];
export const OPTIONAL_PENALTY = [1, 1, 0.95, 0.85];
export const FAST_RECOVERY_MINUTES = 3;
export const PARALLEL_AVAILABILITY_CAP = 0.99999;

export const SEVERITY_THRESHOLDS = { critical: 0.75, major: 0.4, moderate: 0.15 };
export const WEAKNESS_LOSS_THRESHOLDS = { critical: 0.7, high: 0.35, medium: 0.12 };

export const STANDARD_SPIKE_MULTIPLIER = 3;

export const MODEL_ASSUMPTIONS: string[] = [
  "Graph, availability figures, recovery times and revenue rates are synthetic fixtures, not production measurements.",
  "An outage is the loss of one failure domain (instance, zone or provider); redundancy absorbs it by 1–2 impact levels.",
  "A hard dependency passes its level to the caller unchanged; a soft dependency passes it one level lower.",
  "A circuit breaker lowers propagated impact by one level, a fallback by two, queue isolation by one.",
  "Load propagates along calls using each edge's load factor; utilisation above 80% / 100% / 140% of capacity maps to at-risk / degraded / failed.",
  "Outage duration equals the recovery time of the faulted component (3 minutes where failover or a fallback provider exists).",
  "Revenue figures are linear in lost journey throughput; they are not forecasts.",
  "Component failures are treated as independent; correlated failures are out of scope.",
];

export const MODEL_LIMITATIONS: string[] = [
  "This is a simulation of a synthetic topology. It does not observe or predict real production behaviour.",
  "It does not predict when an outage will occur, only what would happen if a given failure did.",
  "Retries, queues backing up over time, cache warm-up and human response time are not modelled.",
  "Scores are a transparent heuristic: re-weighting categories changes the number but not the underlying findings.",
];
