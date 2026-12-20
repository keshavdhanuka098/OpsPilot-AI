import { motion, useReducedMotion } from "framer-motion";
import { Button } from "../components/Button";
import { Counter } from "../components/Counter";
import { SplitReveal } from "../components/SplitReveal";
import { ease } from "../lib/motion";
import { HeroVisual } from "./HeroVisual";

const STATS = [
  { to: 12, label: "Workflow stages" },
  { to: 7, label: "Specialist agents" },
  { to: 5, label: "Mandatory safety checks" },
  { to: 1, label: "Human approval, always" },
];

export function Hero() {
  const reduce = useReducedMotion();
  const rise = (delay: number) => ({
    initial: reduce ? false : ({ opacity: 0, y: 18 } as const),
    animate: { opacity: 1, y: 0 },
    transition: { duration: 1, ease, delay },
  });

  const scrollTo = (id: string) => () =>
    document.getElementById(id)?.scrollIntoView({ behavior: reduce ? "auto" : "smooth" });

  return (
    <section id="top" className="relative flex min-h-[100svh] flex-col overflow-hidden">
      <HeroVisual />

      <div className="container-x relative z-10 flex flex-1 flex-col justify-center pb-10 pt-32 md:pt-36">
        <motion.p className="eyebrow mb-7 flex items-center gap-4" {...rise(0.5)}>
          <span className="h-px w-10 bg-gold" /> The Art of Intelligent Recovery
        </motion.p>

        <SplitReveal
          as="h1"
          trigger="mount"
          delay={0.65}
          stagger={0.07}
          text={"When infrastructure fails,\nintelligence takes control."}
          lineClassName={["", "gold-text"]}
          className="display text-[clamp(34px,5.2vw,84px)] text-ivory"
        />

        <motion.p className="lead mt-8 max-w-[56ch]" {...rise(1.5)}>
          OpsPilot AI investigates infrastructure failures, predicts cascading impact, simulates
          recovery strategies and executes approved solutions.
        </motion.p>

        <motion.div className="mt-10 flex flex-col gap-4 sm:flex-row" {...rise(1.7)}>
          <Button to="/command-centre">Explore Command Centre</Button>
          <Button variant="ghost" onClick={scrollTo("intelligence")}>
            Discover how it works
          </Button>
        </motion.div>
      </div>

      <motion.div
        className="container-x relative z-10 pb-10"
        initial={reduce ? false : { opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={{ duration: 1.2, delay: 2 }}
      >
        <div className="grid grid-cols-2 gap-x-6 gap-y-6 border-t border-line/80 pt-7 md:grid-cols-4">
          {STATS.map((s) => (
            <div key={s.label}>
              <Counter to={s.to} className="font-display text-[44px] font-semibold leading-none text-ivory md:text-[52px]" />
              <p className="mt-2 font-mono text-[10px] uppercase tracking-label text-mute">{s.label}</p>
            </div>
          ))}
        </div>
      </motion.div>
    </section>
  );
}
