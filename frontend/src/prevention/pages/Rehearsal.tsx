import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import { GoldParticles } from "../../components/GoldParticles";
import { ease } from "../../lib/motion";
import { InfraGraph } from "../components/InfraGraph";
import { ImpactStrip, JourneyBars, PathList, WaveTimeline } from "../components/domain";
import { Btn, Legend, PageHeader, Panel, SeverityBadge, SimulatedTag, StateBadge, Tag } from "../components/ui";
import { usePrevention } from "../hooks/PreventionContext";
import { runRehearsal, type RehearsalTrace } from "../services/rehearsal";
import { IMPACT_META, money, pct, signed } from "../utils/format";
import { changedNodeIds, describeChanges, maxHop, nameOf, revealedEdges, revealedStates } from "../utils/graph";
import { downloadText } from "../utils/download";
import { reportToHtml } from "../utils/reportExport";
import { BASE } from "./PreventionRoutes";

const STEPS = [
  "Load the infrastructure graph", "Select a failure scenario", "Inject the simulated failure", "Calculate dependency propagation",
  "Identify affected services", "Calculate business impact", "Identify infrastructure weaknesses", "Generate preventive recommendations",
  "Apply an improvement to a separate copy", "Rerun the same scenario", "Compare original and improved", "Generate the resilience report",
];
const LAST = STEPS.length - 1;
const WAVE_MS = 850;

