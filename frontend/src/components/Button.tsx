import { motion } from "framer-motion";
import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { ease } from "../lib/motion";

type Props = {
  children: ReactNode;
  variant?: "primary" | "ghost";
  size?: "md" | "sm";
  to?: string;
  onClick?: () => void;
  className?: string;
};

function Arrow() {
  return (
    <svg
      aria-hidden="true"
      width="14"
      height="14"
      viewBox="0 0 14 14"
      fill="none"
      className="relative z-10 transition-transform duration-300 group-hover:translate-x-1"
    >
      <path d="M1 7h11M8 2.5 12.5 7 8 11.5" stroke="currentColor" strokeWidth="1.3" />
    </svg>
  );
}

export function Button({ children, variant = "primary", size = "md", to, onClick, className = "" }: Props) {
  const classes = [
    "group relative inline-flex items-center justify-center gap-3 overflow-hidden rounded-[6px]",
    "font-mono text-[12px] uppercase tracking-label transition-colors duration-300",
    size === "md" ? "h-12 px-7" : "h-10 px-5",
    variant === "primary"
      ? "bg-gold text-obsidian hover:bg-gold-pale"
      : "border border-gold/40 text-ivory hover:border-gold hover:bg-gold/10",
    className,
  ].join(" ");

  const inner = (
    <>
      {variant === "primary" && (
        <span
          aria-hidden="true"
          className="absolute inset-y-0 -left-1/2 w-1/3 -skew-x-12 bg-white/40 opacity-0 transition-all duration-700 ease-royal group-hover:left-[120%] group-hover:opacity-100"
        />
      )}
      <span className="relative z-10">{children}</span>
      <Arrow />
    </>
  );

  return (
    <motion.span
      className="inline-flex"
      whileHover={{ y: -2 }}
      whileTap={{ scale: 0.98 }}
      transition={{ duration: 0.25, ease }}
    >
      {to ? (
        <Link to={to} className={classes} onClick={onClick}>
          {inner}
        </Link>
      ) : (
        <button type="button" className={classes} onClick={onClick}>
          {inner}
        </button>
      )}
    </motion.span>
  );
}
