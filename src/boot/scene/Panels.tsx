import { memo, type ReactNode } from "react";
import { ramp, smooth } from "../../lib/motion";

/**
 * Glass monitoring panels. Everything here is ILLUSTRATIVE: the loader has no backend yet, so the figures are
 * scripted to the 7-second timeline and the whole scene is labelled "Preview metrics" by the caller.
 *
 * `t` is the choreography clock in seconds (not the real load state).
 */
export const STAGES = [
  { id: "health", label: "Infrastructure Health", short: "Health", at: 3.2 },
  { id: "services", label: "Active Services", short: "Services", at: 3.0 },
  { id: "incident", label: "Incident Monitoring", short: "Incidents", at: 3.7 },
  { id: "rca", label: "Root Cause Analysis", short: "Root cause", at: 5.0 },
  { id: "recovery", label: "Recovery Readiness", short: "Recovery", at: 5.9 },
] as const;

const NODE_COUNT = 6;
const RC_STEPS = ["Correlate signals", "Trace dependencies", "Isolate origin"];
const RECOVERY = ["Runbooks verified", "Rollback path ready", "Approval gate armed", "Prevention rules staged"];

function Panel({ title, delay, children, className = "" }: { title: string; delay: number; children: ReactNode; className?: string }) {
  return (
    <section className={`ld-glass ld-panel rounded-[3px] px-3.5 py-3 ${className}`} style={{ ["--d" as string]: `${delay}s` }}>
      <header className="mb-2.5 flex items-center justify-between font-mono text-[9px] uppercase tracking-[0.24em] text-[#8e949c]">
        <span>{title}</span>
        <span className="text-[8px] tracking-[0.18em] text-[#c9a96e]/70">Demo</span>
      </header>
      {children}
    </section>
  );
}

const Row = ({ k, v, on = true }: { k: string; v: ReactNode; on?: boolean }) => (
  <div className={`flex items-center justify-between font-mono text-[10px] transition-opacity duration-500 ${on ? "opacity-100" : "opacity-30"}`}>
    <span className="text-[#8e949c]">{k}</span>
    <span className="text-[#dfe2e6]">{v}</span>
  </div>
);

