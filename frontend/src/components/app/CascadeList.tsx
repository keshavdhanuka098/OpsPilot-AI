import type { DependencyGraph, NodeState, ServiceId } from "../../types";
import { cn, num } from "../../lib/utils";
import { cascadeHops } from "../graph/FlowGraph";
import { StateBadge } from "./common";

/**
 * Services on the observed failure path, nearest the root cause first.
 * `states` lets a replay frame or a predicted "after" state drive the list, exactly as it drives the graph.
 */
export function CascadeList({
  graph,
  states,
  selectedId,
  onSelect,
}: {
  graph: DependencyGraph;
  states?: Partial<Record<ServiceId, NodeState>>;
  selectedId?: ServiceId | null;
  onSelect?: (id: ServiceId) => void;
}) {
  const stateOf = (id: string) => (states?.[id as ServiceId] ?? graph.services.find((s) => s.id === id)?.state ?? "unknown") as NodeState;
  const hops = cascadeHops(graph.rootCauseId, graph.edges, stateOf);
  const rows = graph.services.filter((s) => hops.has(s.id)).sort((a, b) => hops.get(a.id)! - hops.get(b.id)!);
  if (rows.length === 0) return null;
  return (
    <ol className="divide-y divide-line/70" aria-label="Services on the failure path, nearest the root cause first">
      {rows.map((svc) => {
        const hop = hops.get(svc.id)!;
        const state = stateOf(svc.id);
        return (
          <li key={svc.id}>
            <button
              type="button"
              onClick={() => onSelect?.(svc.id)}
              disabled={!onSelect}
              aria-current={selectedId === svc.id ? "true" : undefined}
              className={cn("flex w-full items-center gap-3 px-5 py-3 text-left transition-colors enabled:hover:bg-ivory/[0.03]", selectedId === svc.id && "bg-ivory/[0.04]")}
            >
              <span className={cn("grid h-6 w-6 shrink-0 place-items-center rounded-full border font-mono text-[11px]", hop === 0 ? "border-gold bg-gold font-semibold text-obsidian" : "border-warning/60 text-warning")} aria-hidden="true">
                {hop === 0 ? "R" : hop}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[13.5px] text-ivory">{svc.name}</span>
                <span className="block text-[11.5px] text-mute">{hop === 0 ? "Root cause" : `Hop ${hop} from the root cause`} · {num(svc.metrics.errorRate, "% errors", 1)}</span>
              </span>
              <StateBadge state={state} />
            </button>
          </li>
        );
      })}
    </ol>
  );
}
