import { AnimatePresence, motion } from "framer-motion";
import { useState, type ReactNode } from "react";
import { ease } from "../../lib/motion";
import type { HealthState, Severity } from "../types";
import { SEVERITY_META, STATE_META } from "../utils/format";

export function PageHeader({ eyebrow = "Prevention Mode", title, lead, right }: { eyebrow?: string; title: string; lead?: ReactNode; right?: ReactNode }) {
  return (
    <header className="mb-8 flex flex-col gap-5 md:flex-row md:items-end md:justify-between">
      <div className="min-w-0">
        <p className="eyebrow">{eyebrow}</p>
        <h1 className="display mt-3 text-[clamp(28px,3.4vw,44px)] text-ivory">{title}</h1>
        {lead && <p className="mt-3 max-w-3xl text-[15px] leading-relaxed text-mute">{lead}</p>}
      </div>
      {right && <div className="flex flex-wrap items-center gap-3">{right}</div>}
    </header>
  );
}

export function Panel({ title, subtitle, action, children, className = "", tone }: {
  title?: ReactNode; subtitle?: ReactNode; action?: ReactNode; children: ReactNode; className?: string; tone?: "gold";
}) {
  return (
    <section className={`panel flex min-w-0 flex-col ${tone === "gold" ? "border-gold/30" : ""} ${className}`}>
      {(title || action) && (
        <div className="flex items-start justify-between gap-3 border-b border-line/80 px-5 py-4">
          <div className="min-w-0">
            {title && <h2 className="font-mono text-[11px] uppercase tracking-label text-gold">{title}</h2>}
            {subtitle && <p className="mt-1 text-[12.5px] leading-relaxed text-mute">{subtitle}</p>}
          </div>
          {action && <div className="flex shrink-0 flex-wrap items-center gap-2">{action}</div>}
        </div>
      )}
      <div className="min-h-0 flex-1 p-5">{children}</div>
    </section>
  );
}

export function SimulatedTag({ children = "Simulated" }: { children?: ReactNode }) {
  return (
    <span className="inline-flex items-center gap-1.5 rounded-[4px] border border-gold/40 px-2 py-[3px] font-mono text-[10px] uppercase tracking-label text-gold">
      <span aria-hidden className="h-1 w-1 rotate-45 bg-gold" />
      {children}
    </span>
  );
}

export function Stat({ label, value, sub, color }: { label: string; value: ReactNode; sub?: ReactNode; color?: string }) {
  return (
    <div className="rounded-md border border-line bg-deep/60 p-4">
      <p className="text-[12px] text-mute">{label}</p>
      <p className="mt-1.5 font-display text-[32px] font-semibold leading-none text-ivory" style={color ? { color } : undefined}>{value}</p>
      {sub && <p className="mt-2 text-[12px] leading-snug text-mute">{sub}</p>}
    </div>
  );
}

