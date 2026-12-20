import { motion } from "framer-motion";
import { ease } from "../../lib/motion";
import type { InfrastructureGraph, Recommendation, SimulationResult, Weakness } from "../types";
import { IMPACT_META, money, pct, signed, WEAKNESS_TYPE_LABEL } from "../utils/format";
import { nameOf } from "../utils/graph";
import { Disclosure, Meter, SeverityBadge, StateBadge, Tag } from "./ui";

export function ServiceChips({ graph, ids }: { graph: InfrastructureGraph; ids: string[] }) {
  if (!ids.length) return <span className="text-[12px] text-mute">None</span>;
  return <div className="flex flex-wrap gap-1.5">{ids.map((id) => <Tag key={id}>{nameOf(graph, id)}</Tag>)}</div>;
}

export function WeaknessCard({ w, graph, onInspect }: { w: Weakness; graph: InfrastructureGraph; onInspect?: () => void }) {
  return (
    <motion.article layout initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.4, ease }} className="panel p-5">
      <Disclosure
        summary={
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <SeverityBadge severity={w.severity} />
              <Tag>{WEAKNESS_TYPE_LABEL[w.type] ?? w.type}</Tag>
            </div>
            <h3 className="mt-2.5 text-[17px] font-medium text-ivory">{w.componentName}<span className="text-mute"> — {w.title}</span></h3>
            <p className="mt-1.5 text-[13.5px] leading-relaxed text-mute">{w.explanation}</p>
          </div>
        }
      >
        <div className="grid gap-5 md:grid-cols-2">
          <div>
            <p className="text-[12px] font-medium text-gold">Affected services</p>
            <div className="mt-2"><ServiceChips graph={graph} ids={w.affectedServiceIds} /></div>
            <p className="mt-4 text-[12px] font-medium text-gold">Evidence from the simulation</p>
            <ul className="mt-2 list-disc space-y-1 pl-4 text-[13px] text-ivory/85">{w.evidence.map((e, i) => <li key={i}>{e}</li>)}</ul>
          </div>
          <div>
            <p className="text-[12px] font-medium text-gold">Recommended preventive action</p>
            <p className="mt-2 text-[13.5px] leading-relaxed text-ivory/90">{w.recommendedAction}</p>
            {onInspect && <button type="button" onClick={onInspect} className="mt-4 font-mono text-[11px] uppercase tracking-label text-gold hover:text-gold-pale">Inspect component on the twin</button>}
          </div>
        </div>
      </Disclosure>
    </motion.article>
  );
}

export function ImpactStrip({ r }: { r: SimulationResult }) {
  const sev = IMPACT_META[r.severity];
  const items: [string, number, string][] = [
    ["Failed", r.counts.failed, "#E16D69"], ["Degraded", r.counts.degraded, "#D98A4E"], ["At risk", r.counts.atRisk, "#E5AE55"], ["Isolated", r.counts.isolated, "#7F8894"],
  ];
  return (
    <div className="rounded-md border border-line bg-deep/70 p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <span className="rounded-[4px] border px-2.5 py-1 text-[12px] font-medium" style={{ borderColor: `${sev.color}77`, color: sev.color, background: `${sev.color}12` }}>{sev.label} impact</span>
        <span className="text-[12px] text-mute">Simulated revenue at risk <span className="text-ivory">{pct(r.impact.revenueAtRiskPct)}</span></span>
      </div>
      <div className="mt-4 grid grid-cols-4 gap-3">
        {items.map(([l, n, c]) => (
          <div key={l}><p className="font-display text-[30px] leading-none" style={{ color: n ? c : "#4A5058" }}>{n}</p><p className="mt-1 text-[11.5px] text-mute">{l}</p></div>
        ))}
      </div>
      <dl className="mt-4 grid grid-cols-3 gap-3 border-t border-line pt-3 text-[12px]">
        <div><dt className="text-mute">Loss per minute</dt><dd className="mt-0.5 text-[15px] text-ivory">{money(r.impact.lossPerMinute, r.impact.currency)}</dd></div>
        <div><dt className="text-mute">Assumed duration</dt><dd className="mt-0.5 text-[15px] text-ivory">{r.impact.durationMinutes} min</dd></div>
        <div><dt className="text-mute">Estimated loss</dt><dd className="mt-0.5 text-[15px] text-gold-pale">{money(r.impact.estimatedLoss, r.impact.currency)}</dd></div>
      </dl>
    </div>
  );
}

