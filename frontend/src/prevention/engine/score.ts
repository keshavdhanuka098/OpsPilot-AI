import type {
  CategoryScore, Deduction, InfrastructureGraph, ResilienceScore, ScoreCategoryId, ScoreConfig, ScoreConfigOverride, Weakness,
} from "../types";
import { analyse, type Analysis } from "./analysis";
import { PARALLEL_AVAILABILITY_CAP } from "./constants";
import { hasRedundancy, indexGraph, recoveryMinutes, unmitigatedDependents } from "./graph";
import { isSpof, detectWeaknesses } from "./weaknesses";

export const DEFAULT_SCORE_CONFIG: ScoreConfig = {
  weights: { availability: 0.15, concentration: 0.15, spof: 0.2, redundancy: 0.15, propagation: 0.2, recovery: 0.15 },
  targetNines: 3.5,
  severityPenalty: { critical: 18, high: 10, medium: 5, low: 2 },
  recoveryBestMinutes: 3,
  recoveryWorstMinutes: 60,
};

export function resolveScoreConfig(o?: ScoreConfigOverride): ScoreConfig {
  const d = DEFAULT_SCORE_CONFIG;
  const weights = { ...d.weights };
  for (const [k, v] of Object.entries(o?.weights ?? {})) if (typeof v === "number" && v >= 0) weights[k as ScoreCategoryId] = v;
  if (Object.values(weights).every((w) => w === 0)) Object.assign(weights, d.weights);
  return {
    weights,
    targetNines: o?.targetNines && o.targetNines > 0 ? o.targetNines : d.targetNines,
    severityPenalty: { ...d.severityPenalty, ...(o?.severityPenalty ?? {}) },
    recoveryBestMinutes: o?.recoveryBestMinutes ?? d.recoveryBestMinutes,
    recoveryWorstMinutes: Math.max((o?.recoveryBestMinutes ?? d.recoveryBestMinutes) + 1, o?.recoveryWorstMinutes ?? d.recoveryWorstMinutes),
  };
}

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
const r1 = (v: number) => Math.round(v * 10) / 10;
const pctStr = (v: number) => `${(v * 100).toFixed(2)}%`;

export function ratingFor(score: number): ResilienceScore["rating"] {
  return score >= 85 ? "Resilient" : score >= 70 ? "Robust" : score >= 55 ? "Moderate" : score >= 40 ? "Exposed" : "Fragile";
}

export const FORMULA = "overall = Σ (category weight × category score) ÷ Σ weights, each category scored 0–100";

export function overallFrom(categories: { weight: number; score: number }[]): number {
  const w = categories.reduce((s, c) => s + c.weight, 0) || 1;
  return r1(categories.reduce((s, c) => s + c.weight * c.score, 0) / w);
}

