import type { AgentId, DateRange, Report } from "../../types";
import { AGENTS, hashString, prng } from "./catalog";

const DAY = 86_400_000;
const iso = (d: Date) => d.toISOString().slice(0, 10);

/**
 * Demo sample series. Deterministic per calendar date so the same range always renders the same chart.
 * These are NOT measurements and are never compared against external benchmarks.
 */
export function buildDemoReport(id: string, range: DateRange, now: number): Report {
  const from = new Date(range.from + "T00:00:00Z").getTime();
  const to = new Date(range.to + "T00:00:00Z").getTime();
  const days = Math.max(1, Math.min(366, Math.round((to - from) / DAY) + 1));

  const incidentFrequency: Report["incidentFrequency"] = [];
  const mttd: Report["mttd"] = [];
  const mttr: Report["mttr"] = [];
  const unsafeBlocks: Report["unsafeBlocks"] = [];
  let evaluated = 0;
  let correct = 0;

  for (let i = 0; i < days; i++) {
    const date = iso(new Date(from + i * DAY));
    const r = prng(hashString(date));
    const count = Math.floor(r() * r() * 5);
    incidentFrequency.push({ date, count });
    mttd.push({ date, minutes: Math.round((1.2 + r() * 4.5) * 10) / 10 });
    mttr.push({ date, minutes: Math.round(8 + r() * 34) });
    const blocks = r() < 0.28 ? 1 + Math.floor(r() * 2) : 0;
    unsafeBlocks.push({ date, count: blocks });
    for (let k = 0; k < count; k++) {
      evaluated++;
      if (r() < 0.82) correct++;
    }
  }

  const totalBlocks = unsafeBlocks.reduce((a, b) => a + b.count, 0);
  const reasonSplit = [
    ["Treats symptom, not root cause", 0.4],
    ["Drops in-flight work", 0.25],
    ["No rollback path", 0.2],
    ["Exceeds blast-radius limit", 0.15],
  ] as const;
  const unsafeBlockReasons = reasonSplit.map(([reason, p]) => ({ reason, count: Math.round(totalBlocks * p) }));

  const rs = prng(hashString(range.from + range.to));
  const simBase = (n: number) => Math.round(n * (days / 30) + 1);
  const simulationResults = [
    { strategy: "Throttle / revert config", runs: simBase(9), recovered: 0 },
    { strategy: "Scale and restart", runs: simBase(7), recovered: 0 },
    { strategy: "Failover / isolate", runs: simBase(4), recovered: 0 },
    { strategy: "Restart dependants", runs: simBase(5), recovered: 0 },
  ].map((s, i) => ({ ...s, recovered: Math.round(s.runs * [0.88, 0.7, 0.55, 0.2][i]! * (0.95 + rs() * 0.1)) }));

  const toolRecovery = ["query_logs", "query_metrics", "get_traces", "get_service_graph", "diff_deploys"].map((tool) => {
    const attempts = Math.round((20 + rs() * 40) * (days / 30) + 2);
    return { tool, attempts, recovered: Math.round(attempts * (0.55 + rs() * 0.4)) };
  });

  const agentPerformance = AGENTS.map((a) => {
    const runs = Math.max(1, Math.round(evaluated * (0.9 + rs() * 0.2)));
    const failures = a.id === "dependency" ? Math.max(0, Math.round(runs * 0.06)) : Math.round(runs * rs() * 0.03);
    return { agentId: a.id as AgentId, name: a.name, runs, avgSec: Math.round((5 + rs() * 26) * 10) / 10, failures };
  });

  return {
    id,
    range,
    generatedAt: now,
    incidentFrequency,
    mttd,
    mttr,
    rootCauseAccuracy: { evaluated, correct },
    simulationResults,
    unsafeBlocks,
    unsafeBlockReasons,
    toolRecovery,
    agentPerformance,
  };
}
