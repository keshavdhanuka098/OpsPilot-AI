import { ArrowRightLeft, CheckCircle2, TrendingDown, TrendingUp } from "lucide-react";
import { Bar, BarChart, CartesianGrid, Legend as RLegend, Line, LineChart, PolarAngleAxis, PolarGrid, PolarRadiusAxis, Radar, RadarChart, ReferenceLine, ResponsiveContainer, Tooltip as RTooltip, XAxis, YAxis } from "recharts";
import { cn } from "../../lib/utils";
import type { Level, PredConsequence, PredScenarioName, PredStrategy, PredWeights, PredictiveRecovery } from "../../types";
import { Badge, type Tone } from "../ui/badge";
import { AXIS, COLORS, DarkTooltip, GRID } from "../charts/theme";

export const SCENARIOS: PredScenarioName[] = ["best", "expected", "worst"];
export const SCENARIO_LABEL: Record<PredScenarioName, string> = { best: "Best case", expected: "Expected", worst: "Worst case" };
export const STRAT_COLORS = [COLORS.gold, COLORS.success, COLORS.steel, COLORS.critical, COLORS.goldPale, COLORS.warning];
export const LEVEL_TONE: Record<Level, Tone> = { low: "success", medium: "warning", high: "critical" };
const DIM: { key: keyof PredWeights; label: string; color: string }[] = [
  { key: "effectiveness", label: "Effectiveness", color: COLORS.gold },
  { key: "safety", label: "Safety", color: COLORS.success },
  { key: "impact", label: "Predicted impact", color: COLORS.steel },
  { key: "reversibility", label: "Reversibility", color: COLORS.goldPale },
];
export const DIM_LABEL = Object.fromEntries(DIM.map((d) => [d.key, d.label])) as Record<keyof PredWeights, string>;
const short = (s: string, n = 30) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
export const colorOf = (data: PredictiveRecovery, id: string) => STRAT_COLORS[Math.max(0, data.strategies.findIndex((s) => s.id === id)) % STRAT_COLORS.length]!;

/** Status chips shown next to a strategy everywhere, so a risky option can never look clean. */
export function StrategyFlags({ s, recommended }: { s: PredStrategy; recommended: boolean }) {
  return (
    <span className="inline-flex flex-wrap gap-1.5">
      {recommended && <Badge tone="gold"><CheckCircle2 size={11} /> Recommended</Badge>}
      {s.partialMitigation && <Badge tone="warning">Partial mitigation only</Badge>}
      {s.policy.status === "blocked" && <Badge tone="critical">Blocked by policy</Badge>}
      {s.policy.status !== "blocked" && !s.scenarios.expected.recovers && <Badge tone="warning">Not predicted to recover</Badge>}
      {s.transfer.detected && <Badge tone="warning"><ArrowRightLeft size={11} /> Moves the problem</Badge>}
      {s.cascade.score > 0 && <Badge tone={LEVEL_TONE[s.cascade.level]}>Cascade risk {s.cascade.score}</Badge>}
    </span>
  );
}

/* ---------------------------------- ranking ---------------------------------- */

export function RankingChart({ data, onSelect, selected }: { data: PredictiveRecovery; onSelect: (id: string) => void; selected: string }) {
  const w = data.ranking.weights;
  const rows = data.strategies.map((s) => ({
    id: s.id,
    name: short(s.name),
    ...Object.fromEntries(DIM.map((d) => [d.label, +(s.scores[d.key] * w[d.key]).toFixed(1)])),
    total: s.scores.composite,
  }));
  return (
    <div>
      <div className="h-[300px]" role="img" aria-label="Stacked bar chart of weighted score contributions per recovery strategy">
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={rows} layout="vertical" margin={{ top: 4, right: 24, left: 8, bottom: 0 }} onClick={(e) => { const id = (e as { activePayload?: { payload: { id: string } }[] } | null)?.activePayload?.[0]?.payload.id; if (id) onSelect(id); }}>
            <CartesianGrid {...GRID} horizontal={false} vertical />
            <XAxis type="number" domain={[0, 100]} {...AXIS} />
            <YAxis type="category" dataKey="name" width={210} {...AXIS} axisLine={false} />
            <RTooltip content={<DarkTooltip />} cursor={{ fill: "rgba(201,169,110,0.06)" }} />
            <RLegend wrapperStyle={{ fontSize: 11, color: "#93979D" }} />
            {DIM.map((d) => <Bar key={d.key} dataKey={d.label} stackId="s" fill={d.color} cursor="pointer" fillOpacity={0.9} />)}
          </BarChart>
        </ResponsiveContainer>
      </div>
      <p className="mt-1 text-[11.5px] text-mute">Bar length is the composite score (0–100); each colour is that dimension’s score × its weight. Click a bar to inspect the strategy.</p>
      <ol className="mt-4 space-y-2">
        {data.strategies.map((s) => (
          <li key={s.id}>
            <button type="button" onClick={() => onSelect(s.id)} aria-pressed={selected === s.id}
              className={cn("flex w-full flex-wrap items-center gap-x-4 gap-y-2 rounded-md border px-4 py-3 text-left transition-colors", selected === s.id ? "border-gold/60 bg-gold/5" : "border-line hover:border-gold/30")}>
              <span className="grid h-6 w-6 shrink-0 place-items-center rounded-full font-mono text-[11px] text-ink" style={{ background: colorOf(data, s.id) }}>{s.rank}</span>
              <span className="min-w-0 flex-1">
                <span className="block text-[13.5px] text-ivory">{s.name}</span>
                <StrategyFlags s={s} recommended={s.recommended} />
              </span>
              <span className="font-mono text-[12px] text-mute">composite <span className="text-ivory">{s.scores.composite}</span></span>
            </button>
          </li>
        ))}
      </ol>
    </div>
  );
}

