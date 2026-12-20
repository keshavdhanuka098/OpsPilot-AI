import { motion, useReducedMotion } from "framer-motion";
import { useEffect, useRef, useState } from "react";
import { ramp, smooth } from "../lib/motion";
import "./loader.css";
import { HOLD_MS, LOADER_MS, progressAt } from "./progress";
import { useBootReadiness } from "./readiness";
import { Backdrop } from "./scene/Backdrop";
import { Environment } from "./scene/Environment";
import { InfraGraph } from "./scene/InfraGraph";
import { LoaderEmblem, LoaderWordmark } from "./scene/LoaderLogo";
import { SidePanels, StatusChips } from "./scene/Panels";

type Props = {
  /** Fired the moment the hold ends and the fade begins, so the app can mount beneath it. */
  onHandoff: () => void;
  /** Fired once the fade has finished and the loader can unmount. */
  onExited: () => void;
};

/** Progress is held here until what the first screen needs has really loaded. */
const HOLD_PCT = 95;
const FINISH_MS = 400;
/** Past the 7s sequence, how long we keep waiting before continuing with limited data. */
const WAIT_CAP_MS = 15000;

const TAGLINE = [
  ["Monitor", 2.4],
  ["Analyse", 3.6],
  ["Resolve", 4.6],
  ["Prevent", 5.6],
] as const;

const STAGE_MESSAGES = [
  "Initialising secure environment",
  "Loading OpsPilot identity",
  "Mapping infrastructure dependencies",
  "Calibrating monitoring",
  "Tracing root-cause pathways",
  "Verifying recovery readiness",
];

/**
 * Seven-second cinematic loader.
 *
 * The choreography (CSS, one shared clock) always runs for seven seconds. The progress bar, the messages and the
 * hand-off are NOT choreography: they follow what the first screen really needs (fonts, route chunk, first data),
 * so the loader never claims "ready" — or 100% — while something essential is still loading.
 */
