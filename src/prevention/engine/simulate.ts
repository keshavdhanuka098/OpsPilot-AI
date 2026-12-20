import type {
  HealthState, ImpactSeverity, InfraEdge, InfraNode, InfrastructureGraph, JourneyImpact, Level,
  NodeSimState, PropagationPath, PropagationWave, Scenario, SimulationResult,
} from "../types";
import {
  CIRCUIT_BREAKER_REDUCTION, FALLBACK_REDUCTION, FAILOVER_ABSORPTION, FALLBACK_PROVIDER_ABSORPTION,
  HARD_PROPAGATION, JOURNEY_FACTOR, LEVEL_STATE, MODEL_ASSUMPTIONS, OPTIONAL_PENALTY,
  QUEUE_ISOLATION_REDUCTION, RATE_LIMIT_CAP, REPLICA_ABSORPTION, SEVERITY_THRESHOLDS,
  SOFT_PROPAGATION, UTILISATION,
} from "./constants";
import { capacityOf, cloneGraph, entryNodeIds, fingerprint, indexGraph, recoveryMinutes } from "./graph";

const clamp = (n: number): Level => Math.max(0, Math.min(3, Math.round(n))) as Level;
const stateName = (l: number) => LEVEL_STATE[clamp(l)].replace("_", " ");

/** Level a caller reaches when `target` is at `targetLevel`, after edge protections. */
export function propagate(edge: InfraEdge, targetLevel: Level, target: InfraNode): Level {
  const base = (edge.strength === "hard" ? HARD_PROPAGATION : SOFT_PROPAGATION)[targetLevel];
  return clamp(base - protectionReduction(edge, target));
}

export function protectionReduction(edge: InfraEdge, target: InfraNode): number {
  let r = 0;
  if (edge.protections.circuitBreaker) r += CIRCUIT_BREAKER_REDUCTION;
  if (edge.protections.fallback) r += FALLBACK_REDUCTION;
  if (target.kind === "queue" && target.resilience.queueIsolation) r += QUEUE_ISOLATION_REDUCTION;
  return r;
}

/** How many impact levels a node's own redundancy removes from a fault, and why. */
export function absorption(n: InfraNode): { reduction: number; mechanism: string } {
  const r = n.resilience;
  let reduction = 0;
  let mechanism = "";
  if (r.replicas >= 2) { reduction = REPLICA_ABSORPTION; mechanism = `${r.replicas} replicas`; }
  if (r.fallbackProvider && FALLBACK_PROVIDER_ABSORPTION > reduction) { reduction = FALLBACK_PROVIDER_ABSORPTION; mechanism = "secondary provider"; }
  if (r.failover && FAILOVER_ABSORPTION > reduction) { reduction = FAILOVER_ABSORPTION; mechanism = "automatic failover"; }
  return { reduction, mechanism };
}

const money = (v: number, cur: string) => `${cur === "USD" ? "$" : cur + " "}${Math.round(v).toLocaleString("en-US")}`;

/**
 * Deterministic failure simulation. Always runs on an independent deep copy of the graph;
 * the graph passed in is never read after cloning and never modified.
 */
