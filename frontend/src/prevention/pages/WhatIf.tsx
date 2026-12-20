import { motion } from "framer-motion";
import { useEffect, useMemo, useState } from "react";
import { ease } from "../../lib/motion";
import { InfraGraph } from "../components/InfraGraph";
import { ScoreRing } from "../components/ScoreRing";
import { Btn, Chip, EmptyNote, Legend, Meter, PageHeader, Panel, SimulatedTag, Tag } from "../components/ui";
import { usePrevention } from "../hooks/PreventionContext";
import { useHopPlayer } from "../hooks/useHopPlayer";
import type { ImprovementComparison } from "../types";
import { money, signed } from "../utils/format";
import { changedNodeIds, maxHop, nameOf, revealedEdges, revealedStates } from "../utils/graph";

const sum = (c: ImprovementComparison, side: "before" | "after", f: (r: ImprovementComparison["scenarios"][number]["before"]) => number) => c.scenarios.reduce((s, x) => s + f(x[side]), 0);
const RISK_COLOR = { low: "#42B883", medium: "#E5AE55", high: "#E16D69" };

export function WhatIf() {
  const { scan, api, scoreConfig, whatIfSelection, setWhatIfSelection, whatIfAutoRun, consumeAutoRun } = usePrevention();
  const [result, setResult] = useState<ImprovementComparison | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [scId, setScId] = useState(scan.scenarios[0].id);
  const player = useHopPlayer();

  const compare = async (ids = whatIfSelection) => {
    if (!ids.length) return;
    setBusy(true); setErr(null);
    try { setResult(await api.simulateImprovements({ improvementIds: ids, scoreConfig })); }
    catch (e) { setErr(e instanceof Error ? e.message : "Comparison failed."); }
    finally { setBusy(false); }
  };

  useEffect(() => { if (whatIfAutoRun) { consumeAutoRun(); void compare(whatIfSelection); } /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [whatIfAutoRun]);

  const toggle = (id: string) => setWhatIfSelection(whatIfSelection.includes(id) ? whatIfSelection.filter((x) => x !== id) : [...whatIfSelection, id]);
  const reset = () => { setWhatIfSelection([]); setResult(null); setErr(null); player.showAll(); };

  const pair = result?.scenarios.find((s) => s.scenarioId === scId);
  const changed = useMemo(() => (result ? changedNodeIds(scan.graph, result.improvedGraph) : new Set<string>()), [result, scan.graph]);
  const delta = result ? result.after.score.overall - result.before.score.overall : 0;

  return (
    <>
      <PageHeader title="What-if improvement simulator" lead="Select one or more preventive changes. They are applied to a copy of the infrastructure, every scenario is rerun on both versions, and the results are compared side by side."
        right={<SimulatedTag>Projected outcome</SimulatedTag>} />
      <Panel title="Choose improvements" action={<div className="flex gap-2"><Btn variant="primary" onClick={() => compare()} disabled={!whatIfSelection.length || busy}>{busy ? "Comparing…" : "Compare results"}</Btn><Btn onClick={reset} disabled={!whatIfSelection.length && !result}>Reset</Btn></div>}>
        <div className="flex flex-wrap gap-2" role="group" aria-label="Improvements">
          {scan.improvements.map((i) => <Chip key={i.id} active={whatIfSelection.includes(i.id)} onClick={() => toggle(i.id)} title={i.summary}>{i.title}</Chip>)}
        </div>
        {whatIfSelection.length > 0 && (
          <ul className="mt-4 space-y-1 text-[13px] text-mute">
            {whatIfSelection.map((id) => { const i = scan.improvements.find((x) => x.id === id)!; return <li key={id}><span className="text-ivory">{i.title}.</span> {i.summary}</li>; })}
          </ul>
        )}
        {err && <p className="mt-3 text-[13px] text-critical" role="alert">{err}</p>}
      </Panel>

      {!result ? <div className="mt-6"><EmptyNote>Pick at least one improvement and press “Compare results”. Example: current state “database has no backup” versus proposed “introduce database failover”.</EmptyNote></div> : (
        <motion.div initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.5, ease }} className="mt-6 space-y-6">
          <p className="rounded-md border border-gold/30 bg-gold/5 px-4 py-2.5 text-[12.5px] text-gold-pale">{result.notice}</p>

          <div className="grid gap-6 md:grid-cols-2">
            <Panel title="Before" subtitle="Current infrastructure"><Column c={result} side="before" /></Panel>
            <Panel title="After" subtitle={result.improvements.map((i) => i.title).join(" + ")} tone="gold"><Column c={result} side="after" delta={delta} /></Panel>
          </div>

          <Panel title="Category movement">
            <ul className="space-y-4">
              {result.before.score.categories.map((b, i) => {
                const a = result.after.score.categories[i];
                const d = a.score - b.score;
                return (
                  <li key={b.id}>
                    <div className="mb-1 flex justify-between text-[13px]"><span className="text-ivory">{b.label}</span><span className="text-mute">{b.score.toFixed(0)} → <span className={d > 0 ? "text-success" : d < 0 ? "text-critical" : ""}>{a.score.toFixed(0)}</span> {d !== 0 && <span className="text-[11.5px]">({signed(d, 0)})</span>}</span></div>
                    <div className="relative"><Meter value={a.score} color="#C9A96E" height={7} /><div className="absolute left-0 top-0 h-[7px] rounded-full bg-ivory/30" style={{ width: `${b.score}%`, mixBlendMode: "overlay" }} /></div>
                  </li>
                );
              })}
            </ul>
          </Panel>

          <Panel title="Same failure, two infrastructures" subtitle="Replay a scenario on the current and improved copies at the same time."
            action={<div className="flex flex-wrap gap-2"><select value={scId} onChange={(e) => { setScId(e.target.value); player.showAll(); }} className="h-9 rounded-[6px] border border-line bg-charcoal px-3 text-[13px] text-ivory" aria-label="Scenario">{scan.scenarios.map((s) => <option key={s.id} value={s.id}>{s.title}</option>)}</select><Btn size="sm" variant="primary" disabled={player.running || !pair} onClick={() => pair && player.play(Math.max(maxHop(pair.before), maxHop(pair.after)))}>{player.running ? "Replaying…" : "Replay failure"}</Btn></div>}>
            <div className="mb-3"><Legend /></div>
            {pair && (
              <div className="grid gap-4 xl:grid-cols-2">
                <InfraGraph graph={scan.graph} states={revealedStates(pair.before, player.hop)} highlightEdgeIds={revealedEdges(pair.before, player.hop)} height={380} title="Current" caption={pair.before.summary} />
                <InfraGraph graph={result.improvedGraph} states={revealedStates(pair.after, player.hop)} highlightEdgeIds={revealedEdges(pair.after, player.hop)} changedNodeIds={changed} height={380} title="With improvement (copy)" caption={pair.after.summary} />
              </div>
            )}
          </Panel>

          <Panel title="Every scenario, before and after">
            <div className="overflow-x-auto">
              <table className="w-full min-w-[640px] text-left text-[13px]">
                <thead><tr className="border-b border-line text-[12px] text-mute"><th className="py-2 pr-3 font-normal">Scenario</th><th className="px-3 font-normal">Impacted</th><th className="px-3 font-normal">Estimated loss</th><th className="pl-3 font-normal">Result</th></tr></thead>
                <tbody>
                  {result.scenarios.map((s) => {
                    const ib = s.before.counts.failed + s.before.counts.degraded, ia = s.after.counts.failed + s.after.counts.degraded;
                    const better = s.after.impact.estimatedLoss < s.before.impact.estimatedLoss;
                    return <tr key={s.scenarioId} className="border-b border-line/60 text-ivory/90"><td className="py-2.5 pr-3">{s.title}</td><td className="px-3">{ib} → {ia}</td><td className="px-3">{money(s.before.impact.estimatedLoss)} → {money(s.after.impact.estimatedLoss)}</td><td className="pl-3" style={{ color: better ? "#42B883" : "#93979D" }}>{better ? "Improved" : "No change"}</td></tr>;
                  })}
                </tbody>
              </table>
            </div>
          </Panel>
          {result.after.remainingSpofs.length > 0 && (
            <Panel title="Remaining single points of failure" subtitle="Still detected after the proposed changes.">
              <div className="flex flex-wrap gap-2">{result.after.remainingSpofs.map((w) => <Tag key={w.id}>{nameOf(scan.graph, w.componentId)}: {w.title}</Tag>)}</div>
            </Panel>
          )}
          <p className="text-[12px]" style={{ color: RISK_COLOR[result.operationalRisk] }}>Operational risk of making these changes: {result.operationalRisk}. {result.improvements.length >= 4 ? "Changing many things at once raises it." : ""}</p>
        </motion.div>
      )}
    </>
  );
}

function Column({ c, side, delta }: { c: ImprovementComparison; side: "before" | "after"; delta?: number }) {
  const snap = c[side];
  const rows: [string, string][] = [
    ["Detected weaknesses", String(snap.weaknesses.length)],
    ["Remaining single points of failure", String(snap.remainingSpofs.length)],
    ["Services impacted across all scenarios", String(sum(c, side, (r) => r.counts.failed + r.counts.degraded))],
    ["Simulated loss across all scenarios", money(sum(c, side, (r) => r.impact.estimatedLoss))],
    ["Operational risk", side === "before" ? "Baseline" : `${c.operationalRisk} (of the change)`],
  ];
  return (
    <div className="flex flex-col items-center">
      <ScoreRing value={snap.score.overall} size={190} label="resilience" caption={snap.score.rating} />
      {delta !== undefined && <p className="mt-2 font-display text-[26px] text-gold-pale">{signed(delta)} points</p>}
      <dl className="mt-5 w-full">{rows.map(([k, v]) => <div key={k} className="flex justify-between gap-3 border-b border-line/60 py-2 text-[13px] last:border-0"><dt className="text-mute">{k}</dt><dd className="text-ivory">{v}</dd></div>)}</dl>
    </div>
  );
}