export function Rehearsal() {
  const { api, scan, baseline, setReport } = usePrevention();
  const reduce = useReducedMotion();
  const go = useNavigate();
  const [scenarioId, setScenarioId] = useState("auto");
  const [improvementId, setImprovementId] = useState("auto");
  const [trace, setTrace] = useState<RehearsalTrace | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [step, setStep] = useState(-1);
  const [tick, setTick] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState<1 | 2>(1);

  const maxB = trace ? maxHop(trace.before) : 0;
  const maxA = trace ? maxHop(trace.after) : 0;
  const goTo = (i: number) => { setTick(0); setStep(Math.max(0, Math.min(LAST, i))); };

  const start = async () => {
    setBusy(true); setErr(null);
    try {
      const t = await runRehearsal(api, scan, baseline, { scenarioId, improvementId });
      setReport(t.report);
      setTrace(t); setTick(0); setStep(0); setPlaying(true);
    } catch (e) { setErr(e instanceof Error ? e.message : "Rehearsal failed."); }
    finally { setBusy(false); }
  };
  const newRun = () => { setTrace(null); setStep(-1); setPlaying(false); setTick(0); };

  // Advance through the precomputed trace.
  useEffect(() => {
    if (!playing || !trace || step < 0) return;
    if (step >= LAST) { setPlaying(false); return; }
    const base = step === 3 ? (maxB + 1) * WAVE_MS + 900 : step === 9 ? (maxA + 1) * WAVE_MS + 900 : 2800;
    const t = window.setTimeout(() => goTo(step + 1), (reduce ? Math.min(base, 1800) : base) / speed);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing, step, speed, trace]);
  useEffect(() => {
    if (!playing || reduce || (step !== 3 && step !== 9)) return;
    const t = window.setInterval(() => setTick((k) => k + 1), WAVE_MS / speed);
    return () => window.clearInterval(t);
  }, [playing, step, speed, reduce]);

  const revealB = !trace ? null : step < 2 ? -1 : step === 2 ? 0 : step === 3 && !reduce ? Math.min(tick, maxB) : null;
  const revealA = !trace ? null : step === 8 ? -1 : step === 9 && !reduce ? Math.min(tick, maxA) : null;
  const showAfter = trace && step >= 8;
  const changed = useMemo(() => (trace ? changedNodeIds(trace.graph, trace.improvedGraph) : new Set<string>()), [trace]);

  if (!trace) {
    return (
      <>
        <PageHeader title="Disaster rehearsal" lead="One run, twelve steps: inject a failure, watch it spread, find the weakness behind it, apply a fix to a separate copy, rerun the same failure and compare. Every step below is computed, not scripted."
          right={<SimulatedTag />} />
        <section className="panel relative overflow-hidden p-6 md:p-9" style={{ background: "linear-gradient(135deg, rgba(201,169,110,0.08), rgba(18,21,25,0.9) 50%)" }}>
          <GoldParticles count={22} speed={0.5} className="pointer-events-none absolute inset-0 h-full w-full opacity-50" />
          <div className="relative grid gap-8 lg:grid-cols-[1fr_1fr]">
            <div className="space-y-5">
              <label className="block text-[13px] text-mute">Failure scenario
                <select value={scenarioId} onChange={(e) => setScenarioId(e.target.value)} className="mt-1.5 h-11 w-full rounded-[6px] border border-line bg-charcoal px-3 text-[14px] text-ivory focus:border-gold">
                  <option value="auto">Auto-select the costliest scenario</option>
                  {scan.scenarios.map((s) => <option key={s.id} value={s.id}>{s.title}</option>)}
                </select>
              </label>
              <label className="block text-[13px] text-mute">Preventive improvement to apply
                <select value={improvementId} onChange={(e) => setImprovementId(e.target.value)} className="mt-1.5 h-11 w-full rounded-[6px] border border-line bg-charcoal px-3 text-[14px] text-ivory focus:border-gold">
                  <option value="auto">Auto-select the best fix for that scenario</option>
                  {scan.improvements.map((i) => <option key={i.id} value={i.id}>{i.title}</option>)}
                </select>
              </label>
              <Btn variant="primary" onClick={start} disabled={busy} className="w-full sm:w-auto">{busy ? "Computing…" : "Run disaster rehearsal"}</Btn>
              {err && <p className="text-[13px] text-critical" role="alert">{err}</p>}
            </div>
            <ol className="space-y-1.5 text-[13.5px] text-ivory/85">
              {STEPS.map((s, i) => <li key={s} className="flex gap-3"><span className="w-6 shrink-0 text-right font-mono text-[12px] text-gold">{i + 1}</span>{s}</li>)}
            </ol>
          </div>
        </section>
        <p className="mt-5 text-[12px] leading-relaxed text-mute">Auto-selection is deterministic: the scenario with the highest simulated loss, and the improvement that cuts that loss most. The same inputs always give the same rehearsal.</p>
      </>
    );
  }

  const t = trace;
  return (
    <>
      <PageHeader title="Disaster rehearsal" lead={`${t.scenario.title}: ${t.improvement.title}.`}
        right={<><SimulatedTag /><Btn variant="quiet" size="sm" onClick={newRun}>New rehearsal</Btn></>} />

      <div className="mb-5 flex flex-wrap items-center gap-2 rounded-lg border border-line bg-charcoal/70 p-3" role="group" aria-label="Playback">
        <Btn size="sm" variant="primary" onClick={() => { if (step >= LAST) { goTo(0); setPlaying(true); } else setPlaying((p) => !p); }}>{playing ? "Pause" : step >= LAST ? "Replay" : "Play"}</Btn>
        <Btn size="sm" onClick={() => { setPlaying(false); goTo(step - 1); }} disabled={step <= 0}>Previous</Btn>
        <Btn size="sm" onClick={() => { setPlaying(false); goTo(step + 1); }} disabled={step >= LAST}>Next</Btn>
        <Btn size="sm" variant="quiet" onClick={() => { setPlaying(false); goTo(LAST); }} disabled={step >= LAST}>Skip to end</Btn>
        <Btn size="sm" variant="quiet" onClick={() => setSpeed((s) => (s === 1 ? 2 : 1))}>Speed {speed}×</Btn>
        <span className="ml-auto text-[12px] text-mute">Step {step + 1} of {STEPS.length}</span>
      </div>

      <div className="grid gap-6 lg:grid-cols-[300px_1fr]">
        <ol className="space-y-1 lg:sticky lg:top-16 lg:self-start" aria-label="Rehearsal steps">
          {STEPS.map((s, i) => {
            const state = i < step ? "done" : i === step ? "active" : "todo";
            return (
              <li key={s}>
                <button type="button" onClick={() => { setPlaying(false); goTo(i); }} aria-current={state === "active" ? "step" : undefined}
                  className={`flex w-full items-center gap-3 rounded-md border px-3 py-2 text-left text-[13px] transition-colors ${state === "active" ? "border-gold bg-gold/10 text-gold-pale" : state === "done" ? "border-transparent text-ivory/80 hover:bg-elevated" : "border-transparent text-mute hover:bg-elevated"}`}>
                  <span className={`grid h-6 w-6 shrink-0 place-items-center rounded-full border font-mono text-[11px] ${state === "done" ? "border-gold bg-gold text-obsidian" : state === "active" ? "border-gold text-gold" : "border-line"}`}>{state === "done" ? "✓" : i + 1}</span>
                  {s}
                </button>
              </li>
            );
          })}
        </ol>

        <div className="min-w-0 space-y-6">
          <div className={`grid gap-4 ${showAfter ? "xl:grid-cols-2" : ""}`}>
            <InfraGraph graph={t.graph} states={revealedStates(t.before, revealB)} highlightEdgeIds={revealedEdges(t.before, revealB)} height={showAfter ? 380 : 440}
              title={showAfter ? "Current infrastructure" : "Current infrastructure"} caption={step < 2 ? "Loaded, all components operational" : t.before.scenarioTitle} />
            {showAfter && (
              <InfraGraph graph={t.improvedGraph} states={revealedStates(t.after, revealA)} highlightEdgeIds={revealedEdges(t.after, revealA)} changedNodeIds={changed} height={380}
                title="Improved copy" caption={step < 9 ? "Improvement applied, not yet tested" : t.improvement.title} />
            )}
          </div>
          <Legend />

          <AnimatePresence mode="wait">
            <motion.div key={step} initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} transition={{ duration: 0.35, ease }}>
              <Panel tone="gold" title={`${step + 1}. ${STEPS[step]}`}>
                <StepDetail i={step} t={t} reveal={revealB} revealAfter={revealA} onReport={() => go(`${BASE}/report`)} />
              </Panel>
            </motion.div>
          </AnimatePresence>
          <p className="text-[11.5px] leading-relaxed text-mute">Trace computed in {t.computeMs.toFixed(0)} ms through the {api.label} provider. The replay only paces results that were already calculated, so every number on screen is real model output.</p>
        </div>
      </div>
    </>
  );
}

