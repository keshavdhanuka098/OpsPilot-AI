import { motion, useReducedMotion, type Variants } from "framer-motion";
import { ease } from "../lib/motion";

type Props = {
  /** Use "\n" for explicit line breaks. */
  text: string;
  as?: "h1" | "h2" | "h3" | "p";
  className?: string;
  /** Extra class per line applied to each word (e.g. gold gradient on line 2). */
  lineClassName?: string[];
  delay?: number;
  stagger?: number;
  trigger?: "view" | "mount";
};

const MotionTags = { h1: motion.h1, h2: motion.h2, h3: motion.h3, p: motion.p } as const;

/** Staggered word-by-word reveal (each word rises out of a mask). */
export function SplitReveal({
  text,
  as = "h2",
  className = "",
  lineClassName = [],
  delay = 0,
  stagger = 0.06,
  trigger = "view",
}: Props) {
  const reduce = useReducedMotion();
  const Tag = MotionTags[as];
  const lines = text.split("\n");

  const container: Variants = {
    hidden: {},
    show: { transition: { staggerChildren: stagger, delayChildren: delay } },
  };
  const word: Variants = {
    hidden: { y: "118%" },
    show: { y: "0%", transition: { duration: 0.95, ease } },
  };

  const motionProps = reduce
    ? { initial: false as const, animate: "show" }
    : trigger === "view"
      ? {
          initial: "hidden",
          whileInView: "show",
          viewport: { once: true, margin: "0px 0px -12% 0px" },
        }
      : { initial: "hidden", animate: "show" };

  return (
    <Tag className={className} variants={container} aria-label={lines.join(" ")} {...motionProps}>
      {lines.map((line, li) => (
        <span key={li} aria-hidden="true" className="block">
          {line.split(" ").map((w, wi) => (
            <span
              key={wi}
              className="mr-[0.24em] inline-block overflow-hidden pb-[0.14em] align-top"
              style={{ marginBottom: "-0.14em" }}
            >
              <motion.span className={`inline-block ${lineClassName[li] ?? ""}`} variants={word}>
                {w}
              </motion.span>
            </span>
          ))}
        </span>
      ))}
    </Tag>
  );
}