export function TradeoffRadar({ data }: { data: PredictiveRecovery }) {
  const rows = DIM.map((d) => ({ axis: d.label, ...Object.fromEntries(data.strategies.map((s) => [s.name, s.scores[d.key]])) }));
  return (
    <div>
      <div className="h-[340px]" role="img" aria-label="Radar chart of effectiveness, safety, predicted impact and reversibility per strategy">
        <ResponsiveContainer width="100%" height="100%">
          <RadarChart data={rows} outerRadius="72%">
            <PolarGrid stroke="#292d32" />
            <PolarAngleAxis dataKey="axis" tick={{ fill: "#93979D", fontSize: 11 }} />
            <PolarRadiusAxis angle={90} domain={[0, 100]} tick={false} axisLine={false} />
            {data.strategies.map((s, i) => <Radar key={s.id} name={s.name} dataKey={s.name} stroke={STRAT_COLORS[i % 6]} fill={STRAT_COLORS[i % 6]} fillOpacity={s.recommended ? 0.22 : 0.05} strokeWidth={s.recommended ? 2.5 : 1.4} />)}
            <RTooltip content={<DarkTooltip />} />
            <RLegend wrapperStyle={{ fontSize: 11, color: "#93979D" }} />
          </RadarChart>
        </ResponsiveContainer>
      </div>
      <div className="mt-3 overflow-x-auto">
        <table className="w-full min-w-[560px] text-left text-[13px]">
          <thead className="font-mono text-[10px] uppercase tracking-label text-mute">
            <tr className="border-b border-line"><th className="py-2 pr-3 font-normal">Strategy</th>{DIM.map((d) => <th key={d.key} className="px-3 font-normal">{d.label} ({Math.round(data.ranking.weights[d.key] * 100)}%)</th>)}<th className="pl-3 font-normal">Composite</th></tr>
          </thead>
          <tbody>
            {data.strategies.map((s) => (
              <tr key={s.id} className="border-b border-line/60 last:border-0"><td className="py-2.5 pr-3 text-ivory">{short(s.name, 44)}</td>{DIM.map((d) => <td key={d.key} className="px-3 font-mono">{s.scores[d.key]}</td>)}<td className="pl-3 font-mono text-gold">{s.scores.composite}</td></tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/* ---------------------------------- outcomes --------------------------------- */

/** One row per strategy: best-to-worst recovery window on a 0..horizon track, with the expected point marked. */
export function RecoveryTimeline({ data, scenario }: { data: PredictiveRecovery; scenario: PredScenarioName }) {
  const H = data.horizonMin;
  const pos = (m: number) => `${Math.min(100, (m / H) * 100)}%`;
  return (
    <ul className="space-y-3" aria-label="Predicted recovery time range per strategy">
      {data.strategies.map((s) => {
        const b = s.scenarios.best, e = s.scenarios.expected, w = s.scenarios.worst, cur = s.scenarios[scenario];
        return (
          <li key={s.id} className="grid items-center gap-x-4 gap-y-1 md:grid-cols-[220px_1fr_170px]">
            <span className="truncate text-[12.5px] text-ivory" title={s.name}>{short(s.name, 34)}</span>
            <div className="relative h-5 rounded bg-elevated" role="img" aria-label={`${s.name}: best ${b.estimatedMin} min, expected ${e.estimatedMin} min, worst ${w.estimatedMin} min`}>
              <div className="absolute inset-y-1 rounded" style={{ left: pos(b.estimatedMin), width: `calc(${pos(w.estimatedMin)} - ${pos(b.estimatedMin)})`, minWidth: 4, background: e.recovers ? COLORS.gold : COLORS.mute, opacity: 0.4 }} />
              <div className="absolute inset-y-0 w-[3px] rounded" style={{ left: pos(e.estimatedMin), background: e.recovers ? COLORS.gold : COLORS.mute }} />
              {[0, 10, 20, 30].map((t) => <span key={t} className="absolute -bottom-4 font-mono text-[9px] text-mute" style={{ left: pos(t), transform: t === 0 ? undefined : "translateX(-50%)" }}>{t}m</span>)}
            </div>
            <span className="font-mono text-[11.5px] text-mute">
              {cur.recovers ? <span className="text-ivory">{cur.recoveryMin} min</span> : <span className="text-warning">{cur.beyondHorizon ? `${cur.estimatedMin} min (beyond ${H})` : "no full recovery"}</span>}
              <span className="ml-1">· {SCENARIO_LABEL[scenario].toLowerCase()}</span>
            </span>
          </li>
        );
      })}
      <li className="pt-3 text-[11.5px] text-mute">Shaded range = best to worst case; the marker is the expected case. Grey means the strategy is not predicted to fully recover.</li>
    </ul>
  );
}

export function CustomerImpactChart({ data, scenario }: { data: PredictiveRecovery; scenario: PredScenarioName }) {
  const rows = data.strategies.map((s) => {
    const c = s.scenarios[scenario].customer;
    return { name: short(s.name, 26), "Failed requests": +(c.userFailurePct - c.rejectedPct).toFixed(1), "Rejected on purpose": c.rejectedPct };
  });
  const base = data.baseline.scenarios[scenario].failedPct;
  return (
    <div className="h-[280px]" role="img" aria-label="Predicted share of failed or rejected customer requests per strategy">
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={rows} layout="vertical" margin={{ top: 4, right: 24, left: 8, bottom: 0 }}>
          <CartesianGrid {...GRID} horizontal={false} vertical />
          <XAxis type="number" unit="%" {...AXIS} />
          <YAxis type="category" dataKey="name" width={190} {...AXIS} axisLine={false} />
          <RTooltip content={<DarkTooltip unit="%" />} cursor={{ fill: "rgba(201,169,110,0.06)" }} />
          <RLegend wrapperStyle={{ fontSize: 11, color: "#93979D" }} />
          <ReferenceLine x={base} stroke={COLORS.critical} strokeDasharray="4 4" label={{ value: "do nothing", fill: COLORS.critical, fontSize: 10, position: "insideTopRight" }} />
          <Bar dataKey="Failed requests" stackId="c" fill={COLORS.steel} />
          <Bar dataKey="Rejected on purpose" stackId="c" fill={COLORS.warning} />
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

export function TrajectoryChart({ strategy, data }: { strategy: PredStrategy; data: PredictiveRecovery }) {
  const rows = strategy.scenarios.expected.trajectory.map((p, i) => ({
    t: `${p.minute}m`,
    "Best case": strategy.scenarios.best.trajectory[i]?.errorRate,
    Expected: p.errorRate,
    "Worst case": strategy.scenarios.worst.trajectory[i]?.errorRate,
  }));
  return (
    <div className="h-[300px]" role="img" aria-label={`Predicted error-rate trajectory for ${strategy.name} in the best, expected and worst case`}>
      <ResponsiveContainer width="100%" height="100%">
        <LineChart data={rows} margin={{ top: 8, right: 16, left: -8, bottom: 0 }}>
          <CartesianGrid {...GRID} />
          <XAxis dataKey="t" {...AXIS} />
          <YAxis {...AXIS} axisLine={false} unit="%" />
          <RTooltip content={<DarkTooltip unit="%" />} />
          <RLegend wrapperStyle={{ fontSize: 11, color: "#93979D" }} />
          <ReferenceLine y={data.baseline.scenarios.expected.failedPct} stroke={COLORS.critical} strokeDasharray="4 4" label={{ value: "do nothing", fill: COLORS.critical, fontSize: 10, position: "insideTopRight" }} />
          <Line dataKey="Best case" stroke={COLORS.success} strokeDasharray="5 4" strokeWidth={1.8} dot={false} />
          <Line dataKey="Expected" stroke={COLORS.gold} strokeWidth={2.6} dot={false} />
          <Line dataKey="Worst case" stroke={COLORS.critical} strokeDasharray="5 4" strokeWidth={1.8} dot={false} />
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}

/* ------------------------------- consequences -------------------------------- */

export function ConsequenceList({ title, window, items }: { title: string; window?: number[]; items: PredConsequence[] }) {
  return (
    <div>
      <h4 className="font-mono text-[10.5px] uppercase tracking-label text-gold">{title}{window ? ` · ${window[0]}–${window[1]} min` : ""}</h4>
      {items.length === 0 ? <p className="mt-2 text-[12.5px] text-mute">No change above the model’s noise floor.</p> : (
        <ul className="mt-2 space-y-2">
          {items.map((c, i) => (
            <li key={`${c.type}-${c.service}-${i}`} className="flex gap-2.5 text-[13px] text-ivory">
              {c.direction === "improves" ? <TrendingDown size={14} className="mt-0.5 shrink-0 text-success" aria-label="improves" /> : <TrendingUp size={14} className="mt-0.5 shrink-0 text-warning" aria-label="gets worse" />}
              <span className="min-w-0 flex-1">{c.text}</span>
              <Badge tone={c.source === "computed" ? "gold" : "neutral"} title={c.source === "computed" ? "Calculated from the dependency graph" : "Catalogue assumption, not measured"}>{c.source}</Badge>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