export function StateBadge({ state, size = "sm" }: { state: HealthState; size?: "sm" | "md" }) {
  const m = STATE_META[state];
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 ${size === "md" ? "py-1 text-[12px]" : "py-0.5 text-[11px]"}`} style={{ borderColor: `${m.color}66`, color: m.color, background: `${m.color}14` }}>
      <span className="h-1.5 w-1.5 rounded-full" style={{ background: m.color }} />
      {m.label}
    </span>
  );
}

export function SeverityBadge({ severity }: { severity: Severity }) {
  const m = SEVERITY_META[severity];
  return (
    <span className="inline-flex items-center rounded-[4px] border px-2 py-0.5 font-mono text-[10px] uppercase tracking-label" style={{ borderColor: `${m.color}77`, color: m.color, background: `${m.color}12` }}>
      {m.label}
    </span>
  );
}

export function Chip({ children, active, onClick, title }: { children: ReactNode; active?: boolean; onClick?: () => void; title?: string }) {
  const cls = `inline-flex items-center rounded-full border px-3 py-1 text-[12px] transition-colors ${
    active ? "border-gold bg-gold/15 text-gold-pale" : "border-line text-mute hover:border-gold/40 hover:text-ivory"
  }`;
  return onClick ? (
    <button type="button" onClick={onClick} className={cls} aria-pressed={active} title={title}>{children}</button>
  ) : (
    <span className={cls} title={title}>{children}</span>
  );
}

export function Tag({ children, color }: { children: ReactNode; color?: string }) {
  return (
    <span className="inline-flex items-center rounded-[4px] border border-line bg-elevated/70 px-2 py-0.5 text-[11px] text-ivory/80" style={color ? { borderColor: `${color}55`, color } : undefined}>
      {children}
    </span>
  );
}

type BtnProps = {
  children: ReactNode; onClick?: () => void; variant?: "primary" | "ghost" | "quiet"; disabled?: boolean;
  size?: "md" | "sm"; className?: string; title?: string; type?: "button" | "submit";
};
export function Btn({ children, onClick, variant = "ghost", disabled, size = "md", className = "", title }: BtnProps) {
  const v =
    variant === "primary" ? "bg-gold text-obsidian hover:bg-gold-pale"
    : variant === "ghost" ? "border border-gold/40 text-ivory hover:border-gold hover:bg-gold/10"
    : "text-mute hover:text-ivory";
  return (
    <button
      type="button" onClick={onClick} disabled={disabled} title={title}
      className={`inline-flex items-center justify-center gap-2 rounded-[6px] font-mono text-[11px] uppercase tracking-label transition-colors duration-300 disabled:cursor-not-allowed disabled:opacity-40 ${size === "md" ? "h-11 px-5" : "h-9 px-4"} ${v} ${className}`}
    >
      {children}
    </button>
  );
}

export function Disclosure({ summary, children, defaultOpen = false, className = "" }: { summary: ReactNode; children: ReactNode; defaultOpen?: boolean; className?: string }) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className={className}>
      <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} className="flex w-full items-center justify-between gap-3 text-left">
        <span className="min-w-0 flex-1">{summary}</span>
        <motion.svg aria-hidden width="14" height="14" viewBox="0 0 14 14" fill="none" animate={{ rotate: open ? 180 : 0 }} transition={{ duration: 0.3, ease }} className="shrink-0 text-gold">
          <path d="M2 4.5 7 9.5 12 4.5" stroke="currentColor" strokeWidth="1.3" />
        </motion.svg>
      </button>
      <AnimatePresence initial={false}>
        {open && (
          <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: "auto", opacity: 1 }} exit={{ height: 0, opacity: 0 }} transition={{ duration: 0.35, ease }} className="overflow-hidden">
            <div className="pt-4">{children}</div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

export function Meter({ value, max = 100, color = "#C9A96E", height = 6 }: { value: number; max?: number; color?: string; height?: number }) {
  return (
    <div className="w-full overflow-hidden rounded-full bg-line/70" style={{ height }} role="presentation">
      <motion.div className="h-full rounded-full" style={{ background: color }} initial={{ width: 0 }} animate={{ width: `${Math.min(100, (value / max) * 100)}%` }} transition={{ duration: 0.9, ease }} />
    </div>
  );
}

export function Legend() {
  return (
    <ul className="flex flex-wrap gap-x-4 gap-y-1.5 text-[12px] text-mute" aria-label="Node state legend">
      {(Object.keys(STATE_META) as HealthState[]).map((s) => (
        <li key={s} className="flex items-center gap-1.5" title={STATE_META[s].hint}>
          <span className="h-2 w-2 rounded-full" style={{ background: STATE_META[s].color }} />
          {STATE_META[s].label}
        </li>
      ))}
    </ul>
  );
}

export function EmptyNote({ children }: { children: ReactNode }) {
  return <p className="rounded-md border border-dashed border-line p-5 text-center text-[13px] text-mute">{children}</p>;
}
