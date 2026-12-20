import { useMotionValueEvent, useReducedMotion, useScroll } from "framer-motion";
import { useEffect, useRef, useState } from "react";
import { GoldLine } from "../components/GoldLine";
import { SplitReveal } from "../components/SplitReveal";
import { ramp } from "../lib/motion";

type Level = "origin" | "critical" | "warning" | "healthy";
type NodeDef = {
  id: string;
  label: string;
  sub: string;
  /** Scroll progress (0–1) at which this node fails. Infinity = never fails. */
  th: number;
  level: Level;
  d: [number, number];
  m: [number, number];
};

const NODES: NodeDef[] = [
  { id: "sync", label: "Inventory Sync", sub: "overloads the DB", th: 0.08, level: "origin", d: [110, 300], m: [105, 60] },
  { id: "pool", label: "DB Connection Pool", sub: "saturated", th: 0.24, level: "critical", d: [320, 300], m: [105, 190] },
  { id: "invapi", label: "Inventory API", sub: "low impact", th: 0.38, level: "warning", d: [320, 100], m: [315, 190] },
  { id: "auth", label: "Auth Service", sub: "healthy", th: Infinity, level: "healthy", d: [320, 500], m: [315, 320] },
  { id: "order", label: "Order Service", sub: "requests time out", th: 0.5, level: "critical", d: [540, 300], m: [105, 320] },
  { id: "payment", label: "Payment Gateway", sub: "payments fail", th: 0.66, level: "critical", d: [750, 180], m: [105, 450] },
  { id: "checkout", label: "Checkout", sub: "unavailable", th: 0.76, level: "critical", d: [750, 420], m: [315, 450] },
  { id: "notify", label: "Confirmations", sub: "stalled", th: 0.86, level: "critical", d: [910, 300], m: [210, 580] },
];

const EDGES: [string, string][] = [
  ["sync", "pool"],
  ["pool", "invapi"],
  ["pool", "order"],
  ["auth", "order"],
  ["order", "payment"],
  ["order", "checkout"],
  ["payment", "notify"],
  ["checkout", "notify"],
];

const byId = Object.fromEntries(NODES.map((n) => [n.id, n]));
const COLORS = { critical: "#E16D69", warning: "#E5AE55", healthy: "#42B883", gold: "#C9A96E" };

const STAGES: { at: number; text: string }[] = [
  { at: 0, text: "Every service is healthy." },
  { at: 0.06, text: "An Inventory Sync batch job overloads the database." },
  { at: 0.22, text: "The DB connection pool saturates." },
  { at: 0.48, text: "Order Service requests start to time out." },
  { at: 0.64, text: "Payment Gateway fails. This is where the alert fires." },
  { at: 0.76, text: "The failure reaches checkout and customers." },
  { at: 0.9, text: "OpsPilot AI traces the chain upstream to the real cause." },
];

function useIsMobile() {
  const [m, setM] = useState(() => typeof window !== "undefined" && window.matchMedia("(max-width: 767px)").matches);
  useEffect(() => {
    const q = window.matchMedia("(max-width: 767px)");
    const on = () => setM(q.matches);
    q.addEventListener("change", on);
    return () => q.removeEventListener("change", on);
  }, []);
  return m;
}

const W = 164;
const H = 54;

function edgePath(a: [number, number], b: [number, number]) {
  const [ax, ay] = a;
  const [bx, by] = b;
  const dx = bx - ax;
  const dy = by - ay;
  if (Math.abs(dy) > Math.abs(dx)) {
    const sy = dy > 0 ? 1 : -1;
    const y1 = ay + (sy * H) / 2;
    const y2 = by - (sy * H) / 2;
    const my = (y1 + y2) / 2;
    return `M${ax} ${y1} C${ax} ${my} ${bx} ${my} ${bx} ${y2}`;
  }
  const sx = dx > 0 ? 1 : -1;
  const x1 = ax + (sx * W) / 2;
  const x2 = bx - (sx * W) / 2;
  const mx = (x1 + x2) / 2;
  return `M${x1} ${ay} C${mx} ${ay} ${mx} ${by} ${x2} ${by}`;
}

