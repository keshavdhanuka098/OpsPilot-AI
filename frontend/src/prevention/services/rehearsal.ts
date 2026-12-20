import type {
  Improvement, ImprovementComparison, InfrastructureGraph, Recommendation, ResilienceReport, ScanResponse, Scenario,
  SimulationResult, Weakness,
} from "../types";
import { fingerprint } from "../utils/graph";
import type { PreventionApi } from "./api";

export interface RehearsalTrace {
  computeMs: number;
  graph: InfrastructureGraph;
  fingerprintBefore: string;
  fingerprintAfter: string;
  scenario: Scenario;
  scenarioReason: string;
  before: SimulationResult;
  relevantWeaknesses: Weakness[];
  recommendations: Recommendation[];
  improvement: Improvement;
  improvementReason: string;
  comparison: ImprovementComparison;
  after: SimulationResult;
  improvedGraph: InfrastructureGraph;
  report: ResilienceReport;
}

export interface RehearsalChoice {
  scenarioId: string | "auto";
  improvementId: string | "auto";
}

/**
 * Computes every artefact of a Disaster Rehearsal through the PreventionApi only, so the same
 * orchestration works against the mock engine and the future FastAPI backend.
 * The UI replays this trace step by step; nothing here is animation.
 */
export async function runRehearsal(
  api: PreventionApi, scan: ScanResponse, baseline: Record<string, SimulationResult>, choice: RehearsalChoice,
): Promise<RehearsalTrace> {
  const t0 = performance.now();
  const graph = scan.graph;
  const fingerprintBefore = fingerprint(graph);

  let scenario: Scenario;
  let scenarioReason: string;
  if (choice.scenarioId === "auto") {
    const ranked = [...scan.scenarios].sort(
      (a, b) => (baseline[b.id]?.impact.estimatedLoss ?? 0) - (baseline[a.id]?.impact.estimatedLoss ?? 0) || a.id.localeCompare(b.id),
    );
    scenario = ranked[0];
    scenarioReason = `Auto-selected: highest simulated loss of the ${scan.scenarios.length} scenarios.`;
  } else {
    scenario = scan.scenarios.find((s) => s.id === choice.scenarioId)!;
    scenarioReason = "Selected by you.";
  }
  const before = baseline[scenario.id] ?? (await api.simulate({ scenarioId: scenario.id }));

  const affected = new Set(before.nodes.filter((n) => n.state !== "healthy").map((n) => n.nodeId));
  const relevantWeaknesses = scan.weaknesses.filter((w) => affected.has(w.componentId));

  const effectOf = (r: Recommendation) => {
    const e = r.scenarioEffects.find((x) => x.scenarioId === scenario.id);
    return e ? e.lossBefore - e.lossAfter : 0;
  };
  let rec: Recommendation | undefined;
  let improvementReason: string;
  if (choice.improvementId === "auto") {
    rec = [...scan.recommendations].sort((a, b) => effectOf(b) - effectOf(a) || b.scoreDelta - a.scoreDelta)[0];
    improvementReason = "Auto-selected: largest simulated loss reduction for this scenario.";
  } else {
    rec = scan.recommendations.find((r) => r.improvementId === choice.improvementId);
    improvementReason = "Selected by you.";
  }
  const improvement = scan.improvements.find((i) => i.id === (rec?.improvementId ?? choice.improvementId))!;

  const comparison = await api.simulateImprovements({ improvementIds: [improvement.id], scenarioIds: [scenario.id] });
  const after = comparison.scenarios[0].after;
  const report = await api.createReport({ improvementIds: [improvement.id], rehearsalScenarioId: scenario.id });

  return {
    computeMs: performance.now() - t0, graph, fingerprintBefore, fingerprintAfter: fingerprint(graph), scenario, scenarioReason,
    before, relevantWeaknesses,
    recommendations: [...scan.recommendations].sort((a, b) => effectOf(b) - effectOf(a) || b.scoreDelta - a.scoreDelta).slice(0, 3),
    improvement, improvementReason, comparison, after, improvedGraph: comparison.improvedGraph, report,
  };
}
