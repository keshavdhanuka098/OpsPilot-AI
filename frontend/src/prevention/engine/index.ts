import { IMPROVEMENTS } from "../data/improvements";
import type { InfrastructureGraph, Scenario, ScanResponse, ScoreConfigOverride } from "../types";
import { analyse } from "./analysis";
import { buildRecommendations } from "./recommendations";
import { computeResilienceScore } from "./score";
import { detectWeaknesses } from "./weaknesses";
import { fingerprint } from "./graph";

export * from "./simulate";
export * from "./graph";
export * from "./score";
export * from "./weaknesses";
export * from "./compare";
export * from "./improvements";
export * from "./recommendations";
export * from "./report";
export * from "./constants";

export function runScan(graph: InfrastructureGraph, scenarios: Scenario[], scoreConfig?: ScoreConfigOverride): ScanResponse {
  const analysis = analyse(graph);
  const weaknesses = detectWeaknesses(graph, analysis);
  const score = computeResilienceScore(graph, scoreConfig, analysis, weaknesses);
  return {
    scanId: `scan-${fingerprint(graph).slice(0, 8)}`, scannedAt: new Date().toISOString(), graph, score, weaknesses,
    recommendations: buildRecommendations(graph, scenarios, scoreConfig, weaknesses, score),
    improvements: IMPROVEMENTS, scenarios,
    notice: "SIMULATED: results come from a deterministic model of a synthetic infrastructure.",
  };
}
