import { motion, useReducedMotion } from "framer-motion";
import { Counter } from "../components/Counter";
import { SplitReveal } from "../components/SplitReveal";
import { ease } from "../lib/motion";

type Tone = "critical" | "warning" | "success";

const STRATEGIES = [
  {
    key: "A",
    name: "Restart payment gateway",
    verdict: "Blocked",
    tone: "critical" as Tone,
    residual: 0.65,
    radius: "4 of 4 still hit",
    risk: "High · irreversible",
    time: "Fast, but recurs",
    gate: "Block: irreversible",
  },
  {
    key: "B",
    name: "Enlarge DB pool",
    verdict: "Blocked",
    tone: "warning" as Tone,
    residual: 0.65,
    radius: "4 of 4 still hit",
    risk: "Medium · DB change",
    time: "Moderate",
    gate: "Block: no rollback",
  },
  {
    key: "C",
    name: "Pause sync job",
    verdict: "Recommended",
    tone: "success" as Tone,
    residual: 0,
    radius: "0 services hit",
    risk: "Low · reversible",
    time: "Moderate, then stable",
    gate: "Release once approved",
    best: true,
  },
];

const ROWS: { label: string; get: (s: (typeof STRATEGIES)[number]) => string }[] = [
  { label: "Residual blast radius", get: (s) => s.radius },
  { label: "Operational risk", get: (s) => s.risk },
  { label: "Recovery time", get: (s) => s.time },
  { label: "Safety gate", get: (s) => s.gate },
];

const toneText: Record<Tone, string> = { critical: "text-critical", warning: "text-warning", success: "text-success" };
const toneBar: Record<Tone, string> = { critical: "bg-critical", warning: "bg-warning", success: "bg-success" };

export function Recovery() {
  const reduce = useReducedMotion();
  return (
    <section id="recovery" className="relative overflow-hidden border-t border-line/60 bg-obsidian py-28 md:py-40">
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -right-40 top-20 h-[520px] w-[520px] rounded-full"
        style={{ background: "radial-gradient(circle, rgba(201,169,110,0.09), transparent 65%)" }}
      />
      <div className="container-x relative">
        <p className="eyebrow mb-5">03 · Recovery</p>
        <SplitReveal
          text={"Don't guess the fix.\nSimulate the future."}
          lineClassName={["", "gold-text"]}
          className="display text-[clamp(34px,5vw,76px)] text-ivory"
        />
        <p className="lead mt-8 max-w-[62ch]">
          Before anything runs, three candidate fixes are tried on a twin of your dependency graph
          and compared on what each one leaves broken, how risky it is, and whether it can be undone.
        </p>

        <div className="mt-16 grid gap-5 lg:grid-cols-3">
          {STRATEGIES.map((s, i) => (
            <motion.article
              key={s.key}
              className={`relative flex flex-col rounded-lg border p-7 md:p-8 ${
                s.best ? "border-gold/60 bg-elevated shadow-glow" : "border-line bg-charcoal/80 shadow-card"
              }`}
              initial={reduce ? false : { opacity: 0, y: 36 }}
              whileInView={{ opacity: 1, y: 0 }}
              viewport={{ once: true, margin: "0px 0px -8% 0px" }}
              transition={{ duration: 0.95, ease, delay: i * 0.12 }}
            >
              <div className="flex items-center justify-between">
                <span className="font-mono text-[11px] uppercase tracking-label text-gold">Strategy {s.key}</span>
                <span className={`font-mono text-[10px] uppercase tracking-label ${toneText[s.tone]}`}>{s.verdict}</span>
              </div>
              <h3 className="mt-6 font-display text-[30px] font-semibold uppercase leading-[1.05] tracking-[0.03em] text-ivory">
                {s.name}
              </h3>

              <div className="mt-8">
                <p className="font-mono text-[10px] uppercase tracking-label text-mute">Residual business impact</p>
                <div className="mt-2 flex items-end justify-between">
                  <Counter to={s.residual} decimals={2} className="font-display text-[56px] font-semibold leading-none text-ivory" />
                  <span className="pb-1 font-mono text-[10px] uppercase tracking-label text-mute">of 1.00</span>
                </div>
                <div className="mt-3 h-1.5 w-full overflow-hidden rounded-full bg-line">
                  <motion.div
                    className={`h-full origin-left rounded-full ${toneBar[s.tone]}`}
                    style={{ width: `${Math.max(s.residual, 0.012) * 100}%` }}
                    initial={reduce ? false : { scaleX: 0 }}
                    whileInView={{ scaleX: 1 }}
                    viewport={{ once: true }}
                    transition={{ duration: 1.3, ease, delay: 0.3 + i * 0.12 }}
                  />
                </div>
              </div>

              <dl className="mt-8 divide-y divide-line/70 border-t border-line/70">
                {ROWS.map((r) => (
                  <div key={r.label} className="flex items-baseline justify-between gap-4 py-3.5">
                    <dt className="font-mono text-[10px] uppercase tracking-label text-mute">{r.label}</dt>
                    <dd className="text-right text-[14px] text-ivory">{r.get(s)}</dd>
                  </div>
                ))}
              </dl>
            </motion.article>
          ))}
        </div>

        <p className="mt-8 font-mono text-[10px] uppercase tracking-label text-mute">
          Incident H1 · simulated on synthetic data · estimates only, not verified production outcomes
        </p>
      </div>
    </section>
  );
}
