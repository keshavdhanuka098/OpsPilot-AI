import { AnimatePresence, motion, useMotionValueEvent, useScroll, useSpring } from "framer-motion";
import { useState } from "react";
import { Link } from "react-router-dom";
import { HorizontalLogo } from "../brand/Logo";
import { Button } from "../components/Button";
import { ease } from "../lib/motion";

const LINKS = [
  ["Problem", "problem"],
  ["Intelligence", "intelligence"],
  ["Recovery", "recovery"],
  ["Safety", "safety"],
  ["Architecture", "architecture"],
] as const;

export function Nav() {
  const { scrollY, scrollYProgress } = useScroll();
  const progress = useSpring(scrollYProgress, { stiffness: 120, damping: 28, mass: 0.4 });
  const [solid, setSolid] = useState(false);
  const [open, setOpen] = useState(false);

  useMotionValueEvent(scrollY, "change", (v) => setSolid(v > 40));

  return (
    <motion.header
      className={`fixed inset-x-0 top-0 z-50 transition-colors duration-500 ${
        solid || open ? "border-b border-line/70 bg-obsidian/85 backdrop-blur-md" : "border-b border-transparent"
      }`}
      initial={{ y: -24, opacity: 0 }}
      animate={{ y: 0, opacity: 1 }}
      transition={{ duration: 0.9, ease, delay: 0.3 }}
    >
      <div className="container-x flex h-[68px] items-center justify-between">
        <Link to="/" aria-label="OpsPilot AI home" className="shrink-0">
          <HorizontalLogo height={30} />
        </Link>

        <nav aria-label="Primary" className="hidden items-center gap-9 lg:flex">
          {LINKS.map(([label, id]) => (
            <a
              key={id}
              href={`#${id}`}
              className="group relative font-mono text-[11px] uppercase tracking-label text-mute transition-colors hover:text-ivory"
            >
              {label}
              <span className="absolute -bottom-1.5 left-0 h-px w-full origin-left scale-x-0 bg-gold transition-transform duration-500 ease-royal group-hover:scale-x-100" />
            </a>
          ))}
        </nav>

        <div className="flex items-center gap-3">
          <div className="hidden sm:block">
            <Button to="/command-centre" size="sm">
              Enter OpsPilot
            </Button>
          </div>
          <button
            type="button"
            className="flex h-10 w-10 items-center justify-center rounded-md border border-line text-ivory lg:hidden"
            aria-label={open ? "Close menu" : "Open menu"}
            aria-expanded={open}
            onClick={() => setOpen((o) => !o)}
          >
            <svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden="true">
              {open ? (
                <path d="M3 3l12 12M15 3 3 15" stroke="currentColor" strokeWidth="1.3" />
              ) : (
                <path d="M2 5h14M2 9h14M2 13h14" stroke="currentColor" strokeWidth="1.3" />
              )}
            </svg>
          </button>
        </div>
      </div>

      <AnimatePresence>
        {open && (
          <motion.nav
            aria-label="Mobile"
            className="overflow-hidden border-t border-line/70 lg:hidden"
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.4, ease }}
          >
            <div className="container-x flex flex-col gap-1 py-4">
              {LINKS.map(([label, id]) => (
                <a
                  key={id}
                  href={`#${id}`}
                  onClick={() => setOpen(false)}
                  className="py-3 font-mono text-[12px] uppercase tracking-label text-ivory"
                >
                  {label}
                </a>
              ))}
              <div className="pt-3 sm:hidden">
                <Button to="/command-centre" size="sm" className="w-full">
                  Enter OpsPilot
                </Button>
              </div>
            </div>
          </motion.nav>
        )}
      </AnimatePresence>

      <motion.div
        aria-hidden="true"
        className="absolute inset-x-0 bottom-[-1px] h-px origin-left bg-gradient-to-r from-gold-muted via-gold to-gold-pale"
        style={{ scaleX: progress }}
      />
    </motion.header>
  );
}