export function computeResilienceScore(
  graph: InfrastructureGraph,
  override?: ScoreConfigOverride,
  analysis: Analysis = analyse(graph),
  weaknesses: Weakness[] = detectWeaknesses(graph, analysis),
): ResilienceScore {
  const config = resolveScoreConfig(override);
  const idx = indexGraph(graph);
  const label = (id: string) => idx.nodes.get(id)?.label ?? id;
  const N = graph.nodes.length;
  const totalCrit = graph.nodes.reduce((s, n) => s + n.criticality, 0) || 1;
  const totalRev = graph.journeys.reduce((s, j) => s + j.revenuePerMinute, 0) || 1;
  const cats: CategoryScore[] = [];
  const push = (c: Omit<CategoryScore, "weight">) => cats.push({ ...c, weight: config.weights[c.id] });

  /* Availability ---------------------------------------------------- */
  const effA = (id: string) => {
    const n = idx.nodes.get(id)!;
    return hasRedundancy(n, idx) ? Math.min(PARALLEL_AVAILABILITY_CAP, 1 - (1 - n.baseAvailability) ** 2) : n.baseAvailability;
  };
  let weightedA = 0;
  const nodeShare = new Map<string, number>();
  for (const j of graph.journeys) {
    const a = j.required.reduce((p, id) => p * effA(id), 1);
    weightedA += (j.revenuePerMinute / totalRev) * a;
    for (const id of j.required) nodeShare.set(id, (nodeShare.get(id) ?? 0) + j.revenuePerMinute / totalRev);
  }
  const nines = -Math.log10(Math.max(1e-9, 1 - weightedA));
  const availScore = 100 * clamp01(nines / config.targetNines);
  const unavail = [...nodeShare.entries()].map(([id, share]) => ({ id, u: (1 - effA(id)) * share })).sort((a, b) => b.u - a.u);
  const uSum = unavail.reduce((s, x) => s + x.u, 0) || 1;
  push({
    id: "availability", label: "Service availability", score: r1(availScore),
    method: `Series availability along each user journey (redundant components counted in parallel), revenue-weighted, converted to "nines" and compared with a ${config.targetNines}-nines target.`,
    summary: `Revenue-weighted journey availability ${pctStr(weightedA)} (${nines.toFixed(2)} nines) against a ${config.targetNines}-nines target. Availability inputs are assumptions.`,
    deductions: unavail.slice(0, 3).filter((x) => x.u > 0).map((x) => ({
      reason: `${label(x.id)} assumed ${pctStr(effA(x.id))} available on revenue-bearing journeys`,
      points: r1(((100 - availScore) * x.u) / uSum), componentIds: [x.id],
    })),
    opportunities: unavail.slice(0, 2).filter((x) => !hasRedundancy(idx.nodes.get(x.id)!, idx)).map((x) => `Add redundancy to ${label(x.id)}, the weakest link on the order path.`),
  });

  /* Dependency concentration ---------------------------------------- */
  const exposures = graph.nodes
    .map((n) => ({ id: n.id, e: hasRedundancy(n, idx) ? 0 : unmitigatedDependents(idx, n.id).length / Math.max(1, N - 1) }))
    .sort((a, b) => b.e - a.e || a.id.localeCompare(b.id));
  const top = exposures.slice(0, 2);
  const concIndex = top.reduce((s, x) => s + x.e, 0) / Math.max(1, top.length);
  push({
    id: "concentration", label: "Dependency concentration", score: r1(100 * (1 - concIndex)),
    method: "Mean share of other components that sit behind the two most-depended-on unprotected components.",
    summary: `The two most concentrated components expose ${Math.round(concIndex * 100)}% of the platform on average.`,
    deductions: top.filter((x) => x.e > 0).map((x) => ({
      reason: `${Math.round(x.e * 100)}% of components depend on ${label(x.id)} through unprotected hard calls`,
      points: r1((100 * x.e) / top.length), componentIds: [x.id, ...unmitigatedDependents(idx, x.id)],
    })),
    opportunities: top.filter((x) => x.e > 0).map((x) => `Reduce exposure to ${label(x.id)} with redundancy, circuit breakers or fallbacks.`),
  });

  /* Single points of failure ----------------------------------------- */
  const spofs = weaknesses.filter(isSpof);
  const penalty = spofs.reduce((s, w) => s + config.severityPenalty[w.severity], 0);
  push({
    id: "spof", label: "Single points of failure", score: r1(Math.max(0, 100 - penalty)),
    method: `100 minus a penalty per detected single point of failure (${Object.entries(config.severityPenalty).map(([k, v]) => `${k} ${v}`).join(", ")}).`,
    summary: spofs.length ? `${spofs.length} single point(s) of failure detected by graph analysis.` : "No single points of failure detected.",
    deductions: spofs.map((w): Deduction => ({ reason: `${w.componentName}: ${w.title.toLowerCase()} (${w.severity})`, points: config.severityPenalty[w.severity], componentIds: [w.componentId] })),
    opportunities: spofs.slice(0, 3).map((w) => `${w.componentName}: ${w.recommendedAction}`),
  });

  /* Redundancy ----------------------------------------------------------- */
  const covered = graph.nodes.filter((n) => hasRedundancy(n, idx)).reduce((s, n) => s + n.criticality, 0);
  const lacking = graph.nodes.filter((n) => !hasRedundancy(n, idx)).sort((a, b) => b.criticality - a.criticality || a.id.localeCompare(b.id));
  push({
    id: "redundancy", label: "Redundancy", score: r1((100 * covered) / totalCrit),
    method: "Criticality-weighted share of components with a second instance, standby, secondary provider or fallback on every hard call.",
    summary: `${graph.nodes.length - lacking.length} of ${N} components have redundancy.`,
    deductions: lacking.slice(0, 4).map((n) => ({ reason: `${n.label} has no redundancy`, points: r1((100 * n.criticality) / totalCrit), componentIds: [n.id] })),
    opportunities: lacking.slice(0, 3).map((n) => `Add redundancy to ${n.label}.`),
  });

  /* Failure propagation containment ---------------------------------------- */
  type Row = { id: string; name: string; crit: number; loss: number; text: string };
  const sweepRows: Row[] = graph.nodes.map((n) => {
    const loss = analysis.sweeps.get(n.id)!.impact.revenueAtRiskPct;
    return { id: n.id, name: n.label, crit: n.criticality, loss, text: `${n.label} outage puts ${Math.round(loss * 100)}% of throughput at risk` };
  });
  if (analysis.spike) {
    const loss = analysis.spike.impact.revenueAtRiskPct;
    sweepRows.push({ id: analysis.spikeEntryId!, name: "3× traffic surge", crit: 1, loss, text: `A 3× traffic surge puts ${Math.round(loss * 100)}% of throughput at risk` });
  }
  const rowCrit = sweepRows.reduce((s, r) => s + r.crit, 0) || 1;
  const meanLoss = sweepRows.reduce((s, r) => s + r.crit * r.loss, 0) / rowCrit;
  const worst = [...sweepRows].sort((a, b) => b.crit * b.loss - a.crit * a.loss || a.id.localeCompare(b.id)).slice(0, 3);
  push({
    id: "propagation", label: "Failure propagation", score: r1(100 * (1 - meanLoss)),
    method: "Each component is failed in turn, plus a 3× traffic surge, on graph copies; score is 100 minus the criticality-weighted mean share of revenue throughput lost.",
    summary: `A single failure or surge costs ${Math.round(meanLoss * 100)}% of revenue throughput on average (simulated).`,
    deductions: worst.filter((r) => r.loss > 0).map((r) => ({
      reason: r.text, points: r1((100 * r.crit * r.loss) / rowCrit), componentIds: [r.id],
    })),
    opportunities: worst.filter((r) => r.loss > 0.3).map((r) => `Contain the blast radius of ${r.name}.`),
  });

  /* Recovery capability -------------------------------------------------------- */
  const span = config.recoveryWorstMinutes - config.recoveryBestMinutes;
  const meanRec = graph.nodes.reduce((s, n) => s + n.criticality * recoveryMinutes(n), 0) / totalCrit;
  const slow = graph.nodes.filter((n) => recoveryMinutes(n) > config.recoveryBestMinutes).sort((a, b) => b.criticality * recoveryMinutes(b) - a.criticality * recoveryMinutes(a));
  push({
    id: "recovery", label: "Recovery capability", score: r1(100 * clamp01((config.recoveryWorstMinutes - meanRec) / span)),
    method: `Criticality-weighted mean recovery time mapped linearly: ${config.recoveryBestMinutes} min = 100, ${config.recoveryWorstMinutes} min = 0. Failover or a secondary provider counts as ${config.recoveryBestMinutes} min.`,
    summary: `Weighted mean assumed recovery time is ${meanRec.toFixed(1)} minutes.`,
    deductions: slow.slice(0, 3).map((n) => ({
      reason: `${n.label} assumed to take ${recoveryMinutes(n)} min to recover`,
      points: r1((100 * n.criticality * (recoveryMinutes(n) - config.recoveryBestMinutes)) / totalCrit / span), componentIds: [n.id],
    })),
    opportunities: slow.slice(0, 2).map((n) => `Shorten recovery of ${n.label} with failover or a fallback path.`),
  });

  const order: ScoreCategoryId[] = ["availability", "concentration", "spof", "redundancy", "propagation", "recovery"];
  const categories = order.map((id) => cats.find((c) => c.id === id)!);
  const overall = overallFrom(categories);
  return {
    overall, rating: ratingFor(overall), categories, config, formula: FORMULA,
    notice: "Simulated score from a synthetic topology and stated assumptions. Not a production measurement.",
  };
}