export const SidePanels = memo(function SidePanels({ t }: { t: number }) {
  const health = 99.8 * smooth(ramp(t, 3.2, 4.8));
  const nodes = Math.max(0, Math.min(NODE_COUNT, Math.floor((t - 2) / 0.16) + 1));
  const bars = [0.55, 0.8, 0.62, 0.9, 0.7, 0.84];
  const sparkline = "M0 22 L14 20 L28 23 L42 17 L56 19 L70 13 L84 16 L98 10 L112 12 L126 8";
  return (
    <div className="pointer-events-none absolute inset-0 z-10 hidden lg:block" style={{ perspective: "1400px" }} aria-hidden="true">
      <div className="absolute left-[4.5vw] top-1/2 w-[232px] xl:left-[7vw]" style={{ transform: "translateY(-50%) rotateY(7deg)" }}>
      <div className="ld-parallax flex flex-col gap-3" style={{ ["--kx" as string]: 16, ["--ky" as string]: 6 }}>
        <Panel title="Infrastructure Health" delay={2.9} className="[--fx:-18px] [--ry:7deg]">
          <div className="flex items-center gap-3.5">
            <svg viewBox="0 0 40 40" className="h-[54px] w-[54px] shrink-0 -rotate-90">
              <circle cx="20" cy="20" r="16" fill="none" stroke="rgba(197,202,210,0.14)" strokeWidth="2.2" />
              <circle cx="20" cy="20" r="16" fill="none" stroke="#c5cad2" strokeWidth="2.2" strokeLinecap="round" pathLength={1} className="ld-ring" style={{ strokeDashoffset: 0.002, ["--d" as string]: "3.2s", ["--dur" as string]: "1.6s" }} />
            </svg>
            <div>
              <div className="font-display text-[26px] font-semibold leading-none text-[#f4f1ea]">
                {health.toFixed(1)}
                <span className="text-[13px] text-[#8e949c]">%</span>
              </div>
              <div className="mt-1 font-mono text-[9px] uppercase tracking-[0.2em] text-[#8e949c]">All regions nominal</div>
            </div>
          </div>
        </Panel>
        <Panel title="Active Services" delay={3.0} className="[--fx:-18px] [--ry:7deg]">
          <div className="flex items-end justify-between">
            <div className="font-display text-[26px] font-semibold leading-none text-[#f4f1ea]">
              {nodes}
              <span className="text-[13px] text-[#8e949c]"> / {NODE_COUNT}</span>
            </div>
            <svg viewBox="0 0 60 26" className="h-[26px] w-[60px]">
              {bars.map((h, i) => (
                <rect key={i} x={i * 10 + 1} y={26 - h * 26} width="6" height={h * 26} fill="#c5cad2" fillOpacity={0.35 + h * 0.4} className="ld-bar" style={{ ["--d" as string]: `${3.2 + i * 0.1}s` }} />
              ))}
            </svg>
          </div>
        </Panel>
        <Panel title="Recovery Readiness" delay={5.1} className="[--fx:-18px] [--ry:7deg]">
          <div className="space-y-1.5">
            {RECOVERY.map((r, i) => {
              const on = t >= 5.2 + i * 0.28;
              return <Row key={r} k={r} on={on} v={<span className={on ? "text-[#c9a96e]" : ""}>{on ? "READY" : "···"}</span>} />;
            })}
          </div>
        </Panel>
      </div>
      </div>

      <div className="absolute right-[4.5vw] top-1/2 w-[232px] xl:right-[7vw]" style={{ transform: "translateY(-50%) rotateY(-7deg)" }}>
      <div className="ld-parallax flex flex-col gap-3" style={{ ["--kx" as string]: 16, ["--ky" as string]: 6 }}>
        <Panel title="Incident Monitoring" delay={3.5} className="[--fx:18px] [--ry:-7deg]">
          <div className="flex items-baseline justify-between">
            <div className="font-display text-[26px] font-semibold leading-none text-[#f4f1ea]">
              0<span className="text-[13px] text-[#8e949c]"> open</span>
            </div>
            <span className={`font-mono text-[9px] uppercase tracking-[0.2em] transition-opacity duration-500 ${t >= 3.7 ? "text-[#c5cad2] opacity-100" : "opacity-0"}`}>Detection online</span>
          </div>
          <svg viewBox="0 0 126 30" className="mt-2.5 h-[30px] w-full overflow-visible">
            <path d={sparkline} fill="none" stroke="#c5cad2" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" pathLength={1} className="ld-draw" style={{ ["--d" as string]: "3.4s", ["--dur" as string]: "1.4s" }} />
          </svg>
        </Panel>
        <Panel title="Root Cause Analysis" delay={3.9} className="[--fx:18px] [--ry:-7deg]">
          <div className="space-y-1.5">
            {RC_STEPS.map((s, i) => {
              const on = t >= 4.0 + i * 0.45;
              return <Row key={s} k={s} on={on} v={<span className={on ? "text-[#c5cad2]" : ""}>{on ? "●" : "○"}</span>} />;
            })}
          </div>
          <div className={`mt-2.5 border-t border-white/10 pt-2 font-mono text-[9.5px] uppercase tracking-[0.16em] transition-opacity duration-700 ${t >= 5.0 ? "text-[#c9a96e] opacity-100" : "opacity-0"}`}>
            Origin isolated · Inventory Sync
          </div>
        </Panel>
      </div>
      </div>
    </div>
  );
});

/** Compact status row for screens narrower than `lg`, where there is no room for side panels. */
export const StatusChips = memo(function StatusChips({ t }: { t: number }) {
  return (
    <ul className="flex max-w-[92vw] flex-wrap justify-center gap-x-2 gap-y-1.5 lg:hidden" aria-hidden="true">
      {STAGES.map((s) => {
        const on = t >= s.at;
        return (
          <li key={s.id} className={`flex items-center gap-1.5 rounded-full border px-2.5 py-1 font-mono text-[9px] uppercase tracking-[0.16em] transition-all duration-700 ${on ? "border-[#c5cad2]/30 bg-white/[0.05] text-[#dfe2e6]" : "border-white/5 text-[#8e949c]/40"}`}>
            <span className={`h-1 w-1 rounded-full ${on ? "bg-[#c9a96e] shadow-[0_0_6px_#c9a96e]" : "bg-[#8e949c]/40"}`} />
            {s.short}
          </li>
        );
      })}
    </ul>
  );
});
