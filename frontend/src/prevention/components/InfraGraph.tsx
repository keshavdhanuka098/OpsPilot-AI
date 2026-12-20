import {
  BaseEdge, Background, BackgroundVariant, Controls, EdgeLabelRenderer, getBezierPath, Handle, MarkerType, Position,
  ReactFlow, type Edge, type EdgeProps, type Node, type NodeProps,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { motion, useReducedMotion } from "framer-motion";
import { memo, useMemo } from "react";
import type { HealthState, InfraNode, InfrastructureGraph, NodeKind } from "../types";
import { STATE_META } from "../utils/format";

interface NodeData extends Record<string, unknown> {
  node: InfraNode;
  state: HealthState;
  selected: boolean;
  weaknessCount: number;
  changed: boolean;
}
interface EdgeData extends Record<string, unknown> {
  strength: "hard" | "soft";
  propagating: boolean;
  color: string;
  cb: boolean;
  fb: boolean;
}
type InfraFlowNode = Node<NodeData, "infra">;
type DepFlowEdge = Edge<EdgeData, "dep">;

const rgba = (hex: string, a: number) => {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
};

function KindIcon({ kind, color }: { kind: NodeKind; color: string }) {
  const p = { stroke: color, strokeWidth: 1.4, fill: "none", strokeLinecap: "round" as const, strokeLinejoin: "round" as const };
  return (
    <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden>
      {kind === "database" && (<><ellipse cx="10" cy="5" rx="6" ry="2.5" {...p} /><path d="M4 5v10c0 1.4 2.7 2.5 6 2.5s6-1.1 6-2.5V5M4 10c0 1.4 2.7 2.5 6 2.5s6-1.1 6-2.5" {...p} /></>)}
      {kind === "queue" && (<><rect x="2.5" y="6" width="3.5" height="8" {...p} /><rect x="8.25" y="6" width="3.5" height="8" {...p} /><rect x="14" y="6" width="3.5" height="8" {...p} /></>)}
      {kind === "gateway" && (<path d="M3 10h14M12 5l5 5-5 5M3 4v12" {...p} />)}
      {kind === "external" && (<><circle cx="10" cy="10" r="7" {...p} /><path d="M3 10h14M10 3c2.5 2.2 2.5 11.8 0 14M10 3c-2.5 2.2-2.5 11.8 0 14" {...p} /></>)}
      {kind === "service" && (<><rect x="3" y="3.5" width="14" height="5" rx="1" {...p} /><rect x="3" y="11.5" width="14" height="5" rx="1" {...p} /><path d="M6 6h.01M6 14h.01" {...p} /></>)}
    </svg>
  );
}

const InfraNodeView = memo(function InfraNodeView({ data }: NodeProps<InfraFlowNode>) {
  const { node, state, selected, weaknessCount, changed } = data;
  const reduce = useReducedMotion();
  const meta = STATE_META[state];
  const r = node.resilience;
  const badges = [
    r.replicas > 1 && `×${r.replicas} replicas`,
    r.failover && "failover",
    r.fallbackProvider && "fallback provider",
    r.rateLimit && "rate limit",
    r.connectionPool && "conn. pool",
    r.queueIsolation && "isolated",
  ].filter(Boolean) as string[];
  const dashed = state === "isolated" || state === "at_risk";

  return (
    <div className="relative w-[212px]">
      <Handle type="target" position={Position.Left} isConnectable={false} style={{ opacity: 0 }} />
      <Handle type="source" position={Position.Right} isConnectable={false} style={{ opacity: 0 }} />
      {state === "failed" && !reduce && (
        <motion.span key="pulse" aria-hidden className="pointer-events-none absolute -inset-1 rounded-[12px] border" style={{ borderColor: meta.color }}
          initial={{ opacity: 0.7, scale: 1 }} animate={{ opacity: 0, scale: 1.08 }} transition={{ duration: 1.6, repeat: Infinity, ease: "easeOut" }} />
      )}
      <motion.div
        className="rounded-[10px] border px-3 py-2.5 text-left"
        style={{ borderStyle: dashed ? "dashed" : "solid", boxShadow: selected ? "0 0 0 1px #C9A96E, 0 8px 28px -10px rgba(201,169,110,.5)" : "0 10px 24px -14px rgba(0,0,0,.8)" }}
        animate={{ borderColor: rgba(meta.color, state === "healthy" ? 0.45 : 0.95), backgroundColor: state === "healthy" ? "rgba(18,21,25,0.96)" : rgba(meta.color, 0.14) }}
        transition={{ duration: reduce ? 0 : 0.6 }}
      >
        <div className="flex items-center gap-2.5">
          <span className="grid h-8 w-8 shrink-0 place-items-center rounded-md border border-line bg-obsidian/70"><KindIcon kind={node.kind} color={meta.color} /></span>
          <div className="min-w-0 flex-1">
            <p className="truncate text-[13px] font-medium leading-tight text-ivory">{node.label}</p>
            <p className="truncate text-[11px] leading-tight text-mute">{node.kind}{node.external ? " · third party" : ""}</p>
          </div>
        </div>
        <div className="mt-2 flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 text-[11px]" style={{ color: meta.color }}>
            <span className="h-1.5 w-1.5 rounded-full" style={{ background: meta.color }} />{meta.label}
          </span>
          {weaknessCount > 0 && <span className="text-[10px] text-critical/90" title="Detected weaknesses">{weaknessCount} weakness{weaknessCount > 1 ? "es" : ""}</span>}
        </div>
        {badges.length > 0 && (
          <div className="mt-1.5 flex flex-wrap gap-1">
            {badges.map((b) => (
              <span key={b} className={`rounded-[3px] border px-1.5 py-px text-[9.5px] ${changed ? "border-gold/60 text-gold-pale" : "border-line text-mute"}`}>{b}</span>
            ))}
          </div>
        )}
      </motion.div>
    </div>
  );
});

function DependencyEdge({ id, sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, data, markerEnd }: EdgeProps<DepFlowEdge>) {
  const [path, lx, ly] = getBezierPath({ sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition });
  const d = data!;
  return (
    <>
      <BaseEdge id={id} path={path} markerEnd={markerEnd}
        className={d.propagating ? "op-edge-flow" : undefined}
        style={{ stroke: d.propagating ? d.color : "#3A3F46", strokeWidth: d.propagating ? 2.4 : 1.4, strokeDasharray: d.propagating ? "7 5" : d.strength === "soft" ? "2 5" : undefined, transition: "stroke .5s" }} />
      {(d.cb || d.fb) && (
        <EdgeLabelRenderer>
          <div className="nodrag nopan pointer-events-none absolute flex gap-1" style={{ transform: `translate(-50%,-50%) translate(${lx}px,${ly}px)` }}>
            {d.cb && <span className="rounded-[3px] border border-gold/60 bg-obsidian px-1 text-[9px] text-gold-pale" title="Circuit breaker">CB</span>}
            {d.fb && <span className="rounded-[3px] border border-gold/60 bg-obsidian px-1 text-[9px] text-gold-pale" title="Fallback">FB</span>}
          </div>
        </EdgeLabelRenderer>
      )}
    </>
  );
}

const nodeTypes = { infra: InfraNodeView };
const edgeTypes = { dep: DependencyEdge };

interface Props {
  graph: InfrastructureGraph;
  states?: Record<string, HealthState>;
  highlightEdgeIds?: Set<string>;
  selectedId?: string | null;
  onSelect?: (id: string | null) => void;
  weaknessCounts?: Record<string, number>;
  changedNodeIds?: Set<string>;
  height?: number;
  title?: string;
  caption?: string;
}

export function InfraGraph({ graph, states, highlightEdgeIds, selectedId, onSelect, weaknessCounts, changedNodeIds, height = 460, title, caption }: Props) {
  const nodes = useMemo<InfraFlowNode[]>(
    () => graph.nodes.map((n) => ({
      id: n.id, type: "infra", position: n.position, draggable: false,
      data: { node: n, state: states?.[n.id] ?? "healthy", selected: selectedId === n.id, weaknessCount: weaknessCounts?.[n.id] ?? 0, changed: changedNodeIds?.has(n.id) ?? false },
    })),
    [graph, states, selectedId, weaknessCounts, changedNodeIds],
  );
  const edges = useMemo<DepFlowEdge[]>(
    () => graph.edges.map((e) => {
      const propagating = highlightEdgeIds?.has(e.id) ?? false;
      const color = STATE_META[states?.[e.source] ?? "healthy"].color;
      return {
        id: e.id, source: e.source, target: e.target, type: "dep",
        markerEnd: { type: MarkerType.ArrowClosed, width: 14, height: 14, color: propagating ? color : "#4A5058" },
        data: { strength: e.strength, propagating, color, cb: e.protections.circuitBreaker, fb: e.protections.fallback },
      };
    }),
    [graph, states, highlightEdgeIds],
  );

  return (
    <figure className="relative overflow-hidden rounded-lg border border-line bg-deep" style={{ height }} aria-label={title ?? "Infrastructure dependency graph"}>
      {(title || caption) && (
        <figcaption className="pointer-events-none absolute left-4 top-3 z-10">
          {title && <p className="font-display text-[18px] font-semibold text-ivory">{title}</p>}
          {caption && <p className="text-[11px] text-mute">{caption}</p>}
        </figcaption>
      )}
      <ReactFlow
        nodes={nodes} edges={edges} nodeTypes={nodeTypes} edgeTypes={edgeTypes}
        fitView fitViewOptions={{ padding: 0.14 }} minZoom={0.35} maxZoom={1.6}
        nodesDraggable={false} nodesConnectable={false} elementsSelectable
        zoomOnScroll={false} preventScrolling={false} panOnDrag
        onNodeClick={(_, n) => onSelect?.(n.id === selectedId ? null : n.id)}
        onPaneClick={() => onSelect?.(null)}
      >
        <Background variant={BackgroundVariant.Dots} gap={26} size={1} color="rgba(201,169,110,0.13)" />
        <Controls showInteractive={false} position="bottom-left" />
      </ReactFlow>
    </figure>
  );
}
