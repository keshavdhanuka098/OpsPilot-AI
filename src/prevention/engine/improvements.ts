import { IMPROVEMENTS } from "../data/improvements";
import type { Improvement, InfrastructureGraph } from "../types";
import { cloneGraph, isProtected } from "./graph";

export const getImprovement = (id: string): Improvement => {
  const i = IMPROVEMENTS.find((x) => x.id === id);
  if (!i) throw new Error(`Unknown improvement: ${id}`);
  return i;
};

/** Applies improvements to an independent copy. The input graph is never modified. */
export function applyImprovements(graph: InfrastructureGraph, improvementIds: string[]): InfrastructureGraph {
  const copy = cloneGraph(graph);
  for (const id of improvementIds) {
    for (const patch of getImprovement(id).patches) {
      if (patch.op === "node") {
        const n = copy.nodes.find((x) => x.id === patch.nodeId);
        if (n) n.resilience = { ...n.resilience, ...patch.set };
      } else {
        for (const e of copy.edges) {
          const hit =
            patch.where === "hard-unprotected"
              ? e.strength === "hard" && !isProtected(e)
              : (patch.toNodeIds ?? []).includes(e.target);
          if (hit) e.protections = { ...e.protections, ...patch.set };
        }
      }
    }
  }
  return copy;
}

const RANK = { low: 0, medium: 1, high: 2 } as const;
export function combinedRisk(ids: string[]): "low" | "medium" | "high" {
  const worst = Math.max(0, ...ids.map((i) => RANK[getImprovement(i).operationalRisk]));
  const base = (["low", "medium", "high"] as const)[worst];
  // Changing several things at once is itself riskier.
  return ids.length >= 4 && base !== "high" ? (base === "low" ? "medium" : "high") : base;
}
