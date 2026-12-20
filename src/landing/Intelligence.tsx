import { motion, useReducedMotion } from "framer-motion";
import { Counter } from "../components/Counter";
import { GoldLine } from "../components/GoldLine";
import { SplitReveal } from "../components/SplitReveal";
import { ease } from "../lib/motion";

const STAGES = [
  { n: "01", title: "Detection", agent: "Sentinel Agent", body: "Turns noisy alerts into a single incident signal." },
  { n: "02", title: "Investigation", agent: "Root Cause Investigator", body: "Gathers evidence and forms competing hypotheses." },
  { n: "03", title: "Dependency mapping", agent: "Dependency Intelligence Agent", body: "Builds the live graph of what depends on what." },
  {
    n: "04",
    title: "Root cause analysis",
    agent: "Evidence Confidence Engine",
    body: "Weighs evidence for, against and missing. If confidence is low, it abstains and escalates.",
  },
  { n: "05", title: "Blast radius prediction", agent: "Dependency Intelligence + Simulation", body: "Finds affected services, scores severity and ranks by business impact." },
  { n: "06", title: "Recovery simulation", agent: "Simulation Agent", body: "Tries candidate fixes on a twin of the graph, ranked and risk-scored." },
  { n: "07", title: "Human approval", agent: "Your engineer", body: "Approve or reject. Nothing runs without a person saying yes.", emphasis: true },
  { n: "08", title: "Execution", agent: "Execution Agent", body: "Runs the approved action through the safety gate, with a rollback plan." },
  { n: "09", title: "Verification", agent: "Intelligence Reporter", body: "Confirms the outcome, writes the report and updates incident memory." },
] as const;

export function Intelligence() {
  const reduce = useReducedMotion();
  return (
    <section id="intelligence" className="relative border-t border-line/60 bg-deep py-28 md:py-40">
      <div className="container-x">
        <p className="eyebrow mb-5">02 · Intelligence</p>
        <div className="grid gap-10 md:grid-cols-[1.25fr_1fr] md:items-end">
          <SplitReveal
            text={"From detection\nto understanding."}
            lineClassName={["", "gold-text"]}
            className="display text-[clamp(34px,5vw,76px)] text-ivory"
          />
          <p className="lead">
            One orchestrator coordinates seven specialist agents through a twelve-stage workflow.
            These are the nine moments that matter most.
          </p>
        </div>

        <ol className="mt-16 grid gap-px overflow-hidden rounded-lg border border-line bg-line sm:grid-cols-2 lg:grid-cols-3">
          {STAGES.map((s, i) => (
            <motion.li
              key={s.n}
              className={`group relative flex flex-col bg-charcoal p-7 transition-colors duration-500 hover:bg-elevated md:p-8 ${
                "emphasis" in s && s.emphasis ? "bg-elevated" : ""
              }`}
              initial={reduce ? false : { opacity: 0, y: 28 }}
              whileInView={{ opacity: 1, y: 0 }}
              viewport={{ once: true, margin: "0px 0px -8% 0px" }}
              transition={{ duration: 0.9, ease, delay: (i % 3) * 0.09 }}
            >
              <div className="flex items-start justify-between">
                <span className="font-mono text-[12px] tracking-label text-gold">{s.n}</span>
                {"emphasis" in s && s.emphasis && (
                  <span className="rounded-sm border border-gold/50 px-2 py-0.5 font-mono text-[9px] uppercase tracking-label text-gold-pale">
                    Human in the loop
                  </span>
                )}
              </div>
              <h3 className="mt-8 font-display text-[28px] font-semibold uppercase leading-[1.05] tracking-[0.03em] text-ivory">
                {s.title}
              </h3>
              <p className="mt-4 text-[15px] leading-relaxed text-mute">{s.body}</p>
              <p className="mt-auto pt-6 font-mono text-[10px] uppercase tracking-label text-gold-muted">{s.agent}</p>
              <span className="absolute inset-x-0 bottom-0 h-px origin-left scale-x-0 bg-gold transition-transform duration-700 ease-royal group-hover:scale-x-100" />
            </motion.li>
          ))}
        </ol>

        <div className="mt-16 grid gap-8 md:grid-cols-3">
          {[
            { to: 9, label: "Stages from signal to verified fix" },
            { to: 3, label: "Candidate recoveries simulated per incident" },
            { to: 0, label: "Actions executed without approval" },
          ].map((m) => (
            <div key={m.label}>
              <GoldLine />
              <Counter to={m.to} className="mt-5 block font-display text-[64px] font-semibold leading-none text-ivory" />
              <p className="mt-3 font-mono text-[10px] uppercase tracking-label text-mute">{m.label}</p>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
