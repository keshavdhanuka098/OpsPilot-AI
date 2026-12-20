import { BASE_GRAPH } from "../data/infrastructure";
import { SCENARIOS } from "../data/scenarios";
import {
  buildReport, buildRecommendations, compareImprovements, computeResilienceScore, detectWeaknesses, runScan, simulate,
} from "../engine";
import type { ResilienceReport } from "../types";
import type { PreventionApi } from "./api";

/** Mock provider: runs the deterministic frontend engine against synthetic fixtures. No network. */
export class MockPreventionProvider implements PreventionApi {
  readonly mode = "mock" as const;
  readonly label = "Mock provider · synthetic fixtures";
  private reports = new Map<string, ResilienceReport>();

  async scan(req: Parameters<PreventionApi["scan"]>[0] = {}) {
    return runScan(BASE_GRAPH, SCENARIOS, req.scoreConfig);
  }
  async listScenarios() {
    return SCENARIOS;
  }
  async simulate(req: Parameters<PreventionApi["simulate"]>[0]) {
    const sc = SCENARIOS.find((s) => s.id === req.scenarioId);
    if (!sc) throw new Error(`Unknown scenario: ${req.scenarioId}`);
    const ids = req.appliedImprovementIds ?? [];
    const graph = ids.length ? compareImprovements(BASE_GRAPH, ids, []).improvedGraph : BASE_GRAPH;
    return simulate(graph, sc, ids);
  }
  async getWeaknesses() {
    return detectWeaknesses(BASE_GRAPH);
  }
  async getResilienceScore() {
    return computeResilienceScore(BASE_GRAPH);
  }
  async getRecommendations() {
    const w = detectWeaknesses(BASE_GRAPH);
    return buildRecommendations(BASE_GRAPH, SCENARIOS, undefined, w, computeResilienceScore(BASE_GRAPH, undefined, undefined, w));
  }
  async simulateImprovements(req: Parameters<PreventionApi["simulateImprovements"]>[0]) {
    const scenarios = req.scenarioIds?.length ? SCENARIOS.filter((s) => req.scenarioIds!.includes(s.id)) : SCENARIOS;
    return compareImprovements(BASE_GRAPH, req.improvementIds, scenarios, req.scoreConfig);
  }
  async createReport(req: Parameters<PreventionApi["createReport"]>[0]) {
    const report = buildReport(BASE_GRAPH, SCENARIOS, req);
    this.reports.set(report.id, report);
    return report;
  }
  async getReport(id: string) {
    const r = this.reports.get(id);
    if (!r) throw new Error(`Report ${id} not found (mock reports live only for this session).`);
    return r;
  }
}
