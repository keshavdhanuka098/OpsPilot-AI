import { motion, useReducedMotion, useScroll, useTransform } from "framer-motion";
import { useRef } from "react";
import { Emblem } from "../brand/Logo";
import { Button } from "../components/Button";
import { GoldParticles } from "../components/GoldParticles";
import { SplitReveal } from "../components/SplitReveal";

export function FinalCTA() {
  const ref = useRef<HTMLElement>(null);
  const reduce = useReducedMotion();
  const { scrollYProgress } = useScroll({ target: ref, offset: ["start end", "end start"] });
  const y = useTransform(scrollYProgress, [0, 1], ["-8%", "12%"]);

  return (
    <section ref={ref} className="relative flex min-h-[88svh] items-center overflow-hidden border-t border-line/60 bg-obsidian py-28">
      <div
        aria-hidden="true"
        className="absolute inset-0"
        style={{
          background:
            "radial-gradient(ellipse 60% 50% at 50% 50%, rgba(201,169,110,0.14), transparent 70%)",
        }}
      />
      {!reduce && <GoldParticles count={50} speed={0.6} />}
      {/* Centering lives on the outer element: Framer's `y` would override a Tailwind translate. */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute left-1/2 top-1/2 w-[min(120vw,820px)] -translate-x-1/2 -translate-y-1/2 opacity-[0.07]"
      >
        <motion.div style={{ y }}>
          <Emblem size="100%" />
        </motion.div>
      </div>

      <div className="container-x relative text-center">
        <p className="eyebrow mb-7">The Art of Intelligent Recovery</p>
        <SplitReveal
          text={"Infrastructure deserves\nmore than monitoring."}
          lineClassName={["", "gold-text"]}
          className="display mx-auto text-[clamp(32px,5.4vw,84px)] text-ivory"
        />
        <div className="mt-12 flex justify-center">
          <Button to="/command-centre">Enter OpsPilot</Button>
        </div>
      </div>
    </section>
  );
}
