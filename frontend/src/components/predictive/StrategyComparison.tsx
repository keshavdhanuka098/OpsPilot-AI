import { Ban, CheckCircle2, ShieldCheck } from "lucide-react";
import { cn } from "../../lib/utils";
import type { PredScenarioName, PredStrategy, PredictiveRecovery } from "../../types";
import { Badge } from "../ui/badge";
import { LEVEL_TONE, SCENARIOS, SCENARIO_LABEL, StrategyFlags, colorOf } from "./views";

/** Plain-language outcome for one strategy in one case, built only from the engine's numbers. */
export function outcomeSummary(s: PredStrategy, data: PredictiveRecovery, scenario: PredScenarioName) {
  const r = s.scenarios[scenario];
  const base = data.baseline.scenarios[scenario].failedPct;
  const when = r.recovers
    ? `Recovers in ${r.recoveryMin} min.`
    : r.beyondHorizon
      ? `Would take about ${r.estimatedMin} min, beyond the ${data.horizonMin} min horizon.`
      : "Does not fully recover.";
  return `${when} ${r.residualPct}% of today’s service impact remains and ${r.customer.userFailurePct}% of customer requests fail, against ${base}% if nothing is done.`;
}

function Metric({ label, children, tone }: { label: string; children: React.ReactNode; tone?: "warning" | "critical" }) {
  return (
    <div className="min-w-0">
      <dt className="app-label">{label}</dt>
      <dd className={cn("app-num mt-0.5 text-[15px] font-medium", tone === "warning" ? "text-warning" : tone === "critical" ? "text-critical" : "text-ivory")}>{children}</dd>
    </div>
  );
}

function StrategyCard({ s, data, scenario, selected, onSelect }: { s: PredStrategy; data: PredictiveRecovery; scenario: PredScenarioName; selected: boolean; onSelect: () => void }) {
  const r = s.scenarios[scenario];
  const blocked = s.policy.status === "blocked";
  const base = data.baseline.scenarios[scenario].failedPct;
  const recovery = r.recovers ? `${r.recoveryMin} min` : r.beyondHorizon ? `${r.estimatedMin} min*` : "No full recovery";
  return (
    <li className="flex">
      <button
        type="button"
        onClick={onSelect}
        aria-pressed={selected}
        aria-label={`Inspect ${s.name}`}
        className={cn(
          "flex w-full flex-col rounded-lg border bg-charcoal p-4 text-left transition-colors",
          selected ? "border-gold" : "border-line hover:border-gold/40",
          s.recommended && "bg-elevated",
        )}
      >
        <div className="flex items-start gap-3">
          <span className="grid h-6 w-6 shrink-0 place-items-center rounded-full font-mono text-[11px] font-semibold text-obsidian" style={{ background: colorOf(data, s.id) }} aria-hidden="true">{s.rank}</span>
          <div className="min-w-0">
            <p className="text-[14px] font-semibold leading-snug text-ivory">{s.name}</p>
            <p className="mt-1 text-[12px] leading-snug text-mute">{s.action}</p>
          </div>
        </div>

        <div className="mt-3 min-h-[24px]"><StrategyFlags s={s} recommended={s.recommended} /></div>

        <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-3 border-t border-line pt-3">
          <Metric label="Recovery time" tone={r.recovers ? undefined : "warning"}>{recovery}</Metric>
          <Metric label="Impact remaining">{r.residualPct}%</Metric>
          <Metric label="Customer requests failing" tone={r.customer.userFailurePct >= base ? "critical" : undefined}>{r.customer.userFailurePct}%</Metric>
          <Metric label="Cascade risk" tone={s.cascade.level === "high" ? "critical" : s.cascade.level === "medium" ? "warning" : undefined}>
            <Badge tone={LEVEL_TONE[s.cascade.level]}>{s.cascade.level}</Badge>
          </Metric>
        </dl>

        <div className="mt-3">
          <div className="flex items-center justify-between text-[11.5px] text-mute">
            <span>Composite score</span>
            <span className="app-num text-ivory">{s.scores.composite}<span className="text-mute"> / 100</span></span>
          </div>
          <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-elevated" role="meter" aria-label={`Composite score for ${s.name}`} aria-valuenow={s.scores.composite} aria-valuemin={0} aria-valuemax={100}>
            <div className="h-full rounded-full" style={{ width: `${Math.max(0, Math.min(100, s.scores.composite))}%`, background: colorOf(data, s.id) }} />
          </div>
        </div>

        <p className="mt-3 text-[12px] leading-snug text-mute">{outcomeSummary(s, data, scenario)}</p>
        <p className="mt-2 flex items-center gap-1.5 text-[11.5px] text-mute">
          {blocked ? <Ban size={12} className="text-critical" aria-hidden="true" /> : s.rollbackAvailable ? <CheckCircle2 size={12} className="text-success" aria-hidden="true" /> : <Ban size={12} className="text-warning" aria-hidden="true" />}
          {blocked ? "Blocked: cannot be approved or executed" : s.rollbackAvailable ? "Rollback available" : "No rollback"}
        </p>
      </button>
    </li>
  );
}

