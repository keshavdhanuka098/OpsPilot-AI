import { ArrowRightLeft, Info, RefreshCw, ShieldCheck } from "lucide-react";
import { useState } from "react";
import { usePredictiveRecovery } from "../../hooks/queries";
import { useProvider } from "../../hooks/useProvider";
import { cn } from "../../lib/utils";
import { ApiError } from "../../services/errors";
import type { DependencyGraph, PredScenarioName, PredWeights, PredictiveRecovery as Data } from "../../types";
import { EmptyState, ErrorState, KV, Panel } from "../app/common";
import { FlowGraph } from "../graph/FlowGraph";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Skeleton } from "../ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "../ui/tabs";
import { ConsequenceList, CustomerImpactChart, DIM_LABEL, LEVEL_TONE, RankingChart, RecoveryTimeline, SCENARIOS, SCENARIO_LABEL, StrategyFlags, TradeoffRadar, TrajectoryChart, colorOf } from "./views";

const KEYS = ["effectiveness", "safety", "impact", "reversibility"] as const;
const toPct = (w: PredWeights): PredWeights => Object.fromEntries(KEYS.map((k) => [k, Math.round(w[k] * 100)])) as PredWeights;

/**
 * Interactive comparison of recovery strategies, computed by the backend's deterministic engine
 * (Python + NetworkX). Everything shown is a simulated estimate; nothing here executes anything.
 */
export function PredictiveRecovery({ incidentId, graph }: { incidentId: string; graph: DependencyGraph }) {
  const p = useProvider();
  const [weights, setWeights] = useState<PredWeights | undefined>();
  const [llm, setLlm] = useState(false);
  const q = usePredictiveRecovery(incidentId, weights, llm);
  const head = { title: "Predictive recovery intelligence", subtitle: "Consequences, cascades and trade-offs of every strategy, as simulated estimates" };

  if (p.kind !== "live") {
    return <Panel {...head}><EmptyState title="Needs a live backend" body="This analysis is computed by the backend (Python + NetworkX) from the incident’s dependency model. Demo data is never used as a stand-in." className="py-10" /></Panel>;
  }
  if (q.isPending) return <Panel {...head}><div aria-busy="true" aria-label="Analysing recovery strategies" className="space-y-3"><Skeleton className="h-10" /><Skeleton className="h-64" /></div></Panel>;
  if (q.isError) {
    const e = q.error;
    if (e instanceof ApiError && [403, 409, 422, 501].includes(e.status)) return <Panel {...head}><EmptyState title={e.status === 403 ? "Not permitted" : "No comparison available"} body={e.message} className="py-10" /></Panel>;
    return <Panel {...head}><ErrorState error={e} onRetry={() => void q.refetch()} /></Panel>;
  }
  return <Loaded data={q.data.data} graph={graph} head={head} fetching={q.isFetching} llm={llm} setLlm={setLlm} applied={weights} apply={setWeights} rerun={() => void q.refetch()} />;
}

