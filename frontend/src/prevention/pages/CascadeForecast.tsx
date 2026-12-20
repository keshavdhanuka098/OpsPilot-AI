import { useState } from "react";
import { InfraGraph } from "../components/InfraGraph";
import { ImpactStrip, JourneyBars, PathList } from "../components/domain";
import { PageHeader, Panel, SimulatedTag, StateBadge, Tag } from "../components/ui";
import { usePrevention } from "../hooks/PreventionContext";
import { IMPACT_META, money, pct } from "../utils/format";
import { nameOf, revealedEdges, revealedStates } from "../utils/graph";

export function CascadeForecast() {
  const { scan, baseline } = usePrevention();
  const ranked = Object.values(baseline).sort((a, b) => b.impact.estimatedLoss - a.impact.estimatedLoss);
  const [id, setId] = useState(ranked[0].scenarioId);
  const r = baseline[id];
  const sc = scan.scenarios.find((s) => s.id === id)!;
  const critical = r.paths.filter((p) => p.customerFacing);
  const affected = r.nodes.filter((n) => n.state !== "healthy").sort((a, b) => (a.hop ?? 99) - (b.hop ?? 99));
  const origins = r.nodes.filter((n) => n.origin === "injected");

  return (
    <>
      <PageHeader title="Cascading failure forecast" lead="How one failure could spread. This shows what would happen if a component failed. It does not and cannot predict when a real outage will occur."
        right={<SimulatedTag />} />
      <div className="grid gap-6 lg:grid-cols-[340px_1fr]">
        <Panel title="Scenarios by severity" subtitle="Select one to expand its propagation.">
          <ul className="space-y-1.5">
            {ranked.map((x) => {
              const on = x.scenarioId === id;
              return (
                <li key={x.scenarioId}>
                  <button type="button" onClick={() => setId(x.scenarioId)} aria-pressed={on} className={`w-full rounded-md border px-3 py-2.5 text-left transition-colors ${on ? "border-gold bg-gold/10" : "border-line hover:border-gold/40"}`}>
                    <div className="flex items-center justify-between gap-2"><span className="text-[13.5px] text-ivory">{x.scenarioTitle}</span><span className="text-[11px]" style={{ color: IMPACT_META[x.severity].color }}>{IMPACT_META[x.severity].label}</span></div>
                    <p className="mt-0.5 text-[11.5px] text-mute">{money(x.impact.estimatedLoss)} · {x.counts.failed + x.counts.degraded} impacted</p>
                  </button>
                </li>
              );
            })}
          </ul>
        </Panel>

        <div className="min-w-0 space-y-6">
          <Panel title={r.scenarioTitle} subtitle={r.summary}>
            <div className="mb-5 grid gap-4 md:grid-cols-3">
              <div><p className="text-[12px] font-medium text-gold">Initial failure point</p><p className="mt-1 text-[14px] text-ivory">{origins.map((o) => nameOf(scan.graph, o.nodeId)).join(", ") || sc.targetLabel}</p><p className="mt-0.5 text-[12px] text-mute">{sc.injections[0]?.cause}</p></div>
              <div><p className="text-[12px] font-medium text-gold">Severity classification</p><p className="mt-1 text-[14px]" style={{ color: IMPACT_META[r.severity].color }}>{IMPACT_META[r.severity].label}</p><p className="mt-0.5 text-[12px] text-mute">{pct(r.impact.revenueAtRiskPct)} of revenue throughput at risk</p></div>
              <div><p className="text-[12px] font-medium text-gold">Estimated business impact</p><p className="mt-1 text-[14px] text-gold-pale">{money(r.impact.estimatedLoss)}</p><p className="mt-0.5 text-[12px] text-mute">{money(r.impact.lossPerMinute)}/min over {r.impact.durationMinutes} min (assumed)</p></div>
            </div>
            <InfraGraph graph={scan.graph} states={revealedStates(r, null)} highlightEdgeIds={revealedEdges(r, null)} height={360} />
          </Panel>

          <Panel title="Critical propagation routes" subtitle={critical.length ? "Routes that reach a customer-facing entry point." : "No route reaches a customer-facing entry point in this scenario."}>
            {critical.length ? <PathList r={{ ...r, paths: critical }} graph={scan.graph} /> : <p className="text-[13px] text-mute">Impact stays inside internal components.</p>}
          </Panel>
          {r.paths.length > critical.length && <Panel title="Other propagation paths"><PathList r={{ ...r, paths: r.paths.filter((p) => !p.customerFacing) }} graph={scan.graph} /></Panel>}

          <div className="grid gap-6 md:grid-cols-2">
            <Panel title="Potentially affected services">
              <ul className="space-y-2.5">{affected.map((n) => (
                <li key={n.nodeId} className="flex items-center justify-between gap-3 text-[13.5px] text-ivory"><span>{nameOf(scan.graph, n.nodeId)}{n.hop !== null && <span className="ml-2 text-[11.5px] text-mute">{n.hop === 0 ? "origin" : `hop ${n.hop}`}</span>}</span><StateBadge state={n.state} /></li>
              ))}{!affected.length && <li className="text-[13px] text-mute">No component is affected.</li>}</ul>
            </Panel>
            <Panel title="Business impact"><ImpactStrip r={r} /><div className="mt-5"><JourneyBars r={r} /></div></Panel>
          </div>
          {r.mitigations.length > 0 && <Panel title="Protections that limited the spread"><ul className="list-disc space-y-1 pl-4 text-[13px] text-ivory/85">{r.mitigations.map((m) => <li key={m}>{m}</li>)}</ul></Panel>}
          <p className="flex flex-wrap gap-2 text-[12px] text-mute"><Tag>Deterministic graph traversal</Tag><Tag>Equivalent to the NetworkX logic planned for the backend</Tag></p>
        </div>
      </div>
    </>
  );
}
