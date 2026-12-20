import { useNavigate } from "react-router-dom";
import { GoldParticles } from "../../components/GoldParticles";
import { Btn, PageHeader, Panel, SeverityBadge, SimulatedTag, Stat } from "../components/ui";
import { ScoreRing } from "../components/ScoreRing";
import { ImpactStrip } from "../components/domain";
import { usePrevention } from "../hooks/PreventionContext";
import { isCriticalSpof } from "../utils/graph";
import { formatDateTime, IMPACT_META, money, pct } from "../utils/format";
import { BASE } from "./PreventionRoutes";

export function Overview() {
  const { scan, baseline, api } = usePrevention();
  const go = useNavigate();
  const sims = Object.values(baseline);
  const worst = [...sims].sort((a, b) => b.impact.estimatedLoss - a.impact.estimatedLoss).slice(0, 3);
  const criticalSpofs = scan.weaknesses.filter(isCriticalSpof);
  const withWeaknesses = new Set(scan.weaknesses.map((w) => w.componentId)).size;
  const top = scan.weaknesses.slice(0, 4);

  return (
    <>
      <PageHeader
        eyebrow="Predict · Rehearse · Strengthen"
        title="Prevention Mode"
        lead="Predict failures. Rehearse disasters. Strengthen infrastructure. What could break our infrastructure next, and what should we do today to prevent it?"
        right={<SimulatedTag>Simulated · synthetic infrastructure</SimulatedTag>}
      />

      <section className="panel relative overflow-hidden p-6 md:p-9" style={{ background: "linear-gradient(135deg, rgba(201,169,110,0.07), rgba(18,21,25,0.85) 45%)" }}>
        <GoldParticles count={26} speed={0.6} className="pointer-events-none absolute inset-0 h-full w-full opacity-60" />
        <div className="relative flex flex-col items-center gap-8 md:flex-row md:gap-12">
          <ScoreRing value={scan.score.overall} size={232} label="Infrastructure resilience" caption={scan.score.rating} />
          <div className="max-w-xl">
            <h2 className="font-display text-[clamp(26px,3vw,36px)] font-semibold leading-tight text-ivory">
              {scan.weaknesses.length} weaknesses found, {criticalSpofs.length} of them critical single points of failure.
            </h2>
            <p className="mt-3 text-[15px] leading-[1.7] text-mute">
              The most damaging tested scenario, <span className="text-ivory">{worst[0].scenarioTitle.toLowerCase()}</span>, would put{" "}
              <span className="text-ivory">{pct(worst[0].impact.revenueAtRiskPct)}</span> of revenue throughput at risk for about {worst[0].impact.durationMinutes} minutes
              in this simulation. Prevention Mode shows where that exposure comes from and what to change first. It does not predict when an outage will happen.
            </p>
            <div className="mt-6 flex flex-wrap gap-3">
              <Btn variant="primary" onClick={() => go(`${BASE}/rehearsal`)}>Run disaster rehearsal</Btn>
              <Btn onClick={() => go(`${BASE}/scenario-lab`)}>Explore scenarios</Btn>
              <Btn variant="quiet" onClick={() => go(`${BASE}/resilience-score`)}>How the score is built</Btn>
            </div>
          </div>
        </div>
      </section>

      <div className="mt-6 grid grid-cols-2 gap-4 md:grid-cols-4">
        <Stat label="Services analysed" value={scan.graph.nodes.length} sub={`${scan.graph.edges.length} dependencies mapped`} />
        <Stat label="Potential weaknesses" value={scan.weaknesses.length} sub={`across ${withWeaknesses} components`} />
        <Stat label="Critical single points of failure" value={criticalSpofs.length} color={criticalSpofs.length ? "#E16D69" : undefined} sub="critical or high severity" />
        <Stat label="Failure scenarios tested" value={sims.length} sub="deterministic simulations" />
        <Stat label="Preventive recommendations" value={scan.recommendations.length} sub={`best projected gain +${Math.max(0, ...scan.recommendations.map((r) => r.scoreDelta))} pts`} />
        <Stat label="Last resilience assessment" value={<span className="text-[20px] leading-tight">{formatDateTime(scan.scannedAt).split(",")[0]}</span>} sub={formatDateTime(scan.scannedAt).split(",").slice(1).join(",").trim()} />
        <Stat label="Current infrastructure health" value={`${scan.graph.nodes.length}/${scan.graph.nodes.length}`} color="#42B883" sub="components operational (fixture state)" />
        <Stat label="Score rating" value={<span className="text-[26px]">{scan.score.rating}</span>} sub={`${scan.score.overall} / 100, simulated`} />
      </div>

      <div className="mt-6 grid gap-6 lg:grid-cols-2">
        <Panel title="Largest exposures" subtitle="Highest-severity weaknesses from graph analysis." action={<Btn size="sm" variant="quiet" onClick={() => go(`${BASE}/weaknesses`)}>All weaknesses</Btn>}>
          <ul className="divide-y divide-line/70">
            {top.map((w) => (
              <li key={w.id} className="flex items-start justify-between gap-4 py-3">
                <div><p className="text-[14px] text-ivory">{w.componentName}</p><p className="mt-0.5 text-[12.5px] text-mute">{w.title}</p></div>
                <SeverityBadge severity={w.severity} />
              </li>
            ))}
          </ul>
        </Panel>
        <Panel title="Costliest tested scenarios" subtitle="Ranked by simulated loss, using assumed recovery times." action={<Btn size="sm" variant="quiet" onClick={() => go(`${BASE}/cascade-forecast`)}>Cascade forecast</Btn>}>
          <ul className="space-y-3">
            {worst.map((r) => (
              <li key={r.scenarioId} className="flex items-center justify-between gap-4">
                <div><p className="text-[14px] text-ivory">{r.scenarioTitle}</p><p className="text-[12px] text-mute">{r.counts.failed} failed · {r.counts.degraded} degraded · {r.counts.isolated} isolated</p></div>
                <div className="text-right"><p className="text-[14px] text-gold-pale">{money(r.impact.estimatedLoss)}</p><p className="text-[11.5px]" style={{ color: IMPACT_META[r.severity].color }}>{IMPACT_META[r.severity].label}</p></div>
              </li>
            ))}
          </ul>
        </Panel>
      </div>

      <Panel className="mt-6" title={`Worst case in detail: ${worst[0].scenarioTitle}`} subtitle={worst[0].summary}>
        <ImpactStrip r={worst[0]} />
      </Panel>
      <p className="mt-6 text-[12px] leading-relaxed text-mute">{scan.notice} Data source: {api.label}.</p>
    </>
  );
}
