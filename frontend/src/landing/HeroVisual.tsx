import { motion, useReducedMotion, useScroll, useTransform } from "framer-motion";
import { useMemo, useRef } from "react";
import { GoldParticles } from "../components/GoldParticles";

function rng(seed: number) {
  let a = seed;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type Tower = { x: number; w: number; h: number; rows: { y: number; dash: string }[] };

function makeTowers(seed: number, count: number, hMin: number, hMax: number, base: number): Tower[] {
  const r = rng(seed);
  const out: Tower[] = [];
  let x = -40;
  const step = 1680 / count;
  for (let i = 0; i < count; i++) {
    const w = 46 + r() * 54;
    const h = hMin + r() * (hMax - hMin);
    const rows: Tower["rows"] = [];
    for (let y = base - h + 22; y < base - 14; y += 15) {
      const segs: number[] = [];
      let total = 0;
      while (total < w - 14) {
        const on = r() > 0.55 ? 3 + Math.floor(r() * 3) : 0;
        const gap = 6 + Math.floor(r() * 12);
        if (on) segs.push(on, gap);
        else segs.push(0.01, gap + 4);
        total += on + gap;
      }
      rows.push({ y, dash: segs.join(" ") });
    }
    out.push({ x, w, h, rows });
    x += step + (r() - 0.5) * 14;
  }
  return out;
}

const BASE = 700;

/**
 * Full-bleed cinematic infrastructure scene: two parallax skylines of data towers,
 * live links between them, a failing node and a perspective floor grid. Pure SVG/CSS.
 */
export function HeroVisual() {
  const ref = useRef<HTMLDivElement>(null);
  const reduce = useReducedMotion();
  const { scrollYProgress } = useScroll({ target: ref, offset: ["start start", "end start"] });

  const yFar = useTransform(scrollYProgress, [0, 1], ["0%", "10%"]);
  const yNear = useTransform(scrollYProgress, [0, 1], ["0%", "22%"]);
  const yGlow = useTransform(scrollYProgress, [0, 1], ["0%", "30%"]);
  const fade = useTransform(scrollYProgress, [0, 0.9], [1, 0.25]);

  const far = useMemo(() => makeTowers(7, 26, 120, 330, BASE), []);
  const near = useMemo(() => makeTowers(21, 15, 210, 470, BASE), []);

  // Link anchors on the near skyline (indices chosen for an even spread).
  const anchors = useMemo(() => [1, 4, 7, 10, 13].map((i) => ({ x: near[i].x + near[i].w / 2, y: BASE - near[i].h })), [near]);
  const links = useMemo(
    () =>
      anchors.slice(0, -1).map((a, i) => {
        const b = anchors[i + 1];
        const mx = (a.x + b.x) / 2;
        const my = Math.min(a.y, b.y) - 90 - (i % 2) * 30;
        return `M${a.x} ${a.y} Q${mx} ${my} ${b.x} ${b.y}`;
      }),
    [anchors],
  );
  const failing = anchors[2];

  return (
    <motion.div ref={ref} aria-hidden="true" className="absolute inset-0 overflow-hidden" style={{ opacity: fade }}>
      <motion.div
        className="absolute inset-0"
        style={{
          y: yGlow,
          background:
            "radial-gradient(ellipse 70% 55% at 62% 38%, rgba(201,169,110,0.20) 0%, rgba(201,169,110,0.06) 40%, transparent 72%), radial-gradient(ellipse 50% 40% at 15% 90%, rgba(201,169,110,0.07), transparent 70%)",
        }}
      />

      <GoldParticles count={70} speed={0.8} />

      <svg
        viewBox="0 0 1600 900"
        preserveAspectRatio="xMidYMax slice"
        className="absolute inset-0 h-full w-full"
      >
        <defs>
          <linearGradient id="hv-far" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="#181C21" />
            <stop offset="1" stopColor="#0B0D10" />
          </linearGradient>
          <linearGradient id="hv-near" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="#121519" />
            <stop offset="1" stopColor="#08090B" />
          </linearGradient>
          <linearGradient id="hv-beam" x1="0" y1="1" x2="0" y2="0">
            <stop offset="0" stopColor="#C9A96E" stopOpacity="0.28" />
            <stop offset="1" stopColor="#C9A96E" stopOpacity="0" />
          </linearGradient>
          <radialGradient id="hv-red">
            <stop offset="0" stopColor="#E16D69" stopOpacity="0.9" />
            <stop offset="1" stopColor="#E16D69" stopOpacity="0" />
          </radialGradient>
        </defs>

        {/* far skyline */}
        <motion.g style={{ y: yFar }}>
          {far.map((t, i) => (
            <g key={i} opacity={0.75}>
              <rect x={t.x} y={BASE - t.h} width={t.w} height={t.h + 200} fill="url(#hv-far)" />
              <line x1={t.x} y1={BASE - t.h} x2={t.x + t.w} y2={BASE - t.h} stroke="#C9A96E" strokeOpacity="0.18" />
              {t.rows.map((row, k) => (
                <line
                  key={k}
                  x1={t.x + 7}
                  y1={row.y}
                  x2={t.x + t.w - 7}
                  y2={row.y}
                  stroke="#C9A96E"
                  strokeOpacity="0.2"
                  strokeWidth="3"
                  strokeDasharray={row.dash}
                />
              ))}
            </g>
          ))}
        </motion.g>

        {/* light shafts */}
        {[2, 6, 9, 12].map((i) => (
          <rect
            key={i}
            x={near[i].x + near[i].w / 2 - 1}
            y={BASE - near[i].h - 420}
            width="2"
            height="420"
            fill="url(#hv-beam)"
          />
        ))}

        {/* near skyline + links */}
        <motion.g style={{ y: yNear }}>
          {links.map((d, i) => (
            <g key={i}>
              <path d={d} fill="none" stroke="#C9A96E" strokeOpacity="0.35" strokeWidth="1" strokeDasharray="2 6" />
              {!reduce && (
                <circle r="2.4" fill="#E5D2A8">
                  <animateMotion dur={`${5 + i * 1.3}s`} repeatCount="indefinite" path={d} begin={`${i * 0.8}s`} />
                </circle>
              )}
            </g>
          ))}

          {near.map((t, i) => (
            <g key={i}>
              <rect x={t.x} y={BASE - t.h} width={t.w} height={t.h + 200} fill="url(#hv-near)" />
              <rect x={t.x} y={BASE - t.h} width={t.w} height={t.h + 200} fill="none" stroke="#C9A96E" strokeOpacity="0.14" />
              <line x1={t.x} y1={BASE - t.h} x2={t.x + t.w} y2={BASE - t.h} stroke="#E5D2A8" strokeOpacity="0.45" />
              {t.rows.map((row, k) => (
                <line
                  key={k}
                  x1={t.x + 8}
                  y1={row.y}
                  x2={t.x + t.w - 8}
                  y2={row.y}
                  stroke="#C9A96E"
                  strokeOpacity="0.5"
                  strokeWidth="3"
                  strokeDasharray={row.dash}
                />
              ))}
            </g>
          ))}

          {anchors.map((a, i) => (
            <circle key={i} cx={a.x} cy={a.y} r="3.2" fill="#E5D2A8" />
          ))}

          {/* the failing node */}
          <circle cx={failing.x} cy={failing.y} r="34" fill="url(#hv-red)">
            {!reduce && <animate attributeName="r" values="22;44;22" dur="3.2s" repeatCount="indefinite" />}
            {!reduce && <animate attributeName="opacity" values="0.9;0.25;0.9" dur="3.2s" repeatCount="indefinite" />}
          </circle>
          <circle cx={failing.x} cy={failing.y} r="4.5" fill="#E16D69" />
        </motion.g>

        <rect x="0" y={BASE} width="1600" height="200" fill="#08090B" />
        <line x1="0" y1={BASE} x2="1600" y2={BASE} stroke="#C9A96E" strokeOpacity="0.35" />
      </svg>

      <div className="perspective-grid absolute -left-1/2 bottom-0 h-[38%] w-[200%]" />

      {/* vignette + legibility */}
      <div
        className="absolute inset-0"
        style={{
          background:
            "linear-gradient(to bottom, rgba(8,9,11,0.82) 0%, rgba(8,9,11,0.35) 30%, rgba(8,9,11,0.15) 55%, #08090B 100%), linear-gradient(to right, rgba(8,9,11,0.85) 0%, rgba(8,9,11,0.35) 48%, transparent 75%)",
        }}
      />
    </motion.div>
  );
}
