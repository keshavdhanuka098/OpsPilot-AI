import {
  BaseEdge,
  EdgeLabelRenderer,
  Background,
  BackgroundVariant,
  Controls,
  getBezierPath,
  Handle,
  MarkerType,
  MiniMap,
  Position,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  type Edge,
  type EdgeProps,
  type Node,
  type NodeProps,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { motion } from "framer-motion";
import { memo, useEffect, useMemo } from "react";
import { STATE_META } from "../../lib/status";
import { cn, fmtAgo, num } from "../../lib/utils";
import type { DependencyGraph, NodeState, Service, ServiceId } from "../../types";
import { Tooltip } from "../ui/tooltip";

/* ------------------------------- geometry ---------------------------------- */

/*
 * Columns follow the direction of failure propagation (edge from -> to), so a cascade reads left to right:
 * sync -> pool -> api -> order -> checkout, with payment feeding checkout from below.
 */
const FULL_POS: Record<ServiceId, { x: number; y: number }> = {
  "inventory-sync": { x: 0, y: 150 },
  "database-pool": { x: 290, y: 150 },
  "inventory-api": { x: 580, y: 0 },
  "order-service": { x: 870, y: 150 },
  "payment-gateway": { x: 870, y: 330 },
  checkout: { x: 1160, y: 150 },
};
const MINI_POS: Record<ServiceId, { x: number; y: number }> = {
  "inventory-sync": { x: 0, y: 70 },
  "database-pool": { x: 166, y: 70 },
  "inventory-api": { x: 332, y: 0 },
  "order-service": { x: 498, y: 70 },
  "payment-gateway": { x: 498, y: 148 },
  checkout: { x: 664, y: 70 },
};

export type Highlights = { dependencies: boolean; rootCause: boolean; affected: boolean };

type ServiceNodeData = {
  service: Service;
  compact: boolean;
  root: boolean;
  affected: boolean;
  related: "upstream" | "downstream" | null;
  dimmed: boolean;
  selected: boolean;
  /** Distance from the root cause along the failure path (root = 0). null when not on the cascade. */
  hop: number | null;
  rootName: string | null;
} & Record<string, unknown>;
type SNode = Node<ServiceNodeData, "service">;

/* --------------------------------- node ------------------------------------ */

function Meter({ value, color }: { value: number | null; color: string }) {
  return (
    <div className="h-1 flex-1 overflow-hidden rounded-full bg-line">
      <motion.div
        className="h-full rounded-full"
        style={{ background: color }}
        animate={{ width: `${Math.min(100, value ?? 0)}%` }}
        transition={{ duration: 0.8, ease: [0.22, 1, 0.36, 1] }}
      />
    </div>
  );
}

const ServiceNode = memo(function ServiceNode({ data }: NodeProps<SNode>) {
  const { service: s, compact, root, affected, related, dimmed, selected, hop, rootName } = data;
  const meta = STATE_META[s.state];
  const hover = (
    <div className="space-y-1 text-left">
      <p className="text-[12px] font-medium text-ivory">{s.name}</p>
      <p className="text-mute">
        {s.kind} · {s.owner}
      </p>
      <p>
        Latency {num(s.metrics.latencyMs, " ms")} · Errors {num(s.metrics.errorRate, "%", 1)} · Util {num(s.metrics.utilization, "%")}
      </p>
      <p className="text-mute">Telemetry {s.lastTelemetryAt ? fmtAgo(s.lastTelemetryAt) : "never"}</p>
      {root && <p className="text-gold-pale">Root cause of the current incident</p>}
      {!root && hop != null && <p className="text-warning">Hop {hop} from the root cause{rootName ? ` (${rootName})` : ""}</p>}
      {s.note && <p className="text-gold-pale">{s.note}</p>}
    </div>
  );
  return (
    <Tooltip content={hover} side="top" className="max-w-[300px]">
      <motion.div
        role="button"
        aria-label={`${s.name}, ${meta.label}${root ? ", root cause" : hop != null ? `, hop ${hop} from the root cause` : ""}. Latency ${num(s.metrics.latencyMs, " milliseconds")}, error rate ${num(s.metrics.errorRate, " percent", 1)}.`}
        animate={{
          borderColor: selected ? "#E5D2A8" : root ? "#C9A96E" : meta.hex + (s.state === "healthy" ? "55" : "cc"),
          opacity: dimmed ? 0.32 : 1,
          boxShadow: root
            ? "0 0 0 2px rgba(201,169,110,0.55)"
            : selected
              ? "0 0 0 1px rgba(229,210,168,0.7)"
              : "0 8px 20px -14px rgba(0,0,0,0.8)",
        }}
        transition={{ duration: 0.35, ease: [0.22, 1, 0.36, 1], borderColor: { duration: 0.5, delay: (hop ?? 0) * 0.18 } }}
        className={cn(
          "relative rounded-lg border bg-charcoal",
          compact ? "w-[136px] px-3 py-2.5" : "w-[220px] p-4",
          s.state === "unknown" && "border-dashed",
        )}
      >
        <Handle type="target" position={Position.Left} className="!h-2 !w-2 !border-0 !bg-line" />
        <Handle type="source" position={Position.Right} className="!h-2 !w-2 !border-0 !bg-line" />
        {(root || affected || related) && (
          <div className="absolute -top-2.5 left-3 flex gap-1.5">
            {root && <span className="rounded bg-gold px-1.5 py-0.5 text-[10px] font-semibold text-obsidian">Root cause</span>}
            {affected && !root && !compact && <span className="rounded border border-critical/50 bg-obsidian px-1.5 py-0.5 text-[10px] font-medium text-critical">Affected</span>}
            {related && !compact && <span className="rounded border border-gold/40 bg-obsidian px-1.5 py-0.5 text-[10px] font-medium capitalize text-gold-pale">{related}</span>}
          </div>
        )}
        {hop != null && hop > 0 && (
          <span
            className="absolute -right-2 -top-2.5 grid h-5 min-w-5 place-items-center rounded-full border border-warning/60 bg-obsidian px-1 font-mono text-[10px] font-semibold text-warning"
            aria-hidden="true"
            title={`Hop ${hop} from the root cause`}
          >
            {hop}
          </span>
        )}
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <p className={cn("truncate font-medium text-ivory", compact ? "text-[12px]" : "text-[14px]")}>{s.name}</p>
            {!compact && <p className="mt-0.5 truncate text-[11px] text-mute">{s.kind}</p>}
          </div>
          <span className="mt-1 flex items-center gap-1.5">
            <span className={cn("h-2.5 w-2.5 rounded-full transition-colors duration-500", s.state === "critical" && "animate-pulse-ring")} style={{ background: meta.hex }} />
          </span>
        </div>
        {compact ? (
          <p className={cn("mt-1 text-[11px] font-medium", meta.text)}>{meta.label}</p>
        ) : (
          <>
            <p className={cn("mt-2 text-[12px] font-medium", meta.text)}>{meta.label}</p>
            <dl className="mt-3 space-y-2 font-mono text-[11px]">
              <div className="flex items-center justify-between">
                <dt className="text-mute">Latency</dt>
                <dd className="text-ivory">{num(s.metrics.latencyMs, " ms")}</dd>
              </div>
              <div className="flex items-center justify-between">
                <dt className="text-mute">Error rate</dt>
                <dd className={s.metrics.errorRate != null && s.metrics.errorRate > 2 ? "text-critical" : "text-ivory"}>{num(s.metrics.errorRate, "%", 1)}</dd>
              </div>
              <div className="flex items-center gap-2">
                <dt className="w-[52px] shrink-0 text-mute">Util</dt>
                <Meter value={s.metrics.utilization} color={meta.hex} />
                <dd className="w-9 text-right text-ivory">{num(s.metrics.utilization, "%")}</dd>
              </div>
            </dl>
          </>
        )}
      </motion.div>
    </Tooltip>
  );
});

/* --------------------------------- edge ------------------------------------ */

type EdgeData = { from: NodeState; to: NodeState; dimmed: boolean; hot: boolean; cascade: boolean; step: number; label: string | null } & Record<string, unknown>;

function PropagationEdge({ id, sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, data, markerEnd }: EdgeProps<Edge<EdgeData>>) {
  const [path, labelX, labelY] = getBezierPath({ sourceX, sourceY, sourcePosition, targetX, targetY, targetPosition });
  const d = data!;
  const color = d.cascade ? STATE_META[d.from === "healthy" ? "degraded" : d.from].hex : "#3a3f46";
  return (
    <>
      <BaseEdge
        id={id}
        path={path}
        markerEnd={markerEnd}
        className={cn(d.cascade && "rf-edge-flow")}
        style={{ stroke: color, strokeWidth: d.cascade ? 2.2 : 1.3, opacity: d.dimmed ? 0.16 : d.cascade || d.hot ? 1 : 0.7, transition: "stroke 0.5s, opacity 0.3s", animationDelay: d.cascade ? `${d.step * 180}ms, 0s` : undefined }}
      />
      {d.label && (
        <EdgeLabelRenderer>
          <span
            className="pointer-events-none absolute rounded border border-line bg-obsidian px-1.5 py-0.5 text-[10px] text-mute"
            style={{ transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)`, opacity: d.dimmed ? 0.2 : 1 }}
          >
            {d.label}
          </span>
        </EdgeLabelRenderer>
      )}
    </>
  );
}

const nodeTypes = { service: ServiceNode };
const edgeTypes = { propagation: PropagationEdge };

/* ------------------------------- helpers ----------------------------------- */

function closure(start: string, edges: { from: string; to: string }[], dir: "up" | "down") {
  const seen = new Set<string>();
  const stack = [start];
  while (stack.length) {
    const cur = stack.pop()!;
    for (const e of edges) {
      const [a, b] = dir === "up" ? [e.to, e.from] : [e.from, e.to];
      if (a === cur && !seen.has(b)) {
        seen.add(b);
        stack.push(b);
      }
    }
  }
  return seen;
}

/**
 * Hops from the root cause along the failure path (edge direction = direction of propagation).
 * Only services that are not healthy are walked, so the result describes the observed cascade, never a hypothetical one.
 */
export function cascadeHops(rootId: string | null, edges: { from: string; to: string }[], state: (id: string) => NodeState): Map<string, number> {
  const hops = new Map<string, number>();
  if (!rootId) return hops;
  hops.set(rootId, 0);
  const queue = [rootId];
  while (queue.length) {
    const cur = queue.shift()!;
    for (const e of edges) {
      if (e.from === cur && !hops.has(e.to) && state(e.to) !== "healthy") {
        hops.set(e.to, hops.get(cur)! + 1);
        queue.push(e.to);
      }
    }
  }
  return hops;
}

function Fitter({ signal, depsKey }: { signal: number; depsKey: string }) {
  const rf = useReactFlow();
  useEffect(() => {
    const t = setTimeout(() => void rf.fitView({ padding: 0.16, duration: 300 }), 60);
    return () => clearTimeout(t);
  }, [signal, depsKey, rf]);
  return null;
}

/* -------------------------------- component -------------------------------- */

export type FlowGraphProps = {
  graph: DependencyGraph;
  /** Override node states (replay frames, "after" graphs). */
  states?: Partial<Record<ServiceId, NodeState>>;
  variant?: "full" | "mini";
  selectedId?: string | null;
  onSelect?: (id: ServiceId | null) => void;
  highlights?: Highlights;
  interactive?: boolean;
  showMiniMap?: boolean;
  showControls?: boolean;
  fitSignal?: number;
  className?: string;
  ariaLabel?: string;
};

const DEFAULT_HL: Highlights = { dependencies: true, rootCause: true, affected: false };

function Inner({
  graph,
  states,
  variant = "full",
  selectedId = null,
  onSelect,
  highlights = DEFAULT_HL,
  interactive = true,
  showMiniMap = false,
  showControls = true,
  fitSignal = 0,
  className,
  ariaLabel,
}: FlowGraphProps) {
  const compact = variant === "mini";
  const pos = compact ? MINI_POS : FULL_POS;

  const { nodes, edges } = useMemo(() => {
    const svc = graph.services.map((s) => (states?.[s.id] && states[s.id] !== s.state ? { ...s, state: states[s.id]! } : s));
    const byId = Object.fromEntries(svc.map((s) => [s.id, s])) as Record<ServiceId, Service>;
    const up = selectedId && highlights.dependencies ? closure(selectedId, graph.edges, "up") : new Set<string>();
    const down = selectedId && highlights.dependencies ? closure(selectedId, graph.edges, "down") : new Set<string>();
    const focusing = !!selectedId && highlights.dependencies;
    const affectedSet = new Set<string>(graph.affectedIds);
    const showCascade = highlights.rootCause && !!graph.rootCauseId;
    const hops = showCascade ? cascadeHops(graph.rootCauseId, graph.edges, (id) => byId[id as ServiceId]?.state ?? "unknown") : new Map<string, number>();
    const rootName = graph.rootCauseId ? (byId[graph.rootCauseId]?.name ?? null) : null;

    const nodes: SNode[] = svc.map((s) => {
      const related = up.has(s.id) ? "upstream" : down.has(s.id) ? "downstream" : null;
      const dimmed = focusing ? !(s.id === selectedId || related) : highlights.affected ? !affectedSet.has(s.id) : false;
      return {
        id: s.id,
        type: "service",
        position: pos[s.id],
        draggable: false,
        data: {
          service: s,
          compact,
          root: highlights.rootCause && graph.rootCauseId === s.id,
          affected: highlights.affected && affectedSet.has(s.id),
          related: focusing ? related : null,
          dimmed,
          selected: selectedId === s.id,
          hop: showCascade ? (hops.get(s.id) ?? null) : null,
          rootName,
        },
      };
    });
    const inChain = (id: string) => id === selectedId || up.has(id) || down.has(id);
    const edges: Edge<EdgeData>[] = graph.edges.map((e) => {
      const inFocus = focusing ? inChain(e.from) && inChain(e.to) : true;
      const fromState = byId[e.from].state;
      const toState = byId[e.to].state;
      const cascade = showCascade
        ? hops.has(e.from) && hops.has(e.to) && hops.get(e.to)! > 0
        : (fromState === "critical" || fromState === "degraded") && toState !== "healthy";
      const markerColor = cascade ? STATE_META[fromState === "healthy" ? "degraded" : fromState].hex : "#5a6068";
      return {
        id: e.id,
        source: e.from,
        target: e.to,
        type: "propagation",
        markerEnd: { type: MarkerType.ArrowClosed, width: 14, height: 14, color: markerColor },
        data: { from: fromState, to: toState, dimmed: !inFocus, hot: focusing && inFocus, cascade, step: Math.max(0, (hops.get(e.to) ?? 1) - 1), label: !compact && cascade ? e.label : null },
      };
    });
    return { nodes, edges };
  }, [graph, states, selectedId, highlights, compact, pos]);

  return (
    <div className={cn("h-full w-full", className)} role="group" aria-label={ariaLabel ?? "Service dependency graph"}>
      <ReactFlow
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        fitView
        fitViewOptions={{ padding: compact ? 0.16 : 0.18 }}
        minZoom={0.25}
        maxZoom={1.8}
        nodesDraggable={false}
        nodesConnectable={false}
        elementsSelectable={interactive}
        panOnDrag={interactive}
        zoomOnScroll={interactive}
        zoomOnPinch={interactive}
        zoomOnDoubleClick={false}
        preventScrolling={interactive}
        onNodeClick={(_, n) => onSelect?.(n.id as ServiceId)}
        onPaneClick={() => onSelect?.(null)}
        proOptions={{ hideAttribution: true }}
      >
        <Background variant={BackgroundVariant.Dots} gap={22} size={1} color="#292d32" />
        {showControls && <Controls position="bottom-left" showInteractive={false} />}
        {showMiniMap && (
          <MiniMap
            pannable
            zoomable
            position="bottom-right"
            nodeColor={(n) => STATE_META[(n.data as ServiceNodeData).service.state].hex}
            nodeStrokeWidth={0}
            maskColor="rgba(8,9,11,0.7)"
            ariaLabel="Graph minimap"
          />
        )}
        <Fitter signal={fitSignal} depsKey={compact ? "m" : "f"} />
      </ReactFlow>
    </div>
  );
}

export function FlowGraph(props: FlowGraphProps) {
  return (
    <ReactFlowProvider>
      <Inner {...props} />
    </ReactFlowProvider>
  );
}
