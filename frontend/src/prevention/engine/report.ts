import type {
  CreateReportRequest, HealthState, InfrastructureGraph, ResilienceReport, Scenario,
} from "../types";
import { analyse } from "./analysis";
import { MODEL_ASSUMPTIONS, MODEL_LIMITATIONS } from "./constants";
import { compareImprovements } from "./compare";
import { fingerprint, hashString } from "./graph";
import { buildRecommendations } from "./recommendations";
import { computeResilienceScore } from "./score";
import { simulate } from "./simulate";
import { detectWeaknesses, isSpof } from "./weaknesses";

const RANK: Record<HealthState, number> = { healthy: 0, at_risk: 1, isolated: 2, degraded: 3, failed: 4 };

export function buildReport(graph: InfrastructureGraph, scenarios: Scenario[], req: CreateReportRequest): ResilienceReport {
  const analysis = analyse(graph);
  const weaknesses = detectWeaknesses(graph, analysis);
  const score = computeResilienceScore(graph, req.scoreConfig, analysis, weaknesses);
  const sims = scenarios.map((s) => simulate(graph, s));
  const ids = req.improvementIds ?? [];

  const worst = new Map<string, { n: number; state: HealthState }>();
  for (const r of sims) {
    for (const s of r.nodes) {
      if (s.state === "healthy") continue;
      const cur = worst.get(s.nodeId) ?? { n: 0, state: "healthy" as HealthState };
      worst.set(s.nodeId, { n: cur.n + 1, state: RANK[s.state] > RANK[cur.state] ? s.state : cur.state });
    }
  }
  const fp = fingerprint(graph);
  const id = `OPA-PRV-${hashString([fp, ids.slice().sort().join("+"), req.rehearsalScenarioId ?? "-", score.overall].join("|")).slice(0, 8).toUpperCase()}`;

  return {
    id, title: "SIMULATED INFRASTRUCTURE RESILIENCE ASSESSMENT", generatedAt: new Date().toISOString(),
    infrastructure: {
      id: graph.id, name: graph.name, version: graph.version, fingerprint: fp,
      nodeCount: graph.nodes.length, edgeCount: graph.edges.length,
      services: graph.nodes.map((n) => ({ id: n.id, label: n.label, kind: n.kind, external: n.external })),
    },
    score,
    scenarios: sims.map((r) => ({
      scenarioId: r.scenarioId, title: r.scenarioTitle, severity: r.severity, failed: r.counts.failed, degraded: r.counts.degraded,
      isolated: r.counts.isolated, estimatedLoss: r.impact.estimatedLoss,
      affectedServiceIds: r.nodes.filter((n) => n.state !== "healthy").map((n) => n.nodeId),
    })),
    weaknesses, singlePointsOfFailure: weaknesses.filter(isSpof),
    affectedServices: graph.nodes.filter((n) => worst.has(n.id)).map((n) => ({ id: n.id, label: n.label, scenarioCount: worst.get(n.id)!.n, worstState: worst.get(n.id)!.state }))
      .sort((a, b) => RANK[b.worstState] - RANK[a.worstState] || b.scenarioCount - a.scenarioCount),
    recommendations: buildRecommendations(graph, scenarios, req.scoreConfig, weaknesses, score),
    comparison: ids.length ? compareImprovements(graph, ids, scenarios, req.scoreConfig) : null,
    rehearsalScenarioId: req.rehearsalScenarioId ?? null,
    assumptions: MODEL_ASSUMPTIONS, limitations: MODEL_LIMITATIONS,
  };
}
