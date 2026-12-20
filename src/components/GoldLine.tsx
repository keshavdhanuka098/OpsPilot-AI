import { motion, useReducedMotion } from "framer-motion";
import { ease } from "../lib/motion";

type Props = {
  orientation?: "h" | "v";
  className?: string;
  delay?: number;
  duration?: number;
};

/** A hairline that draws itself in when scrolled into view. */
export function GoldLine({ orientation = "h", className = "", delay = 0, duration = 1.4 }: Props) {
  const reduce = useReducedMotion();
  const horizontal = orientation === "h";
  const hidden = horizontal ? { scaleX: 0 } : { scaleY: 0 };
  const shown = horizontal ? { scaleX: 1 } : { scaleY: 1 };
  return (
    <motion.span
      aria-hidden="true"
      className={`block ${
        horizontal
          ? "h-px w-full origin-left bg-gradient-to-r from-gold via-gold/60 to-transparent"
          : "h-full w-px origin-top bg-gradient-to-b from-gold via-gold/60 to-transparent"
      } ${className}`}
      initial={reduce ? false : hidden}
      whileInView={shown}
      viewport={{ once: true, margin: "0px 0px -10% 0px" }}
      transition={{ duration, delay, ease }}
    />
  );
}
