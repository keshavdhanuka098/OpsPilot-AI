import { motion } from "framer-motion";
import { useNavigate } from "react-router-dom";
import { ease } from "../../lib/motion";
import { Btn, Disclosure, Meter, PageHeader, Panel, SimulatedTag } from "../components/ui";
import { ScoreRing } from "../components/ScoreRing";
import { usePrevention } from "../hooks/PreventionContext";
import type { ScoreCategoryId } from "../types";
import { signed } from "../utils/format";
import { BASE } from "./PreventionRoutes";

const scoreColor = (v: number) => (v >= 70 ? "#42B883" : v >= 50 ? "#C9A96E" : v >= 35 ? "#D98A4E" : "#E16D69");

export function ResilienceScorePage() {
  const { scan, scoreConfig, setWeight, setScoreParam, resetScoreConfig, rescanning } = usePrevention();
  const go = useNavigate();
  const s = scan.score;
  const cfg = s.config;
  const totalW = Object.values(cfg.weights).reduce((a, b) => a + b, 0) || 1;
  const deductions = s.categories.flatMap((c) => c.deductions.map((d) => ({ ...d, cat: c.label }))).sort((a, b) => b.points - a.points).slice(0, 7);
  const majors = scan.weaknesses.slice(0, 3);
  const customised = Object.keys(scoreConfig).length > 0;

  return (
    <>
      <PageHeader title="Infrastructure resilience score" lead="Computed by deterministic code from the graph, never by a language model. Every input is an assumption you can see, and the weights are yours to change."
        right={<SimulatedTag>Not a production measurement</SimulatedTag>} />

      <div className="grid gap-6 lg:grid-cols-[320px_1fr]">
        <Panel className="flex flex-col items-center text-center">
          <ScoreRing value={s.overall} size={248} label="out of 100" caption={s.rating} />
          <p className="mt-5 rounded-md border border-line bg-deep/70 px-3 py-2 font-mono text-[11px] leading-relaxed text-gold-pale">{s.formula}</p>
          <p className="mt-3 text-[12px] leading-relaxed text-mute">{s.notice}</p>
          {rescanning && <p className="mt-2 text-[11px] text-gold" role="status">Recalculating…</p>}
        </Panel>

        <Panel title="Scoring configuration" subtitle="Change a weight and the whole score, recommendations and projected gains are recomputed." action={<Btn size="sm" variant="quiet" onClick={resetScoreConfig} disabled={!customised}>Reset to defaults</Btn>}>
          <div className="grid gap-x-8 gap-y-4 md:grid-cols-2">
            {s.categories.map((c) => (
              <label key={c.id} className="block">
                <span className="flex justify-between text-[13px]"><span className="text-ivory">{c.label}</span><span className="text-mute">{Math.round((c.weight / totalW) * 100)}% of total</span></span>
                <input type="range" min={0} max={0.5} step={0.01} value={cfg.weights[c.id as ScoreCategoryId]} onChange={(e) => setWeight(c.id as ScoreCategoryId, Number(e.target.value))} className="mt-1.5 w-full accent-[#C9A96E]" aria-label={`${c.label} weight`} />
              </label>
            ))}
          </div>
          <div className="mt-6 grid gap-x-8 gap-y-4 border-t border-line pt-5 md:grid-cols-2">
            <label className="block">
              <span className="flex justify-between text-[13px]"><span className="text-ivory">Availability target</span><span className="text-mute">{cfg.targetNines} nines ({(100 - 10 ** (2 - cfg.targetNines)).toFixed(3)}%)</span></span>
              <input type="range" min={2.5} max={5} step={0.1} value={cfg.targetNines} onChange={(e) => setScoreParam({ targetNines: Number(e.target.value) })} className="mt-1.5 w-full accent-[#C9A96E]" aria-label="Availability target in nines" />
            </label>
            <label className="block">
              <span className="flex justify-between text-[13px]"><span className="text-ivory">Recovery time scoring 0</span><span className="text-mute">{cfg.recoveryWorstMinutes} min</span></span>
              <input type="range" min={20} max={180} step={5} value={cfg.recoveryWorstMinutes} onChange={(e) => setScoreParam({ recoveryWorstMinutes: Number(e.target.value) })} className="mt-1.5 w-full accent-[#C9A96E]" aria-label="Recovery time that scores zero" />
            </label>
          </div>
          <p className="mt-4 text-[12px] text-mute">Single-point-of-failure penalties: {Object.entries(cfg.severityPenalty).map(([k, v]) => `${k} ${v}`).join(" · ")} points each. Recovery of {cfg.recoveryBestMinutes} min scores 100.</p>
        </Panel>
      </div>

      <h2 className="mb-4 mt-10 font-display text-[26px] font-semibold text-ivory">Category scores</h2>
      <div className="grid gap-4 md:grid-cols-2">
        {s.categories.map((c, i) => (
          <motion.div key={c.id} initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.45, ease, delay: i * 0.05 }} className="panel p-5">
            <Disclosure summary={
              <div>
                <div className="flex items-baseline justify-between"><h3 className="text-[16px] font-medium text-ivory">{c.label}</h3><span className="font-display text-[28px] leading-none" style={{ color: scoreColor(c.score) }}>{c.score.toFixed(0)}</span></div>
                <div className="mt-2"><Meter value={c.score} color={scoreColor(c.score)} /></div>
                <p className="mt-2 text-[12.5px] leading-relaxed text-mute">{c.summary}</p>
              </div>
            }>
              <p className="text-[12px] font-medium text-gold">How it is calculated</p>
              <p className="mt-1 text-[13px] leading-relaxed text-ivory/85">{c.method}</p>
              <p className="mt-4 text-[12px] font-medium text-gold">Reasons for deductions</p>
              {c.deductions.length ? <ul className="mt-1.5 space-y-1.5 text-[13px] text-ivory/85">{c.deductions.map((d, k) => <li key={k} className="flex justify-between gap-3"><span>{d.reason}</span><span className="shrink-0 text-critical">−{d.points}</span></li>)}</ul> : <p className="mt-1 text-[13px] text-mute">No deductions.</p>}
              {c.opportunities.length > 0 && <><p className="mt-4 text-[12px] font-medium text-gold">Improvement opportunities</p><ul className="mt-1.5 list-disc space-y-1 pl-4 text-[13px] text-ivory/85">{c.opportunities.map((o, k) => <li key={k}>{o}</li>)}</ul></>}
            </Disclosure>
          </motion.div>
        ))}
      </div>

      <div className="mt-6 grid gap-6 lg:grid-cols-3">
        <Panel title="Largest deductions" className="lg:col-span-1">
          <ul className="space-y-3 text-[13px]">{deductions.map((d, i) => <li key={i}><div className="flex justify-between gap-3 text-ivory/90"><span>{d.reason}</span><span className="shrink-0 text-critical">−{d.points}</span></div><p className="text-[11.5px] text-mute">{d.cat}</p></li>)}</ul>
        </Panel>
        <Panel title="Major weaknesses" className="lg:col-span-1" action={<Btn size="sm" variant="quiet" onClick={() => go(`${BASE}/weaknesses`)}>View all</Btn>}>
          <ul className="space-y-3 text-[13px]">{majors.map((w) => <li key={w.id}><p className="text-ivory">{w.componentName}</p><p className="text-mute">{w.title}</p></li>)}</ul>
        </Panel>
        <Panel title="Improvement opportunities" className="lg:col-span-1" action={<Btn size="sm" variant="quiet" onClick={() => go(`${BASE}/recommendations`)}>View all</Btn>}>
          <ul className="space-y-3 text-[13px]">{scan.recommendations.slice(0, 3).map((r) => <li key={r.id} className="flex justify-between gap-3"><span className="text-ivory/90">{r.title}</span><span className="shrink-0 text-gold-pale">{signed(r.scoreDelta)}</span></li>)}</ul>
          <p className="mt-3 text-[11.5px] text-mute">Projected gains from simulation, not guarantees.</p>
        </Panel>
      </div>
    </>
  );
}
