import { memo } from "react";

type N = { id: string; label: string; x: number; y: number };
const NODES: N[] = [
  { id: "sync", label: "Inventory Sync", x: 56, y: 92 },
  { id: "pool", label: "Database Pool", x: 196, y: 92 },
  { id: "api", label: "Inventory API", x: 336, y: 34 },
  { id: "order", label: "Order Service", x: 336, y: 92 },
  { id: "pay", label: "Payment Gateway", x: 336, y: 150 },
  { id: "checkout", label: "Checkout", x: 536, y: 92 },
];
const EDGES: [string, string][] = [
  ["sync", "pool"],
  ["pool", "api"],
  ["pool", "order"],
  ["api", "order"],
  ["order", "checkout"],
  ["pay", "checkout"],
];
const by = Object.fromEntries(NODES.map((n) => [n.id, n])) as Record<string, N>;
const nodeDelay = (i: number) => 2 + i * 0.16;

/**
 * Six-service dependency graph.
 * 2–3s nodes + edges activate in dependency order · 4–5s a scanning beam crosses it (root-cause analysis).
 * Illustrative only: the loader has no live topology yet.
 */
export const InfraGraph = memo(function InfraGraph() {
  return (
    <svg viewBox="0 0 640 184" className="h-full w-full overflow-visible" aria-hidden="true">
      <defs>
        <linearGradient id="ld-scan-g" x1="0" x2="1">
          <stop offset="0" stopColor="#e5d2a8" stopOpacity="0" />
          <stop offset="0.75" stopColor="#e5d2a8" stopOpacity="0.1" />
          <stop offset="1" stopColor="#f4f1ea" stopOpacity="0.5" />
        </linearGradient>
        <linearGradient id="ld-edge-g" x1="0" x2="1">
          <stop offset="0" stopColor="#8e949c" />
          <stop offset="1" stopColor="#c5cad2" />
        </linearGradient>
      </defs>

      {EDGES.map(([a, b], i) => {
        const A = by[a]!;
        const B = by[b]!;
        const mx = (A.x + B.x) / 2;
        const d = `M${A.x} ${A.y} C${mx} ${A.y} ${mx} ${B.y} ${B.x} ${B.y}`;
        const delay = nodeDelay(NODES.indexOf(A)) + 0.18;
        return (
          <g key={i}>
            <path d={d} fill="none" stroke="url(#ld-edge-g)" strokeOpacity="0.5" strokeWidth="1.2" pathLength={1} className="ld-draw" style={{ ["--d" as string]: `${delay}s`, ["--dur" as string]: "0.7s" }} />
            <path d={d} fill="none" stroke="#e5d2a8" strokeOpacity="0.55" strokeWidth="1.2" strokeLinecap="round" className="ld-flow" style={{ ["--d" as string]: `${3 + i * 0.06}s` }} />
          </g>
        );
      })}

      {NODES.map((n, i) => (
        <g key={n.id} className="ld-pop" style={{ ["--d" as string]: `${nodeDelay(i)}s` }}>
          <circle cx={n.x} cy={n.y} r="12" fill="none" stroke="#c5cad2" strokeOpacity="0.22" />
          <circle cx={n.x} cy={n.y} r="5" fill="#c5cad2" className="ld-node-scan" style={{ ["--d" as string]: `${4 + ((n.x + 20) / 700) * 1.0}s` }} />
          {n.id === "sync" && <circle cx={n.x} cy={n.y} r="14.5" fill="none" stroke="#c9a96e" strokeWidth="1.3" className="ld-root-lit" />}
          <text x={n.x + 13} y={n.y - 11} className="ld-lbl" fill="#8e949c" fontSize="10.5" fontFamily="IBM Plex Mono, monospace" letterSpacing="0.6">
            {n.label.toUpperCase()}
          </text>
        </g>
      ))}

      {/* root-cause scan beam */}
      <g className="ld-scan" style={{ opacity: 0 }}>
        <rect x="0" y="0" width="64" height="170" fill="url(#ld-scan-g)" /><rect x="63" y="0" width="1.2" height="170" fill="#f4f1ea" fillOpacity="0.7" />
      </g>
    </svg>
  );
});
