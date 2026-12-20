import { motion, useReducedMotion } from "framer-motion";
import { GoldLine } from "../components/GoldLine";
import { SplitReveal } from "../components/SplitReveal";
import { ease } from "../lib/motion";

const PILLARS = [
  {
    title: "Human approval",
    body: "Every recovery waits for an engineer to approve or reject it. Autonomy proposes. People decide.",
    icon: (
      <path d="M12 3a4 4 0 1 1 0 8 4 4 0 0 1 0-8Zm-7 18c0-4 3-7 7-7s7 3 7 7" />
    ),
  },
  {
    title: "Safety gates",
    body: "Five mandatory checks run before any action. If one fails, execution is blocked and the reason is logged.",
    icon: <path d="M12 3 4 6v6c0 5 3.5 8 8 9 4.5-1 8-4 8-9V6l-8-3Zm-3.5 9 2.5 2.5L16 9.5" />,
  },
  {
    title: "Rollback",
    body: "Each action ships with its rollback plan. Irreversible fixes are blocked at the gate.",
    icon: <path d="M4 12a8 8 0 1 0 3-6.2M4 4v4.5h4.5" />,
  },
  {
    title: "Audit trail",
    body: "Evidence, decisions, approvals and outcomes are recorded and fed back into incident memory.",
    icon: <path d="M6 3h9l4 4v14H6V3Zm8 0v5h5M9 13h7M9 17h7" />,
  },
];

const LOG = [
  ["14:02:11", "SENTINEL", "Incident signal raised · INC-A", "text-mute"],
  ["14:02:49", "CONFIDENCE", "H1 scored 0.45 · MEDIUM · proceed", "text-mute"],
  ["14:03:20", "SIMULATION", "Strategy C leaves 0 services hit", "text-mute"],
  ["14:03:41", "SAFETY GATE", "A blocked: irreversible", "text-critical"],
  ["14:03:41", "SAFETY GATE", "B blocked: no rollback", "text-critical"],
  ["14:03:42", "SAFETY GATE", "C released, awaiting approval", "text-warning"],
  ["14:04:05", "ENGINEER", "C approved · rollback plan attached", "text-success"],
] as const;

export function Safety() {
  const reduce = useReducedMotion();
  return (
    <section id="safety" className="relative border-t border-line/60 bg-deep py-28 md:py-40">
      <div className="container-x">
        <p className="eyebrow mb-5">04 · Safety</p>
        <SplitReveal
          text={"Autonomy without\nlosing control."}
          lineClassName={["", "gold-text"]}
          className="display text-[clamp(34px,5vw,76px)] text-ivory"
        />

        <div className="mt-16 grid gap-12 lg:grid-cols-[1.05fr_1fr] lg:gap-16">
          <div className="grid gap-px overflow-hidden rounded-lg border border-line bg-line sm:grid-cols-2">
            {PILLARS.map((p, i) => (
              <motion.div
                key={p.title}
                className="bg-charcoal p-7 md:p-8"
                initial={reduce ? false : { opacity: 0, y: 24 }}
                whileInView={{ opacity: 1, y: 0 }}
                viewport={{ once: true, margin: "0px 0px -8% 0px" }}
                transition={{ duration: 0.85, ease, delay: i * 0.1 }}
              >
                <svg
                  width="30"
                  height="30"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="#C9A96E"
                  strokeWidth="1.2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  {p.icon}
                </svg>
                <h3 className="mt-6 font-display text-[26px] font-semibold uppercase tracking-[0.03em] text-ivory">
                  {p.title}
                </h3>
                <p className="mt-3 text-[15px] leading-relaxed text-mute">{p.body}</p>
              </motion.div>
            ))}
          </div>

          <motion.div
            className="panel flex flex-col overflow-hidden"
            initial={reduce ? false : { opacity: 0, y: 30 }}
            whileInView={{ opacity: 1, y: 0 }}
            viewport={{ once: true, margin: "0px 0px -8% 0px" }}
            transition={{ duration: 1, ease }}
          >
            <div className="flex items-center justify-between border-b border-line px-6 py-4">
              <span className="font-mono text-[10px] uppercase tracking-label text-gold">Audit trail</span>
              <span className="font-mono text-[10px] uppercase tracking-label text-mute">Illustrative</span>
            </div>
            <ul className="flex-1 divide-y divide-line/60 font-mono text-[11.5px]">
              {LOG.map(([time, who, msg, tone], i) => (
                <motion.li
                  key={i}
                  className="grid grid-cols-[62px_92px_1fr] gap-3 px-6 py-3.5 sm:grid-cols-[70px_104px_1fr]"
                  initial={reduce ? false : { opacity: 0, x: -10 }}
                  whileInView={{ opacity: 1, x: 0 }}
                  viewport={{ once: true }}
                  transition={{ duration: 0.6, ease, delay: 0.25 + i * 0.12 }}
                >
                  <span className="text-mute">{time}</span>
                  <span className="text-gold-muted">{who}</span>
                  <span className={tone}>{msg}</span>
                </motion.li>
              ))}
            </ul>
            <div className="px-6 pb-6 pt-2">
              <GoldLine />
              <p className="mt-4 text-[14px] leading-relaxed text-mute">
                When the evidence is too thin to trust, OpsPilot AI abstains and escalates to an engineer
                instead of guessing.
              </p>
            </div>
          </motion.div>
        </div>
      </div>
    </section>
  );
}
