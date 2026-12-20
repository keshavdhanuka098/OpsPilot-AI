import { motion } from "framer-motion";
import { useState, type ReactNode } from "react";
import { ease } from "../../lib/motion";
import { Btn, Chip, PageHeader, Panel, SeverityBadge, SimulatedTag, StateBadge } from "../components/ui";
import { usePrevention } from "../hooks/PreventionContext";
import type { ResilienceReport } from "../types";
import { downloadText } from "../utils/download";
import { formatDateTime, IMPACT_META, money, titleCase } from "../utils/format";
import { reportToHtml, reportToJson, reportToMarkdown } from "../utils/reportExport";

const Sec = ({ n, title, children }: { n: number; title: string; children: ReactNode }) => (
  <motion.section initial={{ opacity: 0, y: 14 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.5, ease, delay: 0.12 + n * 0.09 }} className="border-t border-line pt-6">
    <h2 className="font-display text-[24px] font-semibold text-ivory">{title}</h2>
    <div className="mt-3">{children}</div>
  </motion.section>
);

export function ReportPage() {
  const { scan, report, generateReport, setReport } = usePrevention();
  const [ids, setIds] = useState<string[]>(scan.recommendations.slice(0, 1).map((r) => r.improvementId));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const make = async () => {
    setBusy(true); setErr(null);
    try { await generateReport({ improvementIds: ids }); }
    catch (e) { setErr(e instanceof Error ? e.message : "Report generation failed."); }
    finally { setBusy(false); }
  };

  if (!report) {
    return (
      <>
        <PageHeader title="Resilience report" lead="Generate a full Infrastructure Resilience Assessment: score, scenarios, weaknesses, recommendations, a before-and-after comparison, assumptions and limitations." right={<SimulatedTag />} />
        <Panel title="Include a before-and-after comparison" subtitle="Choose the improvements to test on a copy and include in the report.">
          <div className="flex flex-wrap gap-2">{scan.improvements.map((i) => <Chip key={i.id} active={ids.includes(i.id)} onClick={() => setIds((p) => (p.includes(i.id) ? p.filter((x) => x !== i.id) : [...p, i.id]))}>{i.title}</Chip>)}</div>
          {err && <p className="mt-3 text-[13px] text-critical" role="alert">{err}</p>}
          <div className="mt-6"><Btn variant="primary" onClick={make} disabled={busy}>{busy ? "Generating…" : "Generate resilience report"}</Btn></div>
        </Panel>
      </>
    );
  }
  return <ReportView r={report} onNew={() => setReport(null)} />;
}

