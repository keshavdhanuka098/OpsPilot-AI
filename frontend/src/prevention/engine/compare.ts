import { IMPROVEMENTS } from "../data/improvements";
import type { ConfigSnapshot, ImprovementComparison, InfrastructureGraph, Scenario, ScoreConfigOverride } from "../types";
import { analyse } from "./analysis";
import { applyImprovements, combinedRisk, getImprovement } from "./improvements";
import { computeResilienceScore } from "./score";
import { simulate } from "./simulate";
import { detectWeaknesses, isSpof } from "./weaknesses";

function snapshot(graph: InfrastructureGraph, override?: ScoreConfigOverride): ConfigSnapshot {
  const analysis = analyse(graph);
  const weaknesses = detectWeaknesses(graph, analysis);
  return { score: computeResilienceScore(graph, override, analysis, weaknesses), weaknesses, remainingSpofs: weaknesses.filter(isSpof) };
}

/** What-if: applies improvements to a copy and reruns every requested scenario on both versions. */
export function compareImprovements(
  graph: InfrastructureGraph, improvementIds: string[], scenarios: Scenario[], override?: ScoreConfigOverride,
): ImprovementComparison {
  const ids = improvementIds.filter((id) => IMPROVEMENTS.some((i) => i.id === id));
  const improved = applyImprovements(graph, ids);
  return {
    improvementIds: ids, improvements: ids.map(getImprovement), improvedGraph: improved,
    before: snapshot(graph, override), after: snapshot(improved, override),
    scenarios: scenarios.map((s) => ({ scenarioId: s.id, title: s.title, before: simulate(graph, s), after: simulate(improved, s, ids) })),
    operationalRisk: ids.length ? combinedRisk(ids) : "low", projected: true,
    notice: "Projected result from simulation on a copy of the synthetic infrastructure. Not a real production outcome.",
  };
}
