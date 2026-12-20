import type { InfrastructureGraph, Severity, Weakness, WeaknessType } from "../types";
import { WEAKNESS_LOSS_THRESHOLDS } from "./constants";
import { analyse, type Analysis } from "./analysis";
import { hasRedundancy, indexGraph, isProtected, unmitigatedDependents } from "./graph";

export const SPOF_TYPES: WeaknessType[] = ["single_point_of_failure", "database_no_failover", "external_no_fallback", "missing_redundancy"];
export const isSpof = (w: Weakness) => SPOF_TYPES.includes(w.type);
export const isCriticalSpof = (w: Weakness) => isSpof(w) && (w.severity === "critical" || w.severity === "high");

const ORDER: Severity[] = ["low", "medium", "high", "critical"];
const bump = (s: Severity, min: Severity): Severity => (ORDER.indexOf(s) < ORDER.indexOf(min) ? min : s);
const cap = (s: Severity, max: Severity): Severity => (ORDER.indexOf(s) > ORDER.indexOf(max) ? max : s);
export const severityFromLoss = (p: number): Severity =>
  p >= WEAKNESS_LOSS_THRESHOLDS.critical ? "critical" : p >= WEAKNESS_LOSS_THRESHOLDS.high ? "high" : p >= WEAKNESS_LOSS_THRESHOLDS.medium ? "medium" : "low";

const pct = (p: number) => `${Math.round(p * 100)}%`;

