import type { ResilienceReport } from "../types";
import { formatDateTime, money, pct, titleCase } from "./format";

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const name = (r: ResilienceReport, id: string) => r.infrastructure.services.find((s) => s.id === id)?.label ?? id;

export function reportToJson(r: ResilienceReport) {
  return JSON.stringify(r, null, 2);
}

export function reportToMarkdown(r: ResilienceReport): string {
  const L: string[] = [];
  L.push(`# ${r.title}`, "", `**Assessment ID:** ${r.id}  `, `**Generated:** ${formatDateTime(r.generatedAt)}  `, `**Infrastructure:** ${r.infrastructure.name} (${r.infrastructure.nodeCount} components, ${r.infrastructure.edgeCount} dependencies, fingerprint ${r.infrastructure.fingerprint})`, "");
  L.push("> All results are simulated from a synthetic topology and stated assumptions. They are not production measurements.", "");
  L.push("## Resilience score", "", `**${r.score.overall} / 100 — ${r.score.rating}**`, "", `_${r.score.formula}_`, "", "| Category | Weight | Score |", "|---|---|---|");
  for (const c of r.score.categories) L.push(`| ${c.label} | ${c.weight} | ${c.score} |`);
  L.push("", "## Infrastructure overview", "");
  for (const s of r.infrastructure.services) L.push(`- ${s.label} (${s.kind}${s.external ? ", third party" : ""})`);
  L.push("", "## Scenarios tested", "", "| Scenario | Severity | Failed | Degraded | Isolated | Est. loss |", "|---|---|---|---|---|---|");
  for (const s of r.scenarios) L.push(`| ${s.title} | ${s.severity} | ${s.failed} | ${s.degraded} | ${s.isolated} | ${money(s.estimatedLoss)} |`);
  L.push("", "## Single points of failure", "");
  if (!r.singlePointsOfFailure.length) L.push("None detected.");
  for (const w of r.singlePointsOfFailure) L.push(`- **${w.componentName}** (${w.severity}): ${w.explanation} Action: ${w.recommendedAction}`);
  L.push("", "## All detected weaknesses", "");
  for (const w of r.weaknesses) L.push(`- [${w.severity}] ${w.componentName} — ${w.title}`);
  L.push("", "## Affected services across scenarios", "");
  for (const a of r.affectedServices) L.push(`- ${a.label}: worst state ${a.worstState.replace("_", " ")}, affected in ${a.scenarioCount} scenario(s)`);
  L.push("", "## Recommended improvements", "");
  for (const x of r.recommendations) L.push(`${x.rank}. **${x.title}** (${x.priority}) — ${x.expectedBenefit} Complexity ${x.complexity}, operational risk ${x.operationalRisk}, reversibility ${x.reversibility}.`);
  if (r.comparison) {
    const c = r.comparison;
    L.push("", "## Before and after (projected)", "", `Improvements: ${c.improvements.map((i) => i.title).join("; ")}`, "", `- Resilience score: ${c.before.score.overall} → ${c.after.score.overall}`, `- Detected weaknesses: ${c.before.weaknesses.length} → ${c.after.weaknesses.length}`, `- Remaining single points of failure: ${c.before.remainingSpofs.length} → ${c.after.remainingSpofs.length}`, `- Operational risk of the change: ${c.operationalRisk}`, "", "| Scenario | Impacted before | Impacted after | Loss before | Loss after |", "|---|---|---|---|---|");
    for (const s of c.scenarios) L.push(`| ${s.title} | ${s.before.counts.failed + s.before.counts.degraded} | ${s.after.counts.failed + s.after.counts.degraded} | ${money(s.before.impact.estimatedLoss)} | ${money(s.after.impact.estimatedLoss)} |`);
    L.push("", `_${c.notice}_`);
  }
  L.push("", "## Simulation assumptions", "", ...r.assumptions.map((a) => `- ${a}`), "", "## Limitations", "", ...r.limitations.map((a) => `- ${a}`), "");
  return L.join("\n");
}

