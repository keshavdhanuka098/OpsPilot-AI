import { memo } from "react";

/** Slatted architectural fins receding in perspective. Purely decorative. */
function Fins({ side }: { side: "l" | "r" }) {
  const n = 9;
  const flip = side === "r";
  return (
    <g transform={flip ? "translate(1600 0) scale(-1 1)" : undefined}>
      {Array.from({ length: n }).map((_, i) => {
        const x = 20 + i * 46 + i * i * 2.2;
        const h = 760 - i * 52;
        const y = 160 + i * 22;
        return (
          <g key={i} className="ld-in" style={{ ["--d" as string]: `${0.15 + i * 0.08}s` }}>
            <rect x={x} y={y} width={14 - i * 0.8} height={h} fill={`url(#ld-fin-${side})`} opacity={1 - i * 0.075} />
            <rect x={x} y={y} width="1" height={h} fill="#c5cad2" opacity={0.28 - i * 0.025} />
          </g>
        );
      })}
    </g>
  );
}

/**
 * The dark architectural hall: curved structures, fins, fog, floor and platform.
 * It is a static React tree (memoised); all motion is CSS, so it costs nothing per frame in JS.
 */
export const Environment = memo(function Environment() {
  return (
    <div aria-hidden="true" className="absolute inset-0 overflow-hidden">
      {/* base light */}
      <div
        className="absolute inset-0"
        style={{
          background:
            "radial-gradient(ellipse 70% 55% at 50% 38%, #14202b 0%, #0b131b 52%, #05090d 100%), linear-gradient(#05090d, #08101a)",
        }}
      />

      {/* far structure layer */}
      <div className="ld-parallax absolute inset-0" style={{ ["--kx" as string]: 6, ["--ky" as string]: 2 }}>
        <div className="ld-drift absolute inset-0">
          <svg viewBox="0 0 1600 900" preserveAspectRatio="xMidYMid slice" className="absolute inset-0 h-full w-full">
            <defs>
              <linearGradient id="ld-fin-l" x1="0" x2="1">
                <stop offset="0" stopColor="#1f2c38" />
                <stop offset="1" stopColor="#0b1118" />
              </linearGradient>
              <linearGradient id="ld-fin-r" x1="0" x2="1">
                <stop offset="0" stopColor="#1f2c38" />
                <stop offset="1" stopColor="#0b1118" />
              </linearGradient>
              <linearGradient id="ld-arc" x1="0" x2="1" y1="0" y2="1">
                <stop offset="0" stopColor="#2c3b4a" />
                <stop offset="0.5" stopColor="#101a24" />
                <stop offset="1" stopColor="#080d13" />
              </linearGradient>
              <linearGradient id="ld-edge" x1="0" x2="1">
                <stop offset="0" stopColor="#c5cad2" stopOpacity="0" />
                <stop offset="0.5" stopColor="#c5cad2" stopOpacity="0.75" />
                <stop offset="1" stopColor="#c9a96e" stopOpacity="0.55" />
              </linearGradient>
            </defs>
            <Fins side="l" />
            <Fins side="r" />
            {/* sweeping curved structures */}
            <g fill="none" pathLength={1}>
              <path d="M-60 40 C 220 -40 470 110 560 -70" stroke="url(#ld-arc)" strokeWidth="58" className="ld-in" style={{ ["--d" as string]: "0.1s" }} />
              <path d="M-60 24 C 220 -56 470 94 560 -86" stroke="url(#ld-edge)" strokeWidth="1.4" pathLength={1} className="ld-draw" style={{ ["--d" as string]: "0.2s", ["--dur" as string]: "1.8s" }} />
              <path d="M1660 40 C 1380 -40 1130 110 1040 -70" stroke="url(#ld-arc)" strokeWidth="58" className="ld-in" style={{ ["--d" as string]: "0.1s" }} />
              <path d="M1660 24 C 1380 -56 1130 94 1040 -86" stroke="url(#ld-edge)" strokeWidth="1.4" pathLength={1} className="ld-draw" style={{ ["--d" as string]: "0.2s", ["--dur" as string]: "1.8s" }} />
              {/* high lintel */}
              <path d="M300 118 Q 800 20 1300 118" stroke="#c5cad2" strokeOpacity="0.14" strokeWidth="1" pathLength={1} className="ld-draw" style={{ ["--d" as string]: "0.5s", ["--dur" as string]: "2s" }} />
            </g>
          </svg>
        </div>
      </div>

      {/* fog */}
      <div className="ld-fog absolute -left-1/4 top-[36%] h-[46%] w-[80%] rounded-full opacity-90" style={{ ["--t" as string]: "30s", background: "radial-gradient(closest-side, rgba(190,196,206,0.085), transparent)" }} />
      <div className="ld-fog absolute -right-1/4 top-[44%] h-[44%] w-[85%] rounded-full" style={{ ["--t" as string]: "36s", animationDirection: "alternate-reverse", background: "radial-gradient(closest-side, rgba(170,176,188,0.07), transparent)" }} />
      <div className="ld-fog absolute left-1/4 top-[56%] h-[34%] w-[60%] rounded-full" style={{ ["--t" as string]: "24s", background: "radial-gradient(closest-side, rgba(201,169,110,0.05), transparent)" }} />

      {/* floor */}
      <div className="absolute inset-x-0 bottom-0 h-[38%]">
        <div className="absolute inset-0" style={{ background: "linear-gradient(to bottom, rgba(5,9,13,0) 0%, #060b10 12%, #0a121a 100%)" }} />
        <div className="ld-in absolute inset-x-0 top-0 h-full overflow-hidden" style={{ ["--d" as string]: "0.4s" }}>
          <div className="ld-floor-grid absolute inset-x-[-30%] top-0 h-[170%]" />
        </div>
        {/* reflective sheen under the stage */}
        <div className="absolute inset-x-[15%] top-[8%] h-[70%]" style={{ background: "radial-gradient(ellipse 50% 60% at 50% 0%, rgba(197,202,210,0.12), transparent 70%)" }} />
        <div className="ld-floor-sweep absolute inset-x-[20%] top-[22%] h-px" style={{ background: "linear-gradient(90deg, transparent, rgba(229,210,168,0.7), transparent)", ["--d" as string]: "1.2s" }} />
        {/* platform */}
        <svg viewBox="0 0 1000 200" preserveAspectRatio="xMidYMid meet" className="absolute inset-x-0 bottom-[-20%] mx-auto h-[70%] w-[88%] max-w-[1100px]">
          <defs>
            <radialGradient id="ld-plat" cx="50%" cy="40%" r="60%">
              <stop offset="0" stopColor="#c9a96e" stopOpacity="0.28" />
              <stop offset="0.6" stopColor="#c5cad2" stopOpacity="0.05" />
              <stop offset="1" stopColor="#000" stopOpacity="0" />
            </radialGradient>
          </defs>
          <ellipse cx="500" cy="110" rx="470" ry="74" fill="url(#ld-plat)" className="ld-in" style={{ ["--d" as string]: "0.6s" }} />
          {[470, 380, 290, 210].map((rx, i) => (
            <ellipse key={rx} cx="500" cy="110" rx={rx} ry={rx * 0.157} fill="none" stroke={i === 0 ? "#c9a96e" : "#c5cad2"} strokeOpacity={i === 0 ? 0.6 : 0.2 - i * 0.03} strokeWidth={i === 0 ? 1.6 : 0.8} pathLength={1} className="ld-draw" style={{ ["--d" as string]: `${0.5 + i * 0.18}s`, ["--dur" as string]: "1.6s" }} />
          ))}
        </svg>
      </div>

      {/* volumetric beam from the logo down to the stage */}
      <div className="ld-in absolute left-1/2 top-[14%] h-[66%] w-[34%] -translate-x-1/2" style={{ ["--d" as string]: "0.8s", background: "linear-gradient(to bottom, rgba(229,210,168,0.07), rgba(229,210,168,0.015) 60%, transparent)", clipPath: "polygon(38% 0, 62% 0, 100% 100%, 0 100%)" }} />

      {/* moving light sweep */}
      <div className="ld-sweep absolute inset-y-0 left-0 w-[22vw]" style={{ ["--d" as string]: "1.5s", background: "linear-gradient(90deg, transparent, rgba(244,241,234,0.045), transparent)" }} />

      {/* vignette */}
      <div className="absolute inset-0" style={{ background: "radial-gradient(ellipse 90% 80% at 50% 45%, transparent 55%, rgba(0,0,0,0.75) 100%)" }} />

      {/* 0–1s: the room lights up from black */}
      <div className="ld-lightup pointer-events-none absolute inset-0 bg-black" style={{ opacity: 0 }} />
    </div>
  );
});
