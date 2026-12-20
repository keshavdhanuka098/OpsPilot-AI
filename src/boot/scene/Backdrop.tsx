import { memo, type ReactNode } from "react";

/**
 * Background widgets: dimmer, farther and slightly out of focus compared with the main panels. They hint at what lives
 * inside OpsPilot (agent fleet, latency, blast radius, event stream). All content is illustrative; the loader is
 * labelled "Preview metrics · illustrative, not live data". Pure CSS timing, no per-frame React work.
 */
const AGENTS = ["Sentinel", "Dependency", "Root cause", "Confidence", "Strategist", "Simulation", "Execution", "Reporter"];
const EVENTS = [
  ["sentinel", "anomaly window opened"],
  ["dependency", "graph refreshed · 6 nodes"],
  ["root-cause", "hypotheses ranked"],
  ["confidence", "evidence scored"],
  ["strategist", "recovery plans staged"],
  ["execution", "approval gate armed"],
] as const;
const LATENCY = [
  ["checkout", 0.42],
  ["orders", 0.58],
  ["payments", 0.35],
] as const;

function W({ title, delay, className, children }: { title: string; delay: number; className: string; children: ReactNode }) {
  return (
    <div className={`absolute ${className}`}>
      <div className="ld-parallax" style={{ ["--kx" as string]: 22, ["--ky" as string]: 9 }}>
        <section className="ld-glass ld-panel w-[200px] rounded-[3px] px-3 py-2.5 opacity-[0.5]" style={{ ["--d" as string]: `${delay}s`, backdropFilter: "none" }}>
          <header className="mb-2 flex justify-between font-mono text-[8px] uppercase tracking-[0.22em] text-[#8e949c]">
            <span>{title}</span>
            <span className="text-[#c9a96e]/60">Demo</span>
          </header>
          {children}
        </section>
      </div>
    </div>
  );
}

export const Backdrop = memo(function Backdrop() {
  return (
    <div aria-hidden="true" className="pointer-events-none absolute inset-0 z-[5] hidden xl:[@media(min-height:700px)]:block">
      <W title="Agent fleet" delay={3.1} className="left-[3vw] top-[9vh]">
        <div className="grid grid-cols-2 gap-x-3 gap-y-1">
          {AGENTS.map((a, i) => (
            <div key={a} className="flex items-center gap-1.5 font-mono text-[8.5px] text-[#aeb3ba]">
              <span className="ld-in h-1 w-1 rounded-full bg-[#c9a96e]" style={{ ["--d" as string]: `${3.4 + i * 0.35}s` }} />
              {a}
            </div>
          ))}
        </div>
      </W>

      <W title="Service latency · p95" delay={3.3} className="right-[3vw] top-[9vh]">
        <div className="space-y-1.5">
          {LATENCY.map(([n, v], i) => (
            <div key={n} className="flex items-center gap-2 font-mono text-[8.5px] text-[#aeb3ba]">
              <span className="w-[50px]">{n}</span>
              <span className="relative h-[3px] flex-1 bg-white/10">
                <span className="ld-reveal absolute inset-y-0 left-0 bg-[#c5cad2]" style={{ width: `${v * 100}%`, ["--d" as string]: `${3.6 + i * 0.2}s` }} />
              </span>
              <span className="w-[30px] text-right text-[#dfe2e6]">{Math.round(v * 300)}ms</span>
            </div>
          ))}
        </div>
      </W>

      <W title="Blast radius map" delay={3.7} className="bottom-[8vh] left-[3vw]">
        <svg viewBox="0 0 176 52" className="h-[52px] w-full">
          {Array.from({ length: 24 }, (_, k) => {
            const x = (k % 12) * 14.7;
            const y = Math.floor(k / 12) * 26;
            const hot = k === 3;
            const lvl = [0.18, 0.28, 0.12, 0.9, 0.22, 0.34, 0.15, 0.2, 0.3, 0.14, 0.26, 0.18, 0.2, 0.16, 0.3, 0.22, 0.12, 0.28, 0.2, 0.14, 0.24, 0.18, 0.3, 0.16][k]!;
            return <rect key={k} x={x} y={y} width="12" height="22" rx="1.5" fill={hot ? "#c9a96e" : "#c5cad2"} fillOpacity={lvl} className="ld-pop" style={{ ["--d" as string]: `${4.0 + (k % 12) * 0.06 + Math.floor(k / 12) * 0.1}s` }} />;
          })}
        </svg>
      </W>

      <W title="Event stream" delay={3.9} className="bottom-[8vh] right-[3vw]">
        <ul className="space-y-1 font-mono text-[8.5px] leading-tight text-[#aeb3ba]">
          {EVENTS.map(([a, m], i) => (
            <li key={a} className="ld-rise truncate" style={{ ["--d" as string]: `${4.2 + i * 0.4}s` }}>
              <span className="text-[#c9a96e]/80">{a}</span> ▸ {m}
            </li>
          ))}
        </ul>
      </W>
    </div>
  );
});
