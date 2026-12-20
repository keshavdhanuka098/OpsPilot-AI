import { useMemo } from "react";
import type { HealthState } from "../types";
import { revealedEdges, revealedStates } from "../utils/graph";
import { usePrevention } from "./PreventionContext";

/** Graph props derived from the active simulation and how far its reveal has progressed. */
export function useActiveViz(): { states?: Record<string, HealthState>; edges?: Set<string> } {
  const { activeResult, revealHop } = usePrevention();
  return useMemo(
    () => (activeResult ? { states: revealedStates(activeResult, revealHop), edges: revealedEdges(activeResult, revealHop) } : {}),
    [activeResult, revealHop],
  );
}