export function simulate(source: InfrastructureGraph, scenario: Scenario, appliedImprovementIds: string[] = []): SimulationResult {
  const graph = cloneGraph(source); // independent simulation state
  const idx = indexGraph(graph);
  const ids = graph.nodes.map((n) => n.id);
  const edgesSorted = [...graph.edges].sort((a, b) => a.id.localeCompare(b.id));
  const label = (id: string) => idx.nodes.get(id)?.label ?? id;

  const own = new Map<string, { level: Level; reason: string }>();
  const mitigations: string[] = [];
  const setOwn = (id: string, level: Level, reason: string) => {
    if (level > (own.get(id)?.level ?? 0)) own.set(id, { level, reason });
  };

  /* 1. Inject faults ------------------------------------------------ */
  const latencyTouched: InfraEdge[] = [];
  for (const inj of scenario.injections) {
    if (inj.type === "fault") {
      const node = idx.nodes.get(inj.nodeId);
      if (!node) continue;
      let lvl: Level = inj.level;
      let reason = inj.cause;
      if (inj.absorbable) {
        const { reduction, mechanism } = absorption(node);
        if (reduction > 0) {
          lvl = clamp(inj.level - reduction);
          reason = `${inj.cause}; absorbed by ${mechanism}`;
          mitigations.push(`${node.label}: ${mechanism} reduced the fault from ${stateName(inj.level)} to ${stateName(lvl)}.`);
        }
      }
      setOwn(node.id, lvl, reason);
    } else if (inj.type === "latency") {
      for (const e of graph.edges) {
        if (inj.edgeIds === "all" || inj.edgeIds.includes(e.id)) {
          e.baseLatencyMs += inj.addedMs; // applied to the simulation copy only
          latencyTouched.push(e);
        }
      }
    }
  }
  const latencyEdgeIds = new Set<string>();
  for (const e of latencyTouched) {
    const total = e.baseLatencyMs;
    const raw: Level = total >= e.timeoutMs ? 3 : total > e.budgetMs ? 2 : total > 0.75 * e.budgetMs ? 1 : 0;
    if (raw === 0) continue;
    const cand = propagate(e, raw, idx.nodes.get(e.target)!);
    if (cand > 0) {
      setOwn(e.source, cand, `${label(e.source)} → ${label(e.target)} now takes ${total} ms (budget ${e.budgetMs} ms)`);
      latencyEdgeIds.add(e.id);
    }
  }

  /* 2. Load ---------------------------------------------------------- */
  const loadInjs = scenario.injections.filter((i): i is Extract<typeof i, { type: "load" }> => i.type === "load");
  if (loadInjs.length) {
    const load = new Map<string, number>(ids.map((id) => [id, 1]));
    for (const inj of loadInjs) {
      const node = idx.nodes.get(inj.nodeId);
      if (!node) continue;
      let admitted = inj.multiplier;
      if (node.resilience.rateLimit && inj.multiplier > RATE_LIMIT_CAP) {
        admitted = RATE_LIMIT_CAP;
        mitigations.push(`${node.label}: rate limiting capped admitted traffic at ${RATE_LIMIT_CAP}× (offered ${inj.multiplier}×).`);
      }
      load.set(node.id, Math.max(load.get(node.id)!, admitted));
    }
    for (let i = 0; i <= ids.length; i++) {
      let changed = false;
      for (const e of edgesSorted) {
        const src = load.get(e.source)!;
        const cand = 1 + (src - 1) * e.loadFactor;
        if (cand > load.get(e.target)! + 1e-9) { load.set(e.target, cand); changed = true; }
      }
      if (!changed) break;
    }
    for (const n of graph.nodes) {
      const m = load.get(n.id)!;
      if (m <= 1) continue;
      const cap = capacityOf(n);
      const util = m / cap;
      const lvl: Level = util >= UTILISATION.failed ? 3 : util >= UTILISATION.degraded ? 2 : util >= UTILISATION.atRisk ? 1 : 0;
      if (lvl > 0) setOwn(n.id, lvl, `Load ${m.toFixed(2)}× normal against capacity ${cap.toFixed(2)}× (${Math.round(util * 100)}% utilised)`);
    }
  }

  /* 3. Propagate to fixpoint ----------------------------------------- */
  const level = new Map<string, Level>(ids.map((id) => [id, own.get(id)?.level ?? 0]));
  const cause = new Map<string, { nodeId: string; edgeId: string }>();
  for (let i = 0; i <= ids.length; i++) {
    let changed = false;
    for (const e of edgesSorted) {
      const cand = propagate(e, level.get(e.target)!, idx.nodes.get(e.target)!);
      if (cand > level.get(e.source)!) {
        level.set(e.source, cand);
        cause.set(e.source, { nodeId: e.target, edgeId: e.id });
        changed = true;
      }
    }
    if (!changed) break;
  }

  for (const e of edgesSorted) {
    const t = idx.nodes.get(e.target)!;
    const tl = level.get(e.target)!;
    if (tl === 0) continue;
    const base = (e.strength === "hard" ? HARD_PROPAGATION : SOFT_PROPAGATION)[tl];
    const actual = propagate(e, tl, t);
    if (base > 0 && actual < base) {
      const parts = [
        e.protections.circuitBreaker && "circuit breaker",
        e.protections.fallback && "fallback",
        t.kind === "queue" && t.resilience.queueIsolation && "queue isolation",
      ].filter(Boolean).join(" + ");
      mitigations.push(`${parts} on ${label(e.source)} → ${label(e.target)} held ${label(e.source)} at ${stateName(actual)} instead of ${stateName(base)}.`);
    }
  }

  const hops = new Map<string, number>();
  const hopOf = (id: string, depth = 0): number => {
    if (hops.has(id)) return hops.get(id)!;
    const c = cause.get(id);
    const h = !c || depth > ids.length ? 0 : hopOf(c.nodeId, depth + 1) + 1;
    hops.set(id, h);
    return h;
  };

  /* 4. Reachability / isolation -------------------------------------- */
  const served = (id: string) => level.get(id)! < 3;
  const reached = new Set<string>();
  const queue: string[] = [];
  for (const id of entryNodeIds(graph, idx)) if (served(id)) { reached.add(id); queue.push(id); }
  while (queue.length) {
    const cur = queue.shift()!;
    for (const e of idx.outgoing.get(cur) ?? []) {
      if (!reached.has(e.target)) {
        reached.add(e.target);
        if (served(e.target)) queue.push(e.target);
      }
    }
  }
  let maxHop = 0;
  for (const id of ids) if (level.get(id)! > 0) maxHop = Math.max(maxHop, hopOf(id));

  const nodes: NodeSimState[] = graph.nodes.map((n) => {
    const lvl = level.get(n.id)!;
    const c = cause.get(n.id) ?? null;
    if (!reached.has(n.id) && lvl <= 1) {
      return {
        nodeId: n.id, state: "isolated" as HealthState, level: lvl,
        hop: lvl > 0 ? hopOf(n.id) : maxHop + 1, origin: "unreachable" as const, causedBy: null,
        reason: "Operational, but no serving entry point can reach it any more.",
      };
    }
    if (lvl === 0) return { nodeId: n.id, state: "healthy" as HealthState, level: 0 as Level, hop: null, origin: "unaffected" as const, causedBy: null, reason: "" };
    const o = own.get(n.id);
    const propagated = c !== null;
    return {
      nodeId: n.id, state: LEVEL_STATE[lvl], level: lvl, hop: hopOf(n.id),
      origin: propagated ? ("propagated" as const) : ("injected" as const),
      causedBy: c,
      reason: propagated
        ? `${label(c!.nodeId)} is ${stateName(level.get(c!.nodeId)!)} and ${label(n.id)} depends on it (${idx.outgoing.get(n.id)!.find((e) => e.id === c!.edgeId)?.strength} dependency).`
        : o?.reason ?? "",
    };
  });
  const byId = new Map(nodes.map((s) => [s.nodeId, s]));

  /* 5. Waves and paths ------------------------------------------------ */
  const waveMap = new Map<number, { nodeIds: string[]; edgeIds: string[] }>();
  for (const s of nodes) {
    if (s.hop === null) continue;
    const w = waveMap.get(s.hop) ?? { nodeIds: [], edgeIds: [] };
    w.nodeIds.push(s.nodeId);
    if (s.causedBy) w.edgeIds.push(s.causedBy.edgeId);
    if (s.hop === 0) for (const e of graph.edges) if (latencyEdgeIds.has(e.id) && e.source === s.nodeId) w.edgeIds.push(e.id);
    waveMap.set(s.hop, w);
  }
  const waves: PropagationWave[] = [...waveMap.entries()].sort((a, b) => a[0] - b[0]).map(([hop, w]) => ({ hop, ...w }));
  const propagationEdgeIds = [...new Set(waves.flatMap((w) => w.edgeIds))].sort();

  const causesOther = new Set([...cause.values()].map((c) => c.nodeId));
  const buildPath = (terminal: string): PropagationPath => {
    const chain = [terminal];
    const edgeIds: string[] = [];
    let cur = terminal;
    for (let g = 0; g <= ids.length && cause.has(cur); g++) {
      const c = cause.get(cur)!;
      edgeIds.push(c.edgeId);
      chain.push(c.nodeId);
      cur = c.nodeId;
    }
    const nodeIds = chain.reverse();
    return {
      id: nodeIds.join(">"), nodeIds, edgeIds: edgeIds.reverse(), terminalNodeId: terminal,
      terminalState: byId.get(terminal)!.state, hops: nodeIds.length - 1,
      customerFacing: idx.nodes.get(terminal)!.entryPoint,
      label: nodeIds.map(label).join(" → "),
    };
  };
  const minLevel = nodes.some((s) => s.level >= 2 && s.causedBy) ? 2 : 1;
  const paths = nodes
    .filter((s) => s.causedBy && s.level >= minLevel && !causesOther.has(s.nodeId) && s.state !== "isolated")
    .map((s) => buildPath(s.nodeId))
    .sort((a, b) => (LEVEL_STATE.indexOf(b.terminalState) - LEVEL_STATE.indexOf(a.terminalState)) || (b.hops - a.hops) || a.id.localeCompare(b.id));

  /* 6. Business impact ------------------------------------------------ */
  const journeys: JourneyImpact[] = graph.journeys.map((j) => {
    // The entry component's level already carries propagated impact, net of breakers and fallbacks.
    const req = JOURNEY_FACTOR[level.get(j.entryNodeId) ?? 0];
    const opt = j.optional.reduce((acc, id) => acc * OPTIONAL_PENALTY[level.get(id) ?? 0], 1);
    const capacity = req * opt;
    return { journeyId: j.id, label: j.label, capacity, lossPerMinute: j.revenuePerMinute * (1 - capacity) };
  });
  const totalRev = graph.journeys.reduce((s, j) => s + j.revenuePerMinute, 0);
  const lossPerMinute = journeys.reduce((s, j) => s + j.lossPerMinute, 0);
  const faultRecovery = scenario.injections
    .filter((i): i is Extract<typeof i, { type: "fault" }> => i.type === "fault")
    .map((i) => idx.nodes.get(i.nodeId))
    .filter((n): n is InfraNode => !!n)
    .map(recoveryMinutes);
  const nonFault = scenario.injections.some((i) => i.type !== "fault");
  const durationMinutes = Math.max(0, ...faultRecovery, nonFault ? scenario.assumedDurationMinutes : 0) || scenario.assumedDurationMinutes;
  const pct = totalRev ? lossPerMinute / totalRev : 0;
  const impact = {
    journeys, totalRevenuePerMinute: totalRev, lossPerMinute, revenueAtRiskPct: pct,
    durationMinutes, estimatedLoss: lossPerMinute * durationMinutes, currency: graph.currency,
  };
  const severity: ImpactSeverity =
    pct >= SEVERITY_THRESHOLDS.critical ? "critical" : pct >= SEVERITY_THRESHOLDS.major ? "major" : pct >= SEVERITY_THRESHOLDS.moderate ? "moderate" : "minor";

  const count = (s: HealthState) => nodes.filter((n) => n.state === s).length;
  const counts = { failed: count("failed"), degraded: count("degraded"), atRisk: count("at_risk"), isolated: count("isolated"), healthy: count("healthy") };
  const summary =
    `${scenario.title}: ${counts.failed} failed, ${counts.degraded} degraded, ${counts.atRisk} at risk, ${counts.isolated} isolated. ` +
    (impact.estimatedLoss > 0
      ? `Simulated revenue at risk ${Math.round(pct * 100)}% (about ${money(impact.estimatedLoss, graph.currency)} over ${durationMinutes} min).`
      : "No simulated revenue impact.");

  return {
    scenarioId: scenario.id, scenarioTitle: scenario.title, graphFingerprint: fingerprint(graph),
    appliedImprovementIds: [...appliedImprovementIds], simulatedGraph: graph, nodes, waves, propagationEdgeIds, paths,
    counts, impact, severity, mitigations: [...new Set(mitigations)], summary, assumptions: MODEL_ASSUMPTIONS, simulated: true,
  };
}

export const impactedCount = (r: SimulationResult) => r.counts.failed + r.counts.degraded;
export const affectedNodeIds = (r: SimulationResult) =>
  r.nodes.filter((n) => n.state === "failed" || n.state === "degraded" || n.state === "isolated" || n.state === "at_risk").map((n) => n.nodeId);