export function LoadingScreen({ onHandoff, onExited }: Props) {
  const reduce = !!useReducedMotion();
  const { tasks, settled, pending, failed } = useBootReadiness();
  const [ms, setMs] = useState(0);
  const [leaving, setLeaving] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const doneRef = useRef(false);
  const msRef = useRef(0);
  const settledRef = useRef(false);
  const readyAtRef = useRef<number | null>(null);
  const [readyAt, setReadyAt] = useState<number | null>(null);

  // Record the moment the essentials settled (on the loader's own clock).
  useEffect(() => {
    settledRef.current = settled;
    if (settled && readyAtRef.current === null) {
      readyAtRef.current = msRef.current;
      setReadyAt(msRef.current);
    }
  }, [settled]);

  useEffect(() => {
    let raf = 0;
    let start: number | null = null;
    const handoff = () => {
      if (doneRef.current) return;
      doneRef.current = true;
      setLeaving(true);
      onHandoff();
    };
    const tick = (now: number) => {
      if (start === null) start = now;
      const elapsed = now - start;
      msRef.current = elapsed;
      setMs(elapsed);
      const ra = readyAtRef.current;
      const finishAt = ra === null ? Infinity : Math.max(LOADER_MS, ra + FINISH_MS);
      if (elapsed >= finishAt + HOLD_MS || elapsed >= LOADER_MS + WAIT_CAP_MS) {
        handoff();
        return;
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prev;
    };
  }, []);

  // Subtle pointer parallax through two CSS variables (no re-render).
  useEffect(() => {
    if (reduce) return;
    const el = rootRef.current;
    if (!el) return;
    const move = (e: PointerEvent) => {
      el.style.setProperty("--px", String((e.clientX / window.innerWidth - 0.5) * 2));
      el.style.setProperty("--py", String((e.clientY / window.innerHeight - 0.5) * 2));
    };
    window.addEventListener("pointermove", move, { passive: true });
    return () => window.removeEventListener("pointermove", move);
  }, [reduce]);

  // ---- progress: scripted curve, but gated by real readiness -----------------------------------------------
  const base = progressAt(ms);
  const waitedTooLong = !settled && ms >= LOADER_MS + WAIT_CAP_MS;
  let pct: number;
  if (!settled) pct = Math.min(base, HOLD_PCT);
  else if (readyAt === null || readyAt <= LOADER_MS) pct = base;
  else pct = HOLD_PCT + (100 - HOLD_PCT) * smooth(ramp(ms, readyAt, readyAt + FINISH_MS));
  const shown = pct >= 99.95 ? 100 : Math.floor(pct);
  const complete = settled && shown === 100;

  const t = Math.min(ms, LOADER_MS) / 1000;
  const vt = reduce ? 7 : t; // clock for the scripted visuals; reduced motion shows the finished scene

  let message: string;
  let tone: "run" | "wait" | "ok" | "warn" = "run";
  if (waitedTooLong) {
    message = "Continuing with limited data";
    tone = "warn";
  } else if (complete) {
    if (failed.length) {
      message = `Opening with limited data · ${failed.map((f) => f.label).join(", ")} unavailable`;
      tone = "warn";
    } else {
      message = "System ready";
      tone = "ok";
    }
  } else if (ms >= LOADER_MS) {
    message = pending.length ? `Waiting for ${pending[0]!.label.toLowerCase()}` : "Finalising";
    tone = "wait";
  } else if (ms >= 6000) {
    message = settled ? "Entering command centre" : STAGE_MESSAGES[5]!;
  } else {
    message = STAGE_MESSAGES[Math.min(5, Math.floor(ms / 1000))]!;
  }

  return (
    <motion.div
      ref={rootRef}
      role="status"
      aria-live="polite"
      aria-label={`Loading OpsPilot AI, ${shown} percent. ${message}`}
      data-testid="loader"
      data-progress={shown}
      data-ready={complete && !failed.length ? "true" : "false"}
      className="ld-root fixed inset-0 z-[100] flex flex-col items-center justify-center overflow-hidden"
      initial={{ opacity: 1 }}
      animate={{ opacity: leaving ? 0 : 1, scale: leaving ? 1.035 : 1 }}
      transition={{ duration: leaving ? 0.75 : 0, ease: [0.22, 1, 0.36, 1] }}
      onAnimationComplete={() => {
        if (leaving) onExited();
      }}
    >
      <Environment />
      <Backdrop />
      <SidePanels t={vt} />

      <div className="relative z-20 flex w-full flex-col items-center px-4 pb-[7vh]">
        <div className="ld-parallax h-[min(21vh,176px)] min-h-[84px]" style={{ ["--kx" as string]: 6, ["--ky" as string]: 3 }}>
          <LoaderEmblem className="h-full w-auto" />
        </div>
        <LoaderWordmark className="mt-[min(2.4vh,18px)] h-[min(5.6vh,46px)] min-h-[26px] w-auto max-w-[84vw]" />

        <p className="mt-[min(2vh,16px)] flex flex-wrap justify-center gap-x-2.5 font-mono text-[9.5px] uppercase tracking-[0.3em] text-[#aeb3ba] sm:text-[10.5px]">
          {TAGLINE.map(([w, d], i) => (
            <span key={w} className="flex items-center gap-2.5">
              <span className="ld-word" style={{ ["--d" as string]: `${d}s` }}>
                {w}
              </span>
              {i < TAGLINE.length - 1 && <span className="text-[#c9a96e]/60">•</span>}
            </span>
          ))}
        </p>

        <div className="mt-[min(2.6vh,22px)] h-[clamp(96px,16vh,160px)] w-[min(92vw,620px)]">
          <InfraGraph />
        </div>

        <div className="mt-[min(1.6vh,12px)]">
          <StatusChips t={vt} />
        </div>

        {/* progress */}
        <div className="ld-in mt-[min(3vh,26px)] w-[min(82vw,440px)]" style={{ ["--d" as string]: "2.4s" }}>
          <div className="relative h-px w-full bg-white/10">
            <div
              className="absolute inset-y-0 left-0 w-full origin-left"
              style={{
                transform: `scaleX(${pct / 100})`,
                background: "linear-gradient(90deg,#6f757d,#c5cad2 62%,#e5d2a8)",
                boxShadow: `0 0 ${complete ? 14 : 7}px rgba(201,169,110,${complete ? 0.8 : 0.45})`,
              }}
            />
            <div className="absolute -top-[1.5px] h-[4px] w-[4px] -translate-x-1/2 rounded-full bg-[#f4f1ea]" style={{ left: `${pct}%`, opacity: complete ? 0 : 1 }} />
          </div>
          <div className="mt-3.5 flex items-baseline justify-between gap-4 font-mono text-[10.5px] uppercase tracking-[0.18em]">
            <span
              key={message}
              className={`ld-msg min-w-0 flex-1 truncate text-left ${tone === "ok" ? "text-[#e5d2a8]" : tone === "warn" ? "text-[#d9a45b]" : tone === "wait" ? "ld-wait text-[#c5cad2]" : "text-[#93979d]"}`}
            >
              {message}
            </span>
            <span className="tabular-nums text-[#f4f1ea]" data-testid="loader-pct">
              {shown}%
            </span>
          </div>

          {/* what the first screen is really waiting for */}
          <ul className="mx-auto mt-3.5 flex w-fit justify-center gap-3 whitespace-nowrap rounded-full border border-white/10 bg-black/60 px-3 py-1.5 font-mono text-[8.5px] sm:gap-4 sm:px-4 sm:text-[9.5px] uppercase tracking-[0.16em] backdrop-blur-sm" aria-label="Startup checks">
            {tasks.map((k) => (
              <li key={k.id} data-task={k.id} data-state={k.state} className={`flex items-center gap-1.5 ${k.state === "pending" ? "ld-wait text-[#8e949c]" : k.state === "failed" ? "text-[#d9a45b]" : "text-[#c5cad2]"}`}>
                <span className={`h-1 w-1 rounded-full ${k.state === "pending" ? "bg-[#8e949c]" : k.state === "failed" ? "bg-[#d9a45b]" : "bg-[#c9a96e]"}`} />
                {k.label}
              </li>
            ))}
          </ul>
        </div>
      </div>

      <p className="ld-in pointer-events-none absolute inset-x-0 top-4 z-20 text-center font-mono text-[10px] uppercase tracking-[0.42em] text-[#c9a96e] sm:top-5 sm:text-[11px]" style={{ ["--d" as string]: "0.9s" }}>
        Team Alchemist
      </p>

      <p className="ld-in pointer-events-none absolute inset-x-0 bottom-3 z-20 text-center font-mono text-[8.5px] uppercase tracking-[0.22em] text-[#8e949c]/80" style={{ ["--d" as string]: "3s" }}>
        Preview metrics · illustrative, not live data
      </p>
    </motion.div>
  );
}