export function JourneyBars({ r }: { r: SimulationResult }) {
  return (
    <ul className="space-y-3">
      {r.impact.journeys.map((j) => (
        <li key={j.journeyId}>
          <div className="mb-1 flex justify-between text-[12.5px]"><span className="text-ivory/90">{j.label}</span><span className="text-mute">{pct(j.capacity)} throughput retained</span></div>
          <Meter value={j.capacity * 100} color={j.capacity > 0.9 ? "#42B883" : j.capacity > 0.4 ? "#D98A4E" : "#E16D69"} />
        </li>
      ))}
    </ul>
  );
}

export function PathList({ r, graph }: { r: SimulationResult; graph: InfrastructureGraph }) {
  if (!r.paths.length) return <p className="text-[13px] text-mute">No failure propagated beyond the injected component.</p>;
  const sim = new Map(r.nodes.map((n) => [n.nodeId, n]));
  return (
    <ul className="space-y-2.5">
      {r.paths.map((p, i) => (
        <li key={p.id} className="rounded-md border border-line bg-deep/60 p-3.5">
          <Disclosure
            defaultOpen={i === 0}
            summary={
              <div className="flex flex-wrap items-center gap-2">
                <StateBadge state={p.terminalState} />
                {p.customerFacing && <Tag color="#C9A96E">customer-facing</Tag>}
                <span className="text-[13px] text-ivory">{p.label}</span>
              </div>
            }
          >
            <ol className="relative ml-2 space-y-3 border-l border-line pl-5">
              {p.nodeIds.map((id, k) => {
                const s = sim.get(id)!;
                return (
                  <li key={id} className="relative">
                    <span className="absolute -left-[25px] top-1.5 h-2 w-2 rounded-full bg-gold" />
                    <div className="flex flex-wrap items-center gap-2 text-[13px] text-ivory">{nameOf(graph, id)}<StateBadge state={s.state} /><span className="text-[11px] text-mute">{k === 0 ? "origin" : `hop ${k}`}</span></div>
                    {s.reason && <p className="mt-1 text-[12.5px] leading-relaxed text-mute">{s.reason}</p>}
                  </li>
                );
              })}
            </ol>
          </Disclosure>
        </li>
      ))}
    </ul>
  );
}