export function Problem() {
  const ref = useRef<HTMLDivElement>(null);
  const reduce = useReducedMotion();
  const mobile = useIsMobile();
  const { scrollYProgress } = useScroll({ target: ref, offset: ["start start", "end end"] });
  const [raw, setRaw] = useState(0);
  useMotionValueEvent(scrollYProgress, "change", setRaw);

  // Dwell at both ends so the first and last frames are readable.
  const p = reduce ? 0.96 : ramp(raw, 0.06, 0.9);

  const pos = (n: NodeDef) => (mobile ? n.m : n.d);
  const vb = mobile ? "0 0 420 650" : "0 0 1020 560";
  const affected = NODES.filter((n) => p >= n.th).length;
  const stage = [...STAGES].reverse().find((s) => p >= s.at)!;
  const traced = p >= 0.9;

  const traceEdges: [string, string][] = [
    ["payment", "order"],
    ["order", "pool"],
    ["pool", "sync"],
  ];

  return (
    <section id="problem" className="relative bg-obsidian">
      <div ref={ref} className="relative h-[340vh]">
        <div className="sticky top-0 flex h-[100svh] flex-col justify-start overflow-hidden pt-[84px] md:justify-center md:pt-20">
          <div className="container-x">
            <p className="eyebrow mb-5">01 · The problem</p>
            <SplitReveal
              text={"A single failure can\ndestabilize an entire ecosystem."}
              lineClassName={["", "gold-text"]}
              className="display text-[clamp(24px,3.7vw,54px)] text-ivory"
            />
          </div>

          <div className="container-x mt-4 grid items-center gap-2 md:mt-6 md:grid-cols-[1fr_300px] md:gap-8">
            <div className="relative min-h-0">
              <svg
                viewBox={vb}
                className="mx-auto h-[42svh] min-h-[280px] w-full md:h-[calc(100svh-300px)] md:max-h-[560px]"
                role="img"
                aria-label="Service dependency graph showing a failure propagating from Inventory Sync to Payment Gateway"
              >
                {/* edges: base */}
                {EDGES.map(([a, b]) => (
                  <path
                    key={`${a}${b}`}
                    d={edgePath(pos(byId[a]), pos(byId[b]))}
                    fill="none"
                    stroke="#292D32"
                    strokeWidth="1.5"
                  />
                ))}
                {/* edges: failure travelling downstream */}
                {EDGES.map(([a, b]) => {
                  const src = byId[a];
                  const dst = byId[b];
                  if (!isFinite(src.th)) return null;
                  const e = ramp(p, src.th, dst.th);
                  if (e <= 0) return null;
                  const color = dst.level === "warning" ? COLORS.warning : COLORS.critical;
                  return (
                    <path
                      key={`f${a}${b}`}
                      d={edgePath(pos(src), pos(dst))}
                      fill="none"
                      stroke={color}
                      strokeWidth="2.2"
                      pathLength={1}
                      strokeDasharray={1}
                      strokeDashoffset={1 - e}
                      strokeLinecap="round"
                    />
                  );
                })}
                {/* gold trace back to the real cause */}
                {traceEdges.map(([a, b], i) => {
                  const e = ramp(p, 0.9 + i * 0.033, 0.9 + (i + 1) * 0.033);
                  if (e <= 0) return null;
                  return (
                    <path
                      key={`t${a}${b}`}
                      d={edgePath(pos(byId[a]), pos(byId[b]))}
                      fill="none"
                      stroke={COLORS.gold}
                      strokeWidth="3"
                      pathLength={1}
                      strokeDasharray={1}
                      strokeDashoffset={1 - e}
                      strokeLinecap="round"
                    />
                  );
                })}

                {NODES.map((n) => {
                  const [x, y] = pos(n);
                  const failed = p >= n.th;
                  const state: Level = failed ? n.level : "healthy";
                  const color = state === "healthy" ? COLORS.healthy : state === "warning" ? COLORS.warning : COLORS.critical;
                  const age = failed ? p - n.th : 0;
                  const pulse = failed && age < 0.07 ? 1 - age / 0.07 : 0;
                  const isCause = n.id === "sync" && traced;
                  const isAlert = n.id === "payment" && p >= n.th;
                  return (
                    <g key={n.id} transform={`translate(${x} ${y})`}>
                      {pulse > 0 && (
                        <rect
                          x={-W / 2 - 14 * (1 - pulse)}
                          y={-H / 2 - 14 * (1 - pulse)}
                          width={W + 28 * (1 - pulse)}
                          height={H + 28 * (1 - pulse)}
                          rx={14}
                          fill="none"
                          stroke={color}
                          strokeOpacity={pulse * 0.7}
                        />
                      )}
                      <rect
                        x={-W / 2}
                        y={-H / 2}
                        width={W}
                        height={H}
                        rx={10}
                        fill="#121519"
                        stroke={isCause ? COLORS.gold : failed ? color : "#292D32"}
                        strokeWidth={isCause ? 2 : 1.3}
                        style={{ transition: "stroke 0.35s" }}
                      />
                      <circle cx={-W / 2 + 16} cy={-6} r={4} fill={color} style={{ transition: "fill 0.35s" }} />
                      <text x={-W / 2 + 28} y={-2} fontSize={12.5} fontWeight={600} fill="#F4F1EA" fontFamily="Plus Jakarta Sans Variable, sans-serif">
                        {n.label}
                      </text>
                      <text
                        x={-W / 2 + 16}
                        y={17}
                        fontSize={10.5}
                        fill={failed ? color : "#93979D"}
                        fontFamily="IBM Plex Mono, monospace"
                        style={{ transition: "fill 0.35s" }}
                      >
                        {failed || n.id === "auth" ? n.sub : "healthy"}
                      </text>
                      {isAlert && (
                        <g transform={`translate(0 ${-H / 2 - 17})`}>
                          <rect x={-58} y={-11} width={116} height={20} rx={4} fill="#E16D69" />
                          <text textAnchor="middle" y={3} fontSize={10.5} fontWeight={600} fill="#08090B" fontFamily="IBM Plex Mono, monospace">
                            ALERT FIRES HERE
                          </text>
                        </g>
                      )}
                      {isCause && (
                        <g transform={`translate(0 ${H / 2 + 18})`}>
                          <rect x={-52} y={-11} width={104} height={20} rx={4} fill="#C9A96E" />
                          <text textAnchor="middle" y={3} fontSize={10.5} fontWeight={600} fill="#08090B" fontFamily="IBM Plex Mono, monospace">
                            ACTUAL CAUSE
                          </text>
                        </g>
                      )}
                    </g>
                  );
                })}
              </svg>
            </div>

            <aside className="panel p-4 md:p-6" aria-live="polite">
              <p className="font-mono text-[10px] uppercase tracking-label text-mute">Services affected</p>
              <p className="mt-1 font-display text-[44px] font-semibold leading-none text-ivory md:mt-2 md:text-[56px]" style={{ fontVariantNumeric: "tabular-nums" }}>
                {affected}
                <span className="text-[24px] text-mute"> / {NODES.length}</span>
              </p>
              <div className="my-3 md:my-4">
                <GoldLine />
              </div>
              <p className="min-h-[2.8em] text-[14px] md:min-h-[3.6em] md:text-[15px] leading-relaxed text-ivory">{stage.text}</p>
              <p className="mt-4 font-mono text-[10px] uppercase leading-relaxed tracking-label text-mute">
                Illustrative scenario. No statistics are cited.
              </p>
            </aside>
          </div>
        </div>
      </div>
    </section>
  );
}
