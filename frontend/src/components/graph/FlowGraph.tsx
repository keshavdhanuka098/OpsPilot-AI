import {
  BaseEdge,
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

const FULL_POS: Record<ServiceId, { x: number; y: number }> = {
  "inventory-sync": { x: 0, y: 190 },
  "database-pool": { x: 300, y: 190 },
  "inventory-api": { x: 600, y: 0 },
  "order-service": { x: 600, y: 190 },
  "payment-gateway": { x: 600, y: 380 },
  checkout: { x: 900, y: 190 },
};
const MINI_POS: Record<ServiceId, { x: number; y: number }> = {
  "inventory-sync": { x: 0, y: 84 },
  "database-pool": { x: 172, y: 84 },
  "inventory-api": { x: 344, y: 0 },
  "order-service": { x: 344, y: 84 },
  "payment-gateway": { x: 344, y: 168 },
  checkout: { x: 516, y: 84 },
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
  const { service: s, compact, root, affected, related, dimmed, selected } = data;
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
      {s.note && <p className="text-gold">{s.note}</p>}
    </div>
  );
  return (
    <Tooltip content={hover} side="top" className="max-w-[300px]">
      <motion.div
        role="button"
        aria-label={`${s.name}, ${meta.label}. Latency ${num(s.metrics.latencyMs, " milliseconds")}, error rate ${num(s.metrics.errorRate, " percent", 1)}.`}
        animate={{
          borderColor: selected ? "#E5D2A8" : root && !compact ? "#C9A96E" : meta.hex + (s.state === "healthy" ? "55" : "cc"),
          opacity: dimmed ? 0.32 : 1,
          boxShadow:
            s.state === "critical"
              ? `0 0 28px -6px ${meta.hex}88`
              : selected
                ? "0 0 0 1px rgba(229,210,168,0.6), 0 0 28px -8px rgba(201,169,110,0.6)"
                : "0 10px 30px -14px rgba(0,0,0,0.8)",
        }}
        transition={{ duration: 0.6, ease: [0.22, 1, 0.36, 1] }}
        className={cn(
          "relative rounded-lg border bg-charcoal",
          compact ? "w-[150px] px-3 py-2.5" : "w-[220px] p-4",
          s.state === "unknown" && "border-dashed",
        )}
      >
        <Handle type="target" position={Position.Left} className="!h-2 !w-2 !border-0 !bg-line" />
        <Handle type="source" position={Position.Right} className="!h-2 !w-2 !border-0 !bg-line" />
        {!compact && (root || affected || related) && (
          <div className="absolute -top-2.5 left-3 flex gap-1.5">
            {root && <span className="rounded bg-gold px-1.5 py-0.5 font-mono text-[9px] font-medium uppercase tracking-label text-obsidian">Root cause</span>}
            {affected && !root && <span className="rounded border border-critical/50 bg-obsidian px-1.5 py-0.5 font-mono text-[9px] uppercase tracking-label text-critical">Affected</span>}
            {related && <span className="rounded border border-gold/50 bg-obsidian px-1.5 py-0.5 font-mono text-[9px] uppercase tracking-label text-gold">{related}</span>}
          </div>
        )}
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <p className={cn("truncate font-medium text-ivory", compact ? "text-[12px]" : "text-[14px]")}>{s.name}</p>
            {!compact && <p className="mt-0.5 truncate font-mono text-[10px] uppercase tracking-label text-mute">{s.kind}</p>}
          </div>
          <span className="mt-1 flex items-center gap-1.5">
            <span className={cn("h-2.5 w-2.5 rounded-full", s.state === "critical" && "animate-pulse-ring")} style={{ background: meta.hex }} />
          </span>
        </div>
        {compact ? (
          <p className={cn("mt-1 font-mono text-[10px] uppercase tracking-label", meta.text)}>{meta.label}</p>
        ) : (
          <>
            <p className={cn("mt-2 font-mono text-[10.5px] uppercase tracking-label", meta.text)}>{meta.label}</p>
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

type EdgeData = { from: NodeState; to: NodeState; dimmed: boolean; hot: boolean } & Record<string, unknown>;

function PropagationEdge({ id, sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, data, markerEnd }: EdgeProps<Edge<EdgeData>>) {
  const [path] = getBezierPath({ sourceX, sourceY, sourcePosition, targetX, targetY, targetPosition });
  const d = data!;
  const propagating = (d.from === "critical" || d.from === "degraded") && d.to !== "healthy";
  const color = propagating ? STATE_META[d.from].hex : "#3a3f46";
  return (
    <BaseEdge
      id={id}
      path={path}
      markerEnd={markerEnd}
      className={cn(propagating && "rf-edge-flow")}
      style={{ stroke: color, strokeWidth: propagating ? 2 : 1.4, opacity: d.dimmed ? 0.18 : d.hot ? 1 : 0.85, transition: "stroke 0.6s, opacity 0.4s" }}
    />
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

function Fitter({ signal, depsKey }: { signal: number; depsKey: string }) {
  const rf = useReactFlow();
  useEffect(() => {
    const t = setTimeout(() => void rf.fitView({ padding: 0.18, duration: 450 }), 60);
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
        },
      };
    });
    const inChain = (id: string) => id === selectedId || up.has(id) || down.has(id);
    const edges: Edge<EdgeData>[] = graph.edges.map((e) => {
      const inFocus = focusing ? inChain(e.from) && inChain(e.to) : true;
      return {
        id: e.id,
        source: e.from,
        target: e.to,
        type: "propagation",
        markerEnd: { type: MarkerType.ArrowClosed, width: 14, height: 14, color: "#5a6068" },
        data: { from: byId[e.from].state, to: byId[e.to].state, dimmed: !inFocus, hot: focusing && inFocus },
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
        fitViewOptions={{ padding: compact ? 0.12 : 0.18 }}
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