export function RecommendationCard({ rec, graph, onTest, testLabel = "Test in What-If simulator" }: {
  rec: Recommendation; graph: InfrastructureGraph; onTest?: () => void; testLabel?: string;
}) {
  const levelColor = (l: string) => (l === "low" ? "#42B883" : l === "medium" ? "#E5AE55" : "#E16D69");
  return (
    <motion.article initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.45, ease, delay: Math.min(rec.rank, 8) * 0.04 }} className="panel p-5 md:p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2"><Tag color="#C9A96E">{rec.priority}</Tag><span className="text-[12px] text-mute">Rank {rec.rank}</span></div>
          <h3 className="mt-2 font-display text-[24px] font-semibold text-ivory">{rec.title}</h3>
        </div>
        <div className="text-right">
          <p className="font-display text-[30px] leading-none text-gold-pale">{signed(rec.scoreDelta)}</p>
          <p className="mt-1 text-[11.5px] text-mute">projected score {rec.scoreBefore} → {rec.scoreAfter}</p>
        </div>
      </div>
      <div className="mt-4 grid gap-4 md:grid-cols-2">
        <div><p className="text-[12px] font-medium text-gold">Identified problem</p><p className="mt-1 text-[13.5px] leading-relaxed text-ivory/90">{rec.problem}</p></div>
        <div><p className="text-[12px] font-medium text-gold">Proposed improvement</p><p className="mt-1 text-[13.5px] leading-relaxed text-ivory/90">{rec.proposal}</p></div>
      </div>
      <p className="mt-4 rounded-md border border-line bg-deep/60 p-3 text-[13px] leading-relaxed text-ivory/85"><span className="text-gold">Expected benefit (projected). </span>{rec.expectedBenefit}</p>
      <dl className="mt-4 grid grid-cols-2 gap-3 text-[12.5px] md:grid-cols-4">
        {([["Implementation complexity", rec.complexity], ["Operational risk", rec.operationalRisk], ["Reversibility", rec.reversibility], ["Indicative effort", rec.effort]] as const).map(([k, v]) => (
          <div key={k}><dt className="text-mute">{k}</dt><dd className="mt-0.5 capitalize" style={{ color: k === "Indicative effort" ? "#F4F1EA" : k === "Reversibility" ? levelColor(v === "easy" ? "low" : v === "moderate" ? "medium" : "high") : levelColor(v) }}>{v}</dd></div>
        ))}
      </dl>
      <Disclosure className="mt-4 border-t border-line pt-3" summary={<span className="text-[12.5px] text-mute">Affected services and scenario effects</span>}>
        <p className="text-[12px] font-medium text-gold">Affected services</p>
        <div className="mt-2"><ServiceChips graph={graph} ids={rec.affectedServiceIds} /></div>
        <p className="mt-4 text-[12px] font-medium text-gold">Simulated loss by scenario</p>
        <ul className="mt-2 space-y-1.5 text-[12.5px]">
          {rec.scenarioEffects.filter((e) => e.lossBefore !== e.lossAfter).map((e) => (
            <li key={e.scenarioId} className="flex justify-between gap-3 text-ivory/85"><span>{e.scenarioId.replace(/-/g, " ")}</span><span className="text-mute">{money(e.lossBefore)} → <span className="text-success">{money(e.lossAfter)}</span></span></li>
          ))}
          {rec.scenarioEffects.every((e) => e.lossBefore === e.lossAfter) && <li className="text-mute">No change in the eight tested scenarios.</li>}
        </ul>
      </Disclosure>
      {onTest && <button type="button" onClick={onTest} className="mt-4 font-mono text-[11px] uppercase tracking-label text-gold hover:text-gold-pale">{testLabel}</button>}
    </motion.article>
  );
}

export function WaveTimeline({ r, graph, upTo = null }: { r: SimulationResult; graph: InfrastructureGraph; upTo?: number | null }) {
  const sim = new Map(r.nodes.map((n) => [n.nodeId, n]));
  const waves = r.waves.filter((w) => upTo === null || w.hop <= upTo);
  if (!waves.length) return <p className="text-[13px] text-mute">Nothing has failed yet.</p>;
  return (
    <ol className="space-y-3">
      {waves.map((w) => (
        <motion.li key={w.hop} initial={{ opacity: 0, x: -8 }} animate={{ opacity: 1, x: 0 }} transition={{ duration: 0.4, ease }} className="flex gap-4">
          <span className="w-16 shrink-0 pt-1 text-[12px] text-mute">{w.hop === 0 ? "Injected" : `Hop ${w.hop}`}</span>
          <div className="flex flex-wrap gap-2">
            {w.nodeIds.map((id) => (
              <span key={id} className="inline-flex items-center gap-2 rounded-md border border-line bg-deep/70 px-2.5 py-1 text-[12.5px] text-ivory">
                {nameOf(graph, id)}<StateBadge state={sim.get(id)!.state} />
              </span>
            ))}
          </div>
        </motion.li>
      ))}
    </ol>
  );
}
