import type { InfrastructureGraph, Scenario, SimulationResult } from "../types";
import { STANDARD_SPIKE_MULTIPLIER } from "./constants";
import { entryNodeIds, indexGraph } from "./graph";
import { simulate } from "./simulate";

export function outageScenarioFor(nodeId: string, label: string): Scenario {
  return {
    id: `sweep-${nodeId}`, title: `${label} outage (sweep)`, category: "outage", magnitude: "severe",
    description: "Single-component outage used by the analysis sweep.", initialConditions: [],
    targetNodeIds: [nodeId], targetLabel: label, assumedDurationMinutes: 30, expectedConsequences: [],
    injections: [{ type: "fault", nodeId, level: 3, absorbable: true, cause: `${label} outage` }],
  };
}

export interface Analysis {
  sweeps: Map<string, SimulationResult>;
  spike: SimulationResult | null;
  spikeEntryId: string | null;
}

/** Deterministic sweeps shared by weakness detection and scoring. */
export function analyse(graph: InfrastructureGraph): Analysis {
  const sweeps = new Map<string, SimulationResult>();
  for (const n of graph.nodes) sweeps.set(n.id, simulate(graph, outageScenarioFor(n.id, n.label)));
  const idx = indexGraph(graph);
  const entry = entryNodeIds(graph, idx)
    .map((id) => idx.nodes.get(id)!)
    .sort((a, b) => b.criticality - a.criticality || a.id.localeCompare(b.id))[0];
  let spike: SimulationResult | null = null;
  if (entry) {
    spike = simulate(graph, {
      id: "sweep-spike", title: "Standard 3× traffic spike", category: "load", magnitude: "severe",
      description: "Standard load probe.", initialConditions: [], targetNodeIds: [entry.id], targetLabel: entry.label,
      assumedDurationMinutes: 25, expectedConsequences: [],
      injections: [{ type: "load", nodeId: entry.id, multiplier: STANDARD_SPIKE_MULTIPLIER, cause: "Standard load probe" }],
    });
  }
  return { sweeps, spike, spikeEntryId: entry?.id ?? null };
}