function ReportView({ r, onNew }: { r: ResilienceReport; onNew: () => void }) {
  const c = r.comparison;
  const th = "py-2 pr-3 text-left text-[12px] font-normal text-mute";
  const td = "py-2 pr-3 text-[13px] text-ivory/90";
  return (
    <>
      <PageHeader title="Resilience report" lead="Download the report as a self-contained HTML file (print it to PDF from any browser), Markdown, or the raw JSON."
        right={<><Btn onClick={() => downloadText(`${r.id}.html`, reportToHtml(r), "text/html")}>HTML</Btn><Btn onClick={() => downloadText(`${r.id}.md`, reportToMarkdown(r), "text/markdown")}>Markdown</Btn><Btn onClick={() => downloadText(`${r.id}.json`, reportToJson(r), "application/json")}>JSON</Btn><Btn variant="quiet" onClick={onNew}>New report</Btn></>} />
      <motion.article initial={{ opacity: 0, scaleY: 0.985 }} animate={{ opacity: 1, scaleY: 1 }} transition={{ duration: 0.6, ease }} className="panel mx-auto max-w-[900px] space-y-7 p-6 md:p-10" style={{ transformOrigin: "top" }}>
        <header>
          <p className="font-mono text-[11px] uppercase tracking-[0.22em] text-gold">{r.title}</p>
          <p className="mt-3 font-display text-[34px] font-semibold text-ivory">{r.id}</p>
          <p className="mt-1 text-[13px] text-mute">Generated {formatDateTime(r.generatedAt)} · {r.infrastructure.name}</p>
          <p className="mt-4 rounded-md border border-gold/30 bg-gold/5 px-4 py-3 text-[13px] leading-relaxed text-gold-pale">Everything below is simulated from a synthetic topology and the assumptions listed at the end. It is not a production measurement and does not predict when an outage will occur.</p>
        </header>

        <Sec n={1} title="Infrastructure overview">
          <p className="text-[13px] text-mute">{r.infrastructure.nodeCount} components, {r.infrastructure.edgeCount} dependencies, fingerprint <span className="font-mono text-gold-pale">{r.infrastructure.fingerprint}</span>.</p>
          <ul className="mt-3 grid gap-1.5 text-[13px] text-ivory/90 sm:grid-cols-2">{r.infrastructure.services.map((s) => <li key={s.id}>{s.label} <span className="text-mute">· {s.kind}{s.external ? " · third party" : ""}</span></li>)}</ul>
        </Sec>

        <Sec n={2} title="Resilience score">
          <p className="font-display text-[44px] leading-none text-gold-pale">{r.score.overall}<span className="ml-2 text-[18px] text-mute">/ 100 · {r.score.rating}</span></p>
          <table className="mt-4 w-full"><thead><tr><th className={th}>Category</th><th className={th}>Weight</th><th className={th}>Score</th><th className={th}>Main deduction</th></tr></thead>
            <tbody>{r.score.categories.map((k) => <tr key={k.id} className="border-t border-line/60"><td className={td}>{k.label}</td><td className={td}>{k.weight}</td><td className={td}>{k.score.toFixed(0)}</td><td className={`${td} text-mute`}>{k.deductions[0]?.reason ?? "None"}</td></tr>)}</tbody></table>
        </Sec>

        <Sec n={3} title="Scenarios tested">
          <div className="overflow-x-auto"><table className="w-full min-w-[560px]"><thead><tr><th className={th}>Scenario</th><th className={th}>Severity</th><th className={th}>Failed</th><th className={th}>Degraded</th><th className={th}>Isolated</th><th className={th}>Est. loss</th></tr></thead>
            <tbody>{r.scenarios.map((s) => <tr key={s.scenarioId} className="border-t border-line/60"><td className={td}>{s.title}</td><td className={td} style={{ color: IMPACT_META[s.severity].color }}>{IMPACT_META[s.severity].label}</td><td className={td}>{s.failed}</td><td className={td}>{s.degraded}</td><td className={td}>{s.isolated}</td><td className={td}>{money(s.estimatedLoss)}</td></tr>)}</tbody></table></div>
        </Sec>

        <Sec n={4} title="Single points of failure">
          {r.singlePointsOfFailure.length ? <ul className="space-y-3">{r.singlePointsOfFailure.map((w) => <li key={w.id} className="text-[13px]"><div className="flex items-center gap-2 text-ivory">{w.componentName}<SeverityBadge severity={w.severity} /></div><p className="mt-1 text-mute">{w.explanation}</p></li>)}</ul> : <p className="text-[13px] text-mute">None detected.</p>}
          <p className="mt-4 text-[12.5px] text-mute">{r.weaknesses.length} weaknesses in total across all types.</p>
        </Sec>

        <Sec n={5} title="Affected services">
          <ul className="space-y-2">{r.affectedServices.map((a) => <li key={a.id} className="flex items-center justify-between gap-3 text-[13px] text-ivory/90"><span>{a.label} <span className="text-mute">· in {a.scenarioCount} scenario{a.scenarioCount > 1 ? "s" : ""}</span></span><StateBadge state={a.worstState} /></li>)}</ul>
        </Sec>

        <Sec n={6} title="Recommended improvements">
          <ol className="space-y-3">{r.recommendations.map((x) => <li key={x.id} className="text-[13px]"><p className="text-ivory">{x.rank}. {x.title} <span className="text-gold-pale">({x.scoreDelta > 0 ? "+" : ""}{x.scoreDelta} pts projected)</span></p><p className="mt-0.5 text-mute">Complexity {x.complexity} · operational risk {x.operationalRisk} · reversibility {x.reversibility} · {titleCase(x.priority)}</p></li>)}</ol>
        </Sec>

        {c && (
          <Sec n={7} title="Before and after (projected)">
            <p className="text-[13px] text-ivory/90">{c.improvements.map((i) => i.title).join("; ")}</p>
            <table className="mt-3 w-full"><thead><tr><th className={th}>Metric</th><th className={th}>Before</th><th className={th}>After</th></tr></thead>
              <tbody>
                {([["Resilience score", c.before.score.overall, c.after.score.overall], ["Detected weaknesses", c.before.weaknesses.length, c.after.weaknesses.length], ["Single points of failure", c.before.remainingSpofs.length, c.after.remainingSpofs.length], ["Operational risk of the change", "—", c.operationalRisk]] as const).map(([k, x, y]) => <tr key={k} className="border-t border-line/60"><td className={td}>{k}</td><td className={td}>{x}</td><td className={td}>{y}</td></tr>)}
              </tbody></table>
            <p className="mt-3 text-[12px] text-mute">{c.notice}</p>
          </Sec>
        )}

        <Sec n={8} title="Simulation assumptions"><ul className="list-disc space-y-1.5 pl-4 text-[13px] text-ivory/85">{r.assumptions.map((a) => <li key={a}>{a}</li>)}</ul></Sec>
        <Sec n={9} title="Limitations"><ul className="list-disc space-y-1.5 pl-4 text-[13px] text-ivory/85">{r.limitations.map((a) => <li key={a}>{a}</li>)}</ul></Sec>
      </motion.article>
    </>
  );
}