export function reportToHtml(r: ResilienceReport): string {
  const row = (cells: (string | number)[]) => `<tr>${cells.map((c) => `<td>${esc(String(c))}</td>`).join("")}</tr>`;
  const head = (cells: string[]) => `<tr>${cells.map((c) => `<th>${esc(c)}</th>`).join("")}</tr>`;
  const c = r.comparison;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${esc(r.id)} — ${esc(r.title)}</title>
<style>
body{font:14px/1.6 Georgia,serif;color:#1b1d20;max-width:820px;margin:40px auto;padding:0 24px}
h1{font-size:22px;letter-spacing:.06em;margin:0 0 4px}h2{font-size:16px;border-bottom:1px solid #c9a96e;padding-bottom:4px;margin-top:32px}
.banner{border:1px solid #c9a96e;background:#faf6ec;padding:10px 14px;font:12px/1.5 system-ui,sans-serif;margin:16px 0}
table{border-collapse:collapse;width:100%;font:12px/1.5 system-ui,sans-serif}th,td{border:1px solid #ddd;padding:5px 8px;text-align:left}th{background:#f4f1ea}
.score{font-size:40px;color:#8a6d34;margin:0}.meta{font:12px system-ui,sans-serif;color:#555}
@media print{body{margin:0}}
</style></head><body>
<h1>${esc(r.title)}</h1>
<p class="meta">Assessment ID ${esc(r.id)} · Generated ${esc(formatDateTime(r.generatedAt))}<br>${esc(r.infrastructure.name)} · ${r.infrastructure.nodeCount} components · ${r.infrastructure.edgeCount} dependencies · fingerprint ${esc(r.infrastructure.fingerprint)}</p>
<div class="banner"><strong>Simulated.</strong> All figures come from a deterministic model of a synthetic topology and the assumptions listed below. They are not production measurements and do not predict when an outage will occur.</div>
<h2>Resilience score</h2><p class="score">${r.score.overall}<span style="font-size:16px"> / 100 · ${esc(r.score.rating)}</span></p>
<p class="meta">${esc(r.score.formula)}</p>
<table>${head(["Category", "Weight", "Score", "Main deduction"])}${r.score.categories.map((k) => row([k.label, k.weight, k.score, k.deductions[0]?.reason ?? "—"])).join("")}</table>
<h2>Infrastructure overview</h2><table>${head(["Component", "Type", "Operator"])}${r.infrastructure.services.map((s) => row([s.label, titleCase(s.kind), s.external ? "Third party" : "Internal"])).join("")}</table>
<h2>Scenarios tested</h2><table>${head(["Scenario", "Severity", "Failed", "Degraded", "Isolated", "Estimated loss"])}${r.scenarios.map((s) => row([s.title, s.severity, s.failed, s.degraded, s.isolated, money(s.estimatedLoss)])).join("")}</table>
<h2>Single points of failure</h2>${r.singlePointsOfFailure.length ? `<table>${head(["Component", "Severity", "Finding", "Affected", "Action"])}${r.singlePointsOfFailure.map((w) => row([w.componentName, w.severity, w.title, w.affectedServiceIds.map((i) => name(r, i)).join(", ") || "—", w.recommendedAction])).join("")}</table>` : "<p>None detected.</p>"}
<h2>All detected weaknesses</h2><table>${head(["Component", "Severity", "Weakness"])}${r.weaknesses.map((w) => row([w.componentName, w.severity, w.title])).join("")}</table>
<h2>Affected services</h2><table>${head(["Service", "Worst state", "Scenarios affected"])}${r.affectedServices.map((a) => row([a.label, a.worstState.replace("_", " "), a.scenarioCount])).join("")}</table>
<h2>Recommended improvements</h2><table>${head(["#", "Improvement", "Priority", "Projected score", "Complexity", "Risk", "Reversibility"])}${r.recommendations.map((x) => row([x.rank, x.title, x.priority, `${x.scoreBefore} → ${x.scoreAfter}`, x.complexity, x.operationalRisk, x.reversibility])).join("")}</table>
${c ? `<h2>Before and after (projected)</h2><p>${esc(c.improvements.map((i) => i.title).join("; "))}</p><table>${head(["Metric", "Before", "After"])}${row(["Resilience score", c.before.score.overall, c.after.score.overall])}${row(["Detected weaknesses", c.before.weaknesses.length, c.after.weaknesses.length])}${row(["Single points of failure", c.before.remainingSpofs.length, c.after.remainingSpofs.length])}${row(["Operational risk of change", "—", c.operationalRisk])}</table>
<table style="margin-top:12px">${head(["Scenario", "Impacted before", "Impacted after", "Loss before", "Loss after"])}${c.scenarios.map((s) => row([s.title, s.before.counts.failed + s.before.counts.degraded, s.after.counts.failed + s.after.counts.degraded, money(s.before.impact.estimatedLoss), money(s.after.impact.estimatedLoss)])).join("")}</table><p class="meta">${esc(c.notice)}</p>` : ""}
<h2>Simulation assumptions</h2><ul>${r.assumptions.map((a) => `<li>${esc(a)}</li>`).join("")}</ul>
<h2>Limitations</h2><ul>${r.limitations.map((a) => `<li>${esc(a)}</li>`).join("")}</ul>
<p class="meta">Revenue-at-risk share across scenarios ranges ${pct(0)}–100% depending on the scenario; see table above.</p>
</body></html>`;
}
