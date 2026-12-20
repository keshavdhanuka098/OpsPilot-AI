import { IMPROVEMENTS } from "../data/improvements";
import type { Complexity, InfrastructureGraph, Recommendation, ResilienceScore, Scenario, ScoreConfigOverride, Weakness } from "../types";
import { analyse } from "./analysis";
import { applyImprovements } from "./improvements";
import { computeResilienceScore } from "./score";
import { simulate } from "./simulate";
import { detectWeaknesses } from "./weaknesses";

const COST: Record<Complexity, number> = { low: 1, medium: 1.6, high: 2.4 };

/** Recommendations are derived by applying each candidate improvement to a copy and measuring the result. */
export function buildRecommendations(
  graph: InfrastructureGraph, scenarios: Scenario[], override: ScoreConfigOverride | undefined,
  weaknesses: Weakness[], baseScore: ResilienceScore,
): Recommendation[] {
  const before = new Map(scenarios.map((s) => [s.id, simulate(graph, s)]));
  const rows: Omit<Recommendation, "rank" | "priority">[] = [];

  for (const imp of IMPROVEMENTS) {
    const improved = applyImprovements(graph, [imp.id]);
    const analysis = analyse(improved);
    const after = detectWeaknesses(improved, analysis);
    const score = computeResilienceScore(improved, override, analysis, after);
    const resolved = weaknesses.filter((w) => !after.some((x) => x.id === w.id));
    const delta = Math.round((score.overall - baseScore.overall) * 10) / 10;
    if (resolved.length === 0 && delta <= 0) continue;

    const effects = scenarios.map((s) => {
      const b = before.get(s.id)!;
      const a = simulate(improved, s, [imp.id]);
      return {
        scenarioId: s.id, lossBefore: b.impact.estimatedLoss, lossAfter: a.impact.estimatedLoss,
        impactedBefore: b.counts.failed + b.counts.degraded, impactedAfter: a.counts.failed + a.counts.degraded,
      };
    });
    const lb = effects.reduce((s, e) => s + e.lossBefore, 0);
    const la = effects.reduce((s, e) => s + e.lossAfter, 0);
    const lossCut = lb > 0 ? Math.round(((lb - la) / lb) * 100) : 0;
    const helped = effects.filter((e) => e.lossAfter < e.lossBefore).length;

    rows.push({
      id: `rec-${imp.id}`, improvementId: imp.id, title: imp.title,
      problem: resolved.length
        ? resolved.map((w) => `${w.componentName}: ${w.title.toLowerCase()}`).join("; ")
        : "Improves overall score without closing a specific weakness.",
      proposal: imp.summary,
      expectedBenefit:
        `Projected +${delta} resilience points (${baseScore.overall} → ${score.overall}); closes ${resolved.length} of ${weaknesses.length} detected weaknesses; ` +
        `simulated loss across the ${scenarios.length} tested scenarios falls ${lossCut}% (improves ${helped} of them).`,
      complexity: imp.complexity, operationalRisk: imp.operationalRisk, reversibility: imp.reversibility, effort: imp.effort,
      affectedServiceIds: [...new Set([...imp.targetNodeIds, ...resolved.flatMap((w) => w.affectedServiceIds)])].sort(),
      weaknessIds: resolved.map((w) => w.id), resolvedWeaknessIds: resolved.map((w) => w.id),
      scoreBefore: baseScore.overall, scoreAfter: score.overall, scoreDelta: delta, scenarioEffects: effects,
    });
  }

  rows.sort((a, b) => b.scoreDelta / COST[b.complexity] - a.scoreDelta / COST[a.complexity] || a.id.localeCompare(b.id));
  return rows.map((r, i) => ({ ...r, rank: i + 1, priority: i < 3 ? "P1" : i < 6 ? "P2" : "P3" }));
}