function Loaded({ data, graph, head, fetching, llm, setLlm, applied, apply, rerun }: {
  data: Data; graph: DependencyGraph; head: { title: string; subtitle: string }; fetching: boolean; llm: boolean; setLlm: (v: boolean) => void;
  applied?: PredWeights; apply: (w?: PredWeights) => void; rerun: () => void;
}) {
  const [scenario, setScenario] = useState<PredScenarioName>("expected");
  const [sel, setSel] = useState<string>(data.ranking.recommended ?? data.strategies[0]!.id);
  const [draft, setDraft] = useState<PredWeights>(toPct(data.ranking.weights));
  const s = data.strategies.find((x) => x.id === sel) ?? data.strategies[0]!;
  const rec = data.strategies.find((x) => x.recommended);
  const dirty = KEYS.some((k) => draft[k] !== toPct(data.ranking.weights)[k]);
  const total = KEYS.reduce((a, k) => a + draft[k], 0);
  const res = s.scenarios[scenario];

  return (
    <Panel
      {...head}
      actions={<Button variant="outline" size="sm" onClick={rerun} disabled={fetching} aria-label="Re-run analysis"><RefreshCw size={13} className={cn(fetching && "animate-spin")} /> Re-run</Button>}
    >
      <div role="note" className="flex items-start gap-2.5 rounded-md border border-warning/30 bg-warning/5 px-4 py-3 text-[12.5px] text-ivory">
        <Info size={15} className="mt-0.5 shrink-0 text-warning" />
        <p><strong className="font-semibold">Simulated estimates, not guaranteed outcomes.</strong> Figures come from a model calibrated on current telemetry with the assumptions listed under “Why”. Nothing has been executed.</p>
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-x-5 gap-y-2 font-mono text-[11px] text-mute">
        <span>Engine {data.engineVersion}</span><span>Run {data.reproducibilityHash}</span>
        <span>{rec ? <>Recommended: <span className="text-gold">{rec.name}</span></> : <span className="text-warning">No strategy recommended</span>}</span>
        {data.ranking.sensitivity.stability != null && <span title={data.ranking.sensitivity.note}>Stable under {Math.round(data.ranking.sensitivity.stability * 100)}% of weight profiles</span>}
      </div>

      {/* ---------- controls ---------- */}
      <div className="mt-5 grid gap-5 lg:grid-cols-[auto_1fr]">
        <div>
          <p className="font-mono text-[10px] uppercase tracking-label text-mute">Outcome case</p>
          <div role="radiogroup" aria-label="Outcome case" className="mt-2 inline-flex overflow-hidden rounded-md border border-line">
            {SCENARIOS.map((n) => (
              <button key={n} type="button" role="radio" aria-checked={scenario === n} onClick={() => setScenario(n)} title={data.scenarioDefinitions[n]}
                className={cn("px-3.5 py-2 text-[12.5px] transition-colors", scenario === n ? "bg-gold/15 text-gold" : "text-mute hover:text-ivory")}>{SCENARIO_LABEL[n]}</button>
            ))}
          </div>
          <label className="mt-4 flex items-center gap-2 text-[12px] text-mute">
            <input type="checkbox" checked={llm} onChange={(e) => setLlm(e.target.checked)} className="accent-[#C9A96E]" />
            Add LLM commentary <span className="text-[11px]">(optional, never affects numbers)</span>
          </label>
        </div>
        <fieldset className="min-w-0">
          <legend className="font-mono text-[10px] uppercase tracking-label text-mute">Ranking weights</legend>
          <div className="mt-2 grid gap-x-6 gap-y-2 sm:grid-cols-2">
            {KEYS.map((k) => (
              <label key={k} className="flex items-center gap-3 text-[12.5px] text-ivory">
                <span className="w-32 shrink-0">{DIM_LABEL[k]}</span>
                <input type="range" min={0} max={100} step={5} value={draft[k]} onChange={(e) => setDraft({ ...draft, [k]: Number(e.target.value) })} className="min-w-0 flex-1 accent-[#C9A96E]" aria-label={`${DIM_LABEL[k]} weight`} />
                <span className="w-9 text-right font-mono text-[11.5px] text-mute">{total ? Math.round((draft[k] / total) * 100) : 0}%</span>
              </label>
            ))}
          </div>
          <div className="mt-3 flex gap-2">
            <Button size="sm" variant="gold" disabled={!dirty || total === 0 || fetching} onClick={() => apply(draft)}>Apply weights</Button>
            <Button size="sm" variant="outline" disabled={!applied && !dirty} onClick={() => { apply(undefined); setDraft(toPct(data.ranking.defaultWeights)); }}>Reset</Button>
            {total === 0 && <span className="self-center text-[11.5px] text-warning">At least one weight must be above zero.</span>}
          </div>
          <p className="mt-2 text-[11.5px] text-mute">Weights re-rank the strategies; they never make a blocked or non-recovering strategy eligible.</p>
        </fieldset>
      </div>

      {/* ---------- strategy picker ---------- */}
      <div className="mt-5 flex flex-wrap gap-2" role="radiogroup" aria-label="Strategy to inspect">
        {data.strategies.map((x) => (
          <button key={x.id} type="button" role="radio" aria-checked={x.id === s.id} onClick={() => setSel(x.id)}
            className={cn("flex items-center gap-2 rounded-full border px-3 py-1.5 text-[12px] transition-colors", x.id === s.id ? "border-gold/60 bg-gold/10 text-ivory" : "border-line text-mute hover:text-ivory")}>
            <span className="h-2 w-2 rounded-full" style={{ background: colorOf(data, x.id) }} />#{x.rank} {x.name.length > 38 ? `${x.name.slice(0, 37)}…` : x.name}
          </button>
        ))}
      </div>

      <Tabs defaultValue="ranking" className="mt-5">
        <TabsList>
          <TabsTrigger value="ranking">Ranking</TabsTrigger>
          <TabsTrigger value="tradeoffs">Trade-offs</TabsTrigger>
          <TabsTrigger value="outcomes">Outcomes</TabsTrigger>
          <TabsTrigger value="cascade">Consequences &amp; cascade</TabsTrigger>
          <TabsTrigger value="why">Why this one</TabsTrigger>
        </TabsList>

        <TabsContent value="ranking"><RankingChart data={data} onSelect={setSel} selected={s.id} /></TabsContent>
        <TabsContent value="tradeoffs"><TradeoffRadar data={data} /></TabsContent>

        <TabsContent value="outcomes">
          <h3 className="font-mono text-[10.5px] uppercase tracking-label text-gold">Recovery time</h3>
          <div className="mt-3 pb-4"><RecoveryTimeline data={data} scenario={scenario} /></div>
          <h3 className="mt-6 font-mono text-[10.5px] uppercase tracking-label text-gold">Customer impact · {SCENARIO_LABEL[scenario].toLowerCase()}</h3>
          <p className="mb-2 mt-1 text-[11.5px] text-mute">Predicted share of requests failed or rejected on {data.dependencyAnalysis.customerFacing.join(", ")} (average over the next {data.horizonMin} min). Request volumes are unknown, so customer counts are not estimated.</p>
          <CustomerImpactChart data={data} scenario={scenario} />
          <h3 className="mt-6 font-mono text-[10.5px] uppercase tracking-label text-gold">Error-rate trajectory · {s.name}</h3>
          <TrajectoryChart strategy={s} data={data} />
          <div className="mt-4 grid gap-5 md:grid-cols-4">
            <KV label="Recovery">{res.recovers ? `${res.recoveryMin} min` : res.beyondHorizon ? `${res.estimatedMin} min, beyond the ${data.horizonMin} min horizon` : "Not predicted to fully recover"}</KV>
            <KV label="Service impact left">{res.residualPct}% of today’s impact · business score {res.businessScore}</KV>
            <KV label="Customer requests failing">{res.customer.userFailurePct}%{res.customer.rejectedPct ? ` (incl. ${res.customer.rejectedPct}% rejected on purpose)` : ""}</KV>
            <KV label="Services still affected">{res.affected.length ? res.affected.join(", ") : "None"}</KV>
          </div>
        </TabsContent>

        <TabsContent value="cascade">
          <div className="flex flex-wrap items-center gap-2"><StrategyFlags s={s} recommended={s.recommended} /><Badge tone="neutral">{SCENARIO_LABEL[scenario]} after-state</Badge></div>
          <div className="mt-4 grid gap-5 xl:grid-cols-2">
            <div className="h-[300px] overflow-hidden rounded-md border border-line">
              <FlowGraph graph={graph} states={res.afterStates} variant="mini" interactive={false} showControls={false} highlights={{ dependencies: false, rootCause: false, affected: false }} ariaLabel={`Predicted dependency graph after ${s.name}, ${scenario} case`} />
            </div>
            <div className="space-y-5">
              <ConsequenceList title="Immediate consequences" window={s.consequences.windows.immediateMin} items={s.consequences.immediate} />
              <ConsequenceList title="Secondary consequences" window={s.consequences.windows.secondaryMin} items={s.consequences.secondary} />
            </div>
          </div>

          <div className="mt-6 grid gap-5 md:grid-cols-2">
            <div className="rounded-md border border-line p-4">
              <h4 className="flex items-center gap-2 font-mono text-[10.5px] uppercase tracking-label text-gold">Cascading failure <Badge tone={LEVEL_TONE[s.cascade.level]}>{s.cascade.level} · {s.cascade.score}</Badge></h4>
              {s.cascade.actionInduced.length === 0 && s.cascade.worstCaseHarm.length === 0 ? <p className="mt-2 text-[12.5px] text-mute">This action is not predicted to push extra stress onto other services.</p> : (
                <ul className="mt-2 space-y-1.5 text-[12.5px] text-ivory">
                  {s.cascade.actionInduced.map((c) => <li key={`a-${c.service}`}>While it runs: <strong>{c.name}</strong> {c.stressBefore.toFixed(2)} → {c.stressPeak.toFixed(2)} via <span className="font-mono text-[11.5px] text-mute">{c.path.join(" → ")}</span></li>)}
                  {s.cascade.worstCaseHarm.map((c) => <li key={`w-${c.service}`}>Worst case: <strong>{c.name}</strong> ends worse than doing nothing ({c.stressIfInaction.toFixed(2)} → {c.stressWorstCase.toFixed(2)})</li>)}
                </ul>
              )}
              <p className="mt-2 text-[11px] text-mute">{s.cascade.unit}.</p>
            </div>
            <div className="rounded-md border border-line p-4">
              <h4 className="flex items-center gap-2 font-mono text-[10.5px] uppercase tracking-label text-gold"><ArrowRightLeft size={12} /> Problem transfer <Badge tone={s.transfer.detected ? LEVEL_TONE[s.transfer.level] : "success"}>{s.transfer.detected ? `detected · ${s.transfer.severity}` : "none detected"}</Badge></h4>
              {s.transfer.items.length === 0 ? <p className="mt-2 text-[12.5px] text-mute">The problem is removed rather than moved elsewhere.</p> : (
                <ul className="mt-2 space-y-1.5 text-[12.5px] text-ivory">
                  {s.transfer.items.map((i, n) => <li key={n} className="flex gap-2"><span className="flex-1">{i.text}</span><Badge tone={i.modelled ? "gold" : "neutral"} title={i.modelled ? "Calculated from the dependency graph" : "Outside the dependency model; flagged from the catalogue, not quantified"}>{i.modelled ? "modelled" : "not modelled"}</Badge></li>)}
                </ul>
              )}
            </div>
          </div>

          <h3 className="mt-7 font-mono text-[10.5px] uppercase tracking-label text-gold">Dependency exposure from the root cause</h3>
          <div className="mt-2 overflow-x-auto">
            <table className="w-full min-w-[560px] text-left text-[12.5px]">
              <thead className="font-mono text-[10px] uppercase tracking-label text-mute"><tr className="border-b border-line"><th className="py-2 pr-3 font-normal">Service</th><th className="px-3 font-normal">Hops</th><th className="px-3 font-normal">Path</th><th className="px-3 font-normal">Transmission</th><th className="pl-3 font-normal">State now</th></tr></thead>
              <tbody>
                {data.dependencyAnalysis.cascadeChains.map((c) => (
                  <tr key={c.service} className="border-b border-line/60 last:border-0">
                    <td className="py-2 pr-3 text-ivory">{c.name}{data.dependencyAnalysis.services.find((x) => x.id === c.service)?.singlePointOfFailure && <Badge tone="warning" className="ml-2">single point of failure</Badge>}</td>
                    <td className="px-3 font-mono">{c.depth}</td><td className="px-3 font-mono text-[11px] text-mute">{c.path.join(" → ")}</td><td className="px-3 font-mono">{c.transmission}</td>
                    <td className="pl-3"><Badge tone={c.state === "healthy" ? "success" : c.state === "critical" ? "critical" : "warning"}>{c.state}{c.atRisk ? " · at risk" : ""}</Badge></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </TabsContent>

        <TabsContent value="why">
          <div className="rounded-md border border-gold/30 bg-gold/5 p-4">
            <h3 className="flex items-center gap-2 font-mono text-[10.5px] uppercase tracking-label text-gold"><ShieldCheck size={13} /> {rec ? "Why the recommendation is safer than the alternatives" : "Why nothing is recommended"}</h3>
            <p className="mt-2 text-[13.5px] leading-relaxed text-ivory">{data.ranking.explanation}</p>
          </div>
          {data.ranking.comparisons.length > 0 && (
            <ul className="mt-4 space-y-2.5">
              {data.ranking.comparisons.map((c) => (
                <li key={c.versus} className="rounded-md border border-line p-3.5 text-[13px] text-ivory">
                  <div className="mb-1 flex flex-wrap items-center gap-2"><span className="font-semibold">{c.versusName}</span><Badge tone={c.saferThanAlternative ? "success" : "warning"}>{c.saferThanAlternative ? "recommended is safer" : "alternative scores higher on safety"}</Badge><span className="font-mono text-[11px] text-mute">safety {c.safetyRecommended} vs {c.safetyAlternative}</span></div>
                  {c.text}
                </li>
              ))}
            </ul>
          )}
          <h3 className="mt-6 font-mono text-[10.5px] uppercase tracking-label text-gold">Ranking sensitivity</h3>
          <ul className="mt-2 flex flex-wrap gap-2 text-[12px]">
            {data.ranking.sensitivity.profiles.map((x) => <li key={x.profile}><Badge tone={x.topChoice === data.ranking.recommended ? "success" : "warning"}>{x.profile.replace(/_/g, " ")}: {data.strategies.find((y) => y.id === x.topChoice)?.name.slice(0, 28) ?? "none eligible"}</Badge></li>)}
          </ul>

          <h3 className="mt-6 font-mono text-[10.5px] uppercase tracking-label text-gold">LLM commentary (separate from the calculations)</h3>
          {data.llm.status === "not_requested" ? <p className="mt-2 text-[12.5px] text-mute">Off. {data.llm.role}</p> : data.llm.narrative ? (
            <div className="mt-2 rounded-md border border-line p-3.5 text-[13px] text-ivory">
              <Badge tone="info">Language model{data.llm.model ? ` · ${data.llm.model}` : ""}</Badge>
              {data.llm.narrative.summary && <p className="mt-2">{data.llm.narrative.summary}</p>}
              {data.llm.narrative.tradeoffs.map((t) => <p key={t.strategy} className="mt-1.5"><span className="font-mono text-[11px] text-mute">{t.strategy}</span> {t.text}</p>)}
              {data.llm.narrative.caveats.map((c) => <p key={c} className="mt-1.5 text-mute">{c}</p>)}
              <p className="mt-2 text-[11px] text-mute">{data.llm.role}{data.llm.audit?.rejected.length ? ` ${data.llm.audit.rejected.length} claim(s) were dropped by validation.` : ""}</p>
            </div>
          ) : <p className="mt-2 text-[12.5px] text-warning">No commentary was produced (status: {data.llm.status}). The analysis above is unaffected.</p>}

          <details className="mt-6 rounded-md border border-line p-3.5">
            <summary className="cursor-pointer font-mono text-[10.5px] uppercase tracking-label text-gold">Assumptions and limits ({data.assumptions.length})</summary>
            <ul className="mt-3 list-disc space-y-1.5 pl-5 text-[12.5px] text-mute">{data.assumptions.map((a) => <li key={a}>{a}</li>)}</ul>
            <dl className="mt-3 grid gap-1.5 text-[12px] text-mute">{KEYS.map((k) => <div key={k}><dt className="inline font-semibold text-ivory">{DIM_LABEL[k]}: </dt><dd className="inline">{data.ranking.dimensions[k]}</dd></div>)}</dl>
          </details>
        </TabsContent>
      </Tabs>
    </Panel>
  );
}