const Row = ({ k, v }: { k: string; v: ReactNode }) => <div className="flex justify-between gap-4 border-b border-line/60 py-2 text-[13px] last:border-0"><dt className="text-mute">{k}</dt><dd className="text-right text-ivory">{v}</dd></div>;

function StepDetail({ i, t, reveal, onReport }: { i: number; t: RehearsalTrace; reveal: number | null; revealAfter: number | null; onReport: () => void }) {
  const g = t.graph;
  const b = t.before, a = t.after;
  const intact = t.fingerprintBefore === t.fingerprintAfter;
  switch (i) {
    case 0:
      return (<>
        <dl><Row k="Components" v={g.nodes.length} /><Row k="Dependencies" v={g.edges.length} /><Row k="Revenue-bearing journeys" v={g.journeys.map((j) => `${j.label} (${money(j.revenuePerMinute)}/min)`).join("; ")} /><Row k="Graph fingerprint" v={<span className="font-mono text-gold-pale">{t.fingerprintBefore.slice(0, 14)}</span>} /></dl>
        <p className="mt-3 text-[12.5px] text-mute">{g.name}. Synthetic fixture, read-only for this run.</p>
      </>);
    case 1:
      return (<>
        <p className="text-[14px] leading-relaxed text-ivory/90">{t.scenario.description}</p>
        <p className="mt-2 text-[12.5px] text-gold-pale">{t.scenarioReason}</p>
        <ul className="mt-3 list-disc space-y-1 pl-4 text-[13px] text-ivory/80">{t.scenario.initialConditions.map((c) => <li key={c}>{c}</li>)}</ul>
      </>);
    case 2:
      return (<>
        <p className="text-[13.5px] text-mute">Applied to a copy of the graph. Origin of impact:</p>
        <ul className="mt-3 space-y-2">{b.nodes.filter((n) => n.origin === "injected").map((n) => <li key={n.nodeId} className="flex flex-wrap items-center gap-2 text-[13.5px] text-ivory">{nameOf(g, n.nodeId)}<StateBadge state={n.state} /><span className="text-[12.5px] text-mute">{n.reason}</span></li>)}</ul>
        {b.nodes.every((n) => n.origin !== "injected") && <p className="text-[13px] text-mute">Redundancy absorbed the injected fault completely.</p>}
      </>);
    case 3:
      return (<><p className="mb-3 text-[13px] text-mute">Failures travel from a dependency to its callers, one hop at a time.</p><WaveTimeline r={b} graph={g} upTo={reveal} /></>);
    case 4:
      return (<><p className="mb-3 text-[13.5px] text-ivory/90">{b.counts.failed} failed · {b.counts.degraded} degraded · {b.counts.atRisk} at risk · {b.counts.isolated} isolated.</p><PathList r={b} graph={g} /></>);
    case 5:
      return (<div className="grid gap-5 md:grid-cols-2"><ImpactStrip r={b} /><JourneyBars r={b} /></div>);
    case 6:
      return t.relevantWeaknesses.length ? (
        <ul className="divide-y divide-line/70">{t.relevantWeaknesses.slice(0, 6).map((w) => <li key={w.id} className="flex items-start justify-between gap-3 py-2.5"><div><p className="text-[13.5px] text-ivory">{w.componentName}</p><p className="text-[12.5px] text-mute">{w.title}</p></div><SeverityBadge severity={w.severity} /></li>)}</ul>
      ) : <p className="text-[13px] text-mute">No detected weakness is implicated in this failure.</p>;
    case 7:
      return (<>
        <ul className="space-y-2.5">{t.recommendations.map((r) => {
          const e = r.scenarioEffects.find((x) => x.scenarioId === t.scenario.id);
          const sel = r.improvementId === t.improvement.id;
          return <li key={r.id} className={`rounded-md border p-3 ${sel ? "border-gold bg-gold/8" : "border-line"}`}><div className="flex justify-between gap-3"><span className="text-[13.5px] text-ivory">{r.title}</span><span className="text-gold-pale">{signed(r.scoreDelta)} pts</span></div><p className="mt-1 text-[12px] text-mute">Complexity {r.complexity} · risk {r.operationalRisk} · reversibility {r.reversibility}{e ? ` · this scenario: ${money(e.lossBefore)} → ${money(e.lossAfter)}` : ""}</p></li>;
        })}</ul>
        <p className="mt-3 text-[12.5px] text-gold-pale">Applying: {t.improvement.title}. {t.improvementReason}</p>
      </>);
    case 8: {
      const ch = describeChanges(t.graph, t.improvedGraph);
      return (<>
        <p className="text-[13.5px] text-ivory/90">{t.improvement.summary}</p>
        <ul className="mt-3 list-disc space-y-1 pl-4 text-[13px] text-ivory/85">{ch.map((c) => <li key={c}>{c}</li>)}</ul>
        <p className={`mt-4 text-[12.5px] ${intact ? "text-success" : "text-critical"}`}>{intact ? `Original graph untouched: fingerprint ${t.fingerprintAfter.slice(0, 10)} unchanged. The change exists only on the copy.` : "Original graph changed unexpectedly."}</p>
      </>);
    }
    case 9:
      return (<>
        <p className="mb-3 text-[13.5px] text-ivory/90">{a.summary}</p>
        {a.mitigations.length > 0 ? <><p className="text-[12px] font-medium text-gold">Protections that engaged</p><ul className="mt-1.5 list-disc space-y-1 pl-4 text-[13px] text-ivory/85">{a.mitigations.map((m) => <li key={m}>{m}</li>)}</ul></> : <p className="text-[13px] text-mute">No protection changed the outcome of this scenario.</p>}
      </>);
    case 10: {
      const c = t.comparison;
      const rows: [string, string, string][] = [
        ["Failed", String(b.counts.failed), String(a.counts.failed)], ["Degraded", String(b.counts.degraded), String(a.counts.degraded)],
        ["Isolated", String(b.counts.isolated), String(a.counts.isolated)], ["Revenue at risk", pct(b.impact.revenueAtRiskPct), pct(a.impact.revenueAtRiskPct)],
        ["Assumed duration", `${b.impact.durationMinutes} min`, `${a.impact.durationMinutes} min`], ["Estimated loss", money(b.impact.estimatedLoss), money(a.impact.estimatedLoss)],
        ["Severity", IMPACT_META[b.severity].label, IMPACT_META[a.severity].label],
        ["Resilience score (whole platform)", String(c.before.score.overall), String(c.after.score.overall)],
        ["Single points of failure remaining", String(c.before.remainingSpofs.length), String(c.after.remainingSpofs.length)],
      ];
      return (<>
        <table className="w-full text-[13px]"><thead><tr className="text-left text-[12px] text-mute"><th className="py-1.5 font-normal" /><th className="font-normal">Original</th><th className="font-normal text-gold">Improved copy</th></tr></thead>
          <tbody>{rows.map(([k, x, y]) => <tr key={k} className="border-t border-line/60"><td className="py-2 text-mute">{k}</td><td className="text-ivory">{x}</td><td className={x === y ? "text-ivory" : "text-success"}>{y}</td></tr>)}</tbody></table>
        <p className="mt-3 text-[12px] text-mute">{c.notice}</p>
      </>);
    }
    default: {
      const r = t.report;
      return (<>
        <p className="font-mono text-[11px] uppercase tracking-label text-gold">Simulated infrastructure resilience assessment</p>
        <p className="mt-2 font-display text-[28px] text-ivory">{r.id}</p>
        <dl className="mt-3"><Row k="Resilience score" v={`${r.score.overall} (${r.score.rating})`} /><Row k="Scenarios tested" v={r.scenarios.length} /><Row k="Weaknesses / single points of failure" v={`${r.weaknesses.length} / ${r.singlePointsOfFailure.length}`} /><Row k="Recommendations" v={r.recommendations.length} /><Row k="Projected score with this fix" v={`${r.comparison?.before.score.overall} → ${r.comparison?.after.score.overall}`} /></dl>
        <div className="mt-5 flex flex-wrap gap-3"><Btn variant="primary" onClick={onReport}>Open full report</Btn><Btn onClick={() => downloadText(`${r.id}.html`, reportToHtml(r), "text/html")}>Download HTML</Btn></div>
        <div className="mt-3 flex flex-wrap gap-1.5"><Tag>Simulated</Tag><Tag>Deterministic</Tag><Tag>Original graph unchanged</Tag></div>
      </>);
    }
  }
}
