import { motion, useReducedMotion } from "framer-motion";
import { SplitReveal } from "../components/SplitReveal";
import { ease } from "../lib/motion";

const LAYERS = [
  {
    tag: "Interface",
    title: "Command Centre",
    items: ["React", "TypeScript", "Tailwind CSS", "React Flow", "Recharts"],
  },
  {
    tag: "Service",
    title: "API layer",
    items: ["Python", "FastAPI", "Pydantic"],
  },
  {
    tag: "Agents",
    title: "One orchestrator, seven specialists",
    items: [
      "Sentinel",
      "Dependency Intelligence",
      "Root Cause Investigator",
      "Recovery Strategist",
      "Simulation",
      "Execution",
      "Intelligence Reporter",
    ],
    highlight: true,
  },
  {
    tag: "Safety",
    title: "Recovery safety gate",
    items: ["Five mandatory checks", "Human approval", "Rollback plan", "Audit log"],
    highlight: true,
  },
  {
    tag: "Memory",
    title: "Graph and incident memory",
    items: ["NetworkX", "SQLite", "Evidence and approved fixes"],
  },
  {
    tag: "Delivery",
    title: "Build and ship",
    items: ["Docker", "GitHub", "Vercel", "Render"],
  },
];

export function Architecture() {
  const reduce = useReducedMotion();
  return (
    <section id="architecture" className="relative border-t border-line/60 bg-obsidian py-28 md:py-40">
      <div className="container-x">
        <p className="eyebrow mb-5">05 · Architecture</p>
        <div className="grid gap-10 md:grid-cols-[1.2fr_1fr] md:items-end">
          <SplitReveal
            text={"Lean core.\nSafe by construction."}
            lineClassName={["", "gold-text"]}
            className="display text-[clamp(34px,5vw,76px)] text-ivory"
          />
          <p className="lead">
            A focused stack that keeps reasoning, simulation and execution separate, with the safety gate
            standing between a decision and any change to your infrastructure.
          </p>
        </div>

        <div className="relative mt-16">
          {/* spine */}
          <motion.span
            aria-hidden="true"
            className="absolute bottom-6 left-[19px] top-6 w-px origin-top bg-gradient-to-b from-gold via-gold/40 to-transparent md:left-[27px]"
            initial={reduce ? false : { scaleY: 0 }}
            whileInView={{ scaleY: 1 }}
            viewport={{ once: true, margin: "0px 0px -10% 0px" }}
            transition={{ duration: 2, ease }}
          />
          <ol className="space-y-4">
            {LAYERS.map((l, i) => (
              <motion.li
                key={l.tag}
                className="relative grid gap-5 pl-12 md:grid-cols-[260px_1fr] md:gap-10 md:pl-16"
                initial={reduce ? false : { opacity: 0, x: -18 }}
                whileInView={{ opacity: 1, x: 0 }}
                viewport={{ once: true, margin: "0px 0px -6% 0px" }}
                transition={{ duration: 0.8, ease, delay: 0.05 }}
              >
                <span
                  aria-hidden="true"
                  className={`absolute left-[12px] top-8 h-4 w-4 rotate-45 border md:left-5 ${
                    l.highlight ? "border-gold bg-gold" : "border-gold/60 bg-obsidian"
                  }`}
                />
                <div className="pt-5">
                  <p className="font-mono text-[10px] uppercase tracking-label text-gold">
                    {String(i + 1).padStart(2, "0")} · {l.tag}
                  </p>
                  <h3 className="mt-2 font-display text-[26px] font-semibold uppercase leading-[1.05] tracking-[0.03em] text-ivory">
                    {l.title}
                  </h3>
                </div>
                <div
                  className={`flex flex-wrap content-center gap-2.5 rounded-lg border p-5 ${
                    l.highlight ? "border-gold/40 bg-elevated" : "border-line bg-charcoal/70"
                  }`}
                >
                  {l.items.map((it) => (
                    <span
                      key={it}
                      className="rounded-sm border border-line bg-deep px-3 py-1.5 font-mono text-[11px] tracking-wide text-ivory"
                    >
                      {it}
                    </span>
                  ))}
                </div>
              </motion.li>
            ))}
          </ol>
        </div>

        <p className="mt-10 font-mono text-[10px] uppercase tracking-label text-mute">
          Prototype built · full stack proposed
        </p>
      </div>
    </section>
  );
}