/**
 * Recommendation first, then the three best-ranked strategies side by side for the chosen outcome case.
 * Every number is the engine's; the wording only arranges it.
 */
export function StrategyComparison({
  data, scenario, onScenario, selected, onSelect,
}: {
  data: PredictiveRecovery; scenario: PredScenarioName; onScenario: (s: PredScenarioName) => void; selected: string; onSelect: (id: string) => void;
}) {
  const rec = data.strategies.find((x) => x.recommended);
  const top = [...data.strategies].sort((a, b) => a.rank - b.rank).slice(0, 3);
  const base = data.baseline.scenarios[scenario];
  const stability = data.ranking.sensitivity.stability;
  const beyond = top.some((x) => !x.scenarios[scenario].recovers && x.scenarios[scenario].beyondHorizon);

  return (
    <section aria-label="Strategy comparison" className="mt-5">
      <div className={cn("rounded-lg border p-4", rec ? "border-gold/40 bg-gold/[0.05]" : "border-warning/40 bg-warning/[0.05]")}>
        <div className="flex flex-wrap items-center gap-2">
          {rec ? <ShieldCheck size={16} className="text-gold" aria-hidden="true" /> : <Ban size={16} className="text-warning" aria-hidden="true" />}
          <h3 className="text-[15px] font-semibold text-ivory">{rec ? `Recommended: ${rec.name}` : "No strategy is recommended"}</h3>
          {rec && data.ranking.margin != null && <Badge tone="gold">Leads the runner-up by {data.ranking.margin} points</Badge>}
          {rec && stability != null && <Badge tone="neutral" title={data.ranking.sensitivity.note}>Top choice under {Math.round(stability * 100)}% of weight profiles</Badge>}
        </div>
        <p className="mt-2 max-w-[78ch] text-[13px] leading-relaxed text-ivory/90">{data.ranking.explanation}</p>
        <p className="mt-2 text-[12px] text-mute">
          Doing nothing, {SCENARIO_LABEL[scenario].toLowerCase()}: {base.failedPct}% of customer requests fail and {base.residualPct}% of today’s impact remains. Recommendations still need human approval.
        </p>
      </div>

      <div className="mt-4 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h3 className="app-section">Top {top.length} strategies</h3>
          <p className="mt-0.5 text-[12px] text-mute">
            {data.strategies.length > top.length ? `Best ranked of ${data.strategies.length} analysed. The rest are in the ranking below.` : "Every analysed strategy."} Figures are for the {SCENARIO_LABEL[scenario].toLowerCase()} case.
          </p>
        </div>
        <div>
          <p className="app-label">Outcome case</p>
          <div role="radiogroup" aria-label="Outcome case" className="mt-1 inline-flex overflow-hidden rounded-md border border-line">
            {SCENARIOS.map((n) => (
              <button key={n} type="button" role="radio" aria-checked={scenario === n} onClick={() => onScenario(n)} title={data.scenarioDefinitions[n]}
                className={cn("px-3.5 py-1.5 text-[12.5px] font-medium transition-colors", scenario === n ? "bg-gold/15 text-gold-pale" : "text-mute hover:text-ivory")}>{SCENARIO_LABEL[n]}</button>
            ))}
          </div>
        </div>
      </div>

      <ul className="mt-3 grid gap-4 lg:grid-cols-3">
        {top.map((s) => <StrategyCard key={s.id} s={s} data={data} scenario={scenario} selected={selected === s.id} onSelect={() => onSelect(s.id)} />)}
      </ul>
      {beyond && <p className="mt-2 text-[11.5px] text-mute">* Estimated time is beyond the {data.horizonMin} min horizon, so full recovery is not predicted within it.</p>}
    </section>
  );
}