export function detectWeaknesses(graph: InfrastructureGraph, analysis: Analysis = analyse(graph)): Weakness[] {
  const idx = indexGraph(graph);
  const label = (id: string) => idx.nodes.get(id)?.label ?? id;
  const N = graph.nodes.length;
  const out = new Map<string, Weakness>();
  const add = (w: Weakness) => { if (!out.has(w.id)) out.set(w.id, w); };

  for (const n of graph.nodes) {
    const sweep = analysis.sweeps.get(n.id)!;
    const loss = sweep.impact.revenueAtRiskPct;
    const sev = severityFromLoss(loss);
    const callers = idx.incoming.get(n.id) ?? [];
    const dependents = unmitigatedDependents(idx, n.id);
    const redundant = hasRedundancy(n, idx);
    const downstream = sweep.nodes.filter((s) => s.nodeId !== n.id && (s.state === "failed" || s.state === "degraded")).map((s) => s.nodeId);
    const lossEvidence = `Simulated outage puts ${pct(loss)} of revenue throughput at risk.`;

    if (n.kind === "database" && !n.resilience.failover) {
      add({
        id: `database_no_failover:${n.id}`, componentId: n.id, componentName: n.label, type: "database_no_failover",
        severity: bump(sev, "high"), title: "Critical database without failover",
        explanation: `${n.label} is a single primary with no standby. Its loss stops every service that reads or writes to it.`,
        affectedServiceIds: dependents, recommendedAction: "Add a standby with automatic failover and rehearse promotion regularly.",
        evidence: [lossEvidence, `${dependents.length} services fail hard through unprotected dependencies.`, `Assumed recovery time without failover: ${n.mttrMinutes} min.`],
      });
    } else if (n.external && callers.length > 0 && !redundant) {
      add({
        id: `external_no_fallback:${n.id}`, componentId: n.id, componentName: n.label, type: "external_no_fallback",
        severity: bump(sev, "medium"), title: "External dependency without fallback",
        explanation: `${n.label} is operated by a third party and has no fallback provider or cached alternative. Its outage or timeouts pass straight through to callers.`,
        affectedServiceIds: dependents, recommendedAction: n.kind === "gateway" ? "Contract a secondary provider and route to it on failure." : "Serve cached or rules-based results when the provider is unavailable.",
        evidence: [lossEvidence, `Callers: ${callers.map((e) => label(e.source)).join(", ")}.`],
      });
    } else if (!redundant && dependents.length > 0) {
      add({
        id: `single_point_of_failure:${n.id}`, componentId: n.id, componentName: n.label, type: "single_point_of_failure",
        severity: sev, title: "Single point of failure",
        explanation: `${n.label} runs as one instance and ${dependents.length} service(s) depend on it through hard, unprotected calls.`,
        affectedServiceIds: dependents, recommendedAction: "Run at least two instances across failure domains behind one endpoint.",
        evidence: [lossEvidence, `Depended on by: ${dependents.map(label).join(", ")}.`],
      });
    } else if (!redundant && callers.length > 0) {
      add({
        id: `missing_redundancy:${n.id}`, componentId: n.id, componentName: n.label, type: "missing_redundancy",
        severity: cap(sev, "medium"), title: "Missing redundancy",
        explanation: `${n.label} has no second instance or standby. Callers tolerate its loss only through soft dependencies.`,
        affectedServiceIds: callers.map((e) => e.source), recommendedAction: "Add a second instance or cluster the component.",
        evidence: [lossEvidence],
      });
    }

    const exposure = dependents.length / Math.max(1, N - 1);
    if (!redundant && (exposure >= 0.4 || callers.length >= 3)) {
      add({
        id: `dependency_concentration:${n.id}`, componentId: n.id, componentName: n.label, type: "dependency_concentration",
        severity: exposure >= 0.6 ? "high" : "medium", title: "Excessive dependency concentration",
        explanation: `${dependents.length} of ${N - 1} other components sit behind ${n.label} through unprotected hard dependencies.`,
        affectedServiceIds: dependents, recommendedAction: "Reduce what depends on it directly: add redundancy, or put circuit breakers and fallbacks on the calls.",
        evidence: [`Exposure ${pct(exposure)} of other components.`, `${callers.length} direct callers.`],
      });
    }
    const outgoing = idx.outgoing.get(n.id) ?? [];
    const unprotectedOut = outgoing.filter((e) => !isProtected(e));
    if (unprotectedOut.length >= 4) {
      add({
        id: `dependency_concentration:${n.id}`, componentId: n.id, componentName: n.label, type: "dependency_concentration",
        severity: "medium", title: "High dependency fan-out",
        explanation: `${n.label} calls ${unprotectedOut.length} dependencies with no circuit breaker or fallback, so any one of them can slow or break it.`,
        affectedServiceIds: [n.id, ...unmitigatedDependents(idx, n.id)], recommendedAction: "Protect outgoing calls with circuit breakers and fallbacks.",
        evidence: [`Unprotected dependencies: ${unprotectedOut.map((e) => label(e.target)).join(", ")}.`],
      });
    }

    if (downstream.length >= 3) {
      add({
        id: `cascade_amplifier:${n.id}`, componentId: n.id, componentName: n.label, type: "cascade_amplifier",
        severity: bump(sev, "high"), title: "Cascade amplifier",
        explanation: `A single failure of ${n.label} degrades or fails ${downstream.length} other components.`,
        affectedServiceIds: downstream, recommendedAction: "Contain the blast radius: add redundancy at this component and protect the calls that reach it.",
        evidence: [`Affected in simulation: ${downstream.map(label).join(", ")}.`, lossEvidence],
      });
    }

    const weakCallEdges = outgoing.filter((e) => e.strength === "hard" && !isProtected(e) && !hasRedundancy(idx.nodes.get(e.target)!, idx));
    if (weakCallEdges.length > 0) {
      add({
        id: `missing_circuit_breaker:${n.id}`, componentId: n.id, componentName: n.label, type: "missing_circuit_breaker",
        severity: weakCallEdges.length > 1 ? "medium" : "low", title: "Synchronous calls without circuit breaker",
        explanation: `${n.label} waits on ${weakCallEdges.map((e) => label(e.target)).join(", ")} with no circuit breaker, so a slow or failed dependency is passed on at full strength.`,
        affectedServiceIds: [n.id, ...unmitigatedDependents(idx, n.id)], recommendedAction: "Add circuit breakers with sensible timeouts to these calls.",
        evidence: weakCallEdges.map((e) => `${label(e.source)} → ${label(e.target)} (${e.strength}, no protection)`),
      });
    }

    if (n.kind === "queue" && !n.resilience.queueIsolation && callers.length >= 2) {
      add({
        id: `shared_queue_coupling:${n.id}`, componentId: n.id, componentName: n.label, type: "shared_queue_coupling",
        severity: "medium", title: "Shared queue without isolation",
        explanation: `${callers.length} producers share ${n.label}. A failure or backlog from one affects all of them.`,
        affectedServiceIds: [...new Set([...callers.map((e) => e.source), ...dependents])],
        recommendedAction: "Isolate producers with separate partitions and a dead-letter queue.",
        evidence: [`Producers: ${callers.map((e) => label(e.source)).join(", ")}.`],
      });
    }
  }

  const spike = analysis.spike;
  if (spike && analysis.spikeEntryId) {
    const entry = idx.nodes.get(analysis.spikeEntryId)!;
    const hit = spike.nodes.filter((s) => s.level >= 2);
    if (!entry.resilience.rateLimit && hit.length > 0) {
      add({
        id: `unbounded_load:${entry.id}`, componentId: entry.id, componentName: entry.label, type: "unbounded_load",
        severity: spike.counts.failed > 0 ? "high" : "medium", title: "No rate limiting at the entry point",
        explanation: `${entry.label} admits traffic without a cap. A 3× surge pushes ${hit.length} component(s) past capacity.`,
        affectedServiceIds: hit.map((s) => s.nodeId), recommendedAction: "Introduce rate limiting or load shedding at the entry point.",
        evidence: [`3× load probe: ${spike.counts.failed} failed, ${spike.counts.degraded} degraded.`],
      });
    }
    for (const n of graph.nodes) {
      const callers = idx.incoming.get(n.id) ?? [];
      const s = spike.nodes.find((x) => x.nodeId === n.id)!;
      if (n.kind === "database" && !n.resilience.connectionPool && callers.length >= 2 && s.level >= 2) {
        add({
          id: `connection_exhaustion:${n.id}`, componentId: n.id, componentName: n.label, type: "connection_exhaustion",
          severity: s.level === 3 ? "high" : "medium", title: "Connection exhaustion risk",
          explanation: `${callers.length} services open connections to ${n.label} directly. Under a 3× surge it reaches ${s.state}.`,
          affectedServiceIds: unmitigatedDependents(idx, n.id), recommendedAction: "Put a connection pooler in front of the database.",
          evidence: [`3× load probe leaves ${n.label} ${s.state}.`, s.reason],
        });
      }
    }
  }

  return [...out.values()].sort((a, b) => ORDER.indexOf(b.severity) - ORDER.indexOf(a.severity) || a.id.localeCompare(b.id));
}
