import { Download } from "lucide-react";
import { useActiveIncidentId, useIncidentReport } from "../../hooks/queries";
import { useProvider } from "../../hooks/useProvider";
import { download, pct } from "../../lib/utils";
import { ApiError } from "../../services/errors";
import type { IncidentReport } from "../../types";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Skeleton } from "../ui/skeleton";
import { EmptyState, KV, Panel, StateBadge } from "./common";
import { IncidentSwitcherBar } from "./IncidentSwitcher";

const clock = (ts: number) => new Date(ts).toISOString().slice(11, 19);

function EvidenceList({ title, items, tone }: { title: string; items: { title: string; detail: string }[]; tone: string }) {
  return (
    <div>
      <h4 className={`font-mono text-[10.5px] uppercase tracking-label ${tone}`}>{title} ({items.length})</h4>
      {items.length === 0 ? <p className="mt-2 text-[12.5px] text-mute">None recorded.</p> : (
        <ul className="mt-2 space-y-2">{items.map((e) => <li key={e.title + e.detail} className="text-[12.5px] leading-snug text-ivory">{e.title}<span className="block text-mute">{e.detail}</span></li>)}</ul>
      )}
    </div>
  );
}

function Body({ r }: { r: IncidentReport }) {
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone="neutral">{r.mode}</Badge>
        <Badge tone={r.outcome === "completed" ? "success" : r.outcome === "abstained" ? "warning" : "gold"}>{r.outcome.replace(/_/g, " ")}</Badge>
        <span className="font-mono text-[11px] text-mute">generated {new Date(r.generatedAt).toISOString().slice(0, 19).replace("T", " ")} UTC</span>
        <Button size="sm" variant="outline" className="ml-auto" onClick={() => download(`opspilot-${r.incidentId}-report.json`, JSON.stringify(r, null, 2), "application/json")}><Download size={13} /> JSON</Button>
      </div>

      <p className="text-[14.5px] leading-relaxed text-ivory">{r.executiveSummary}</p>

      <dl className="grid gap-5 rounded-lg border border-line bg-deep p-4 sm:grid-cols-4">
        <KV label="Root-cause confidence">{r.rootCause.abstained ? "Abstained" : pct(r.rootCause.confidence)} <span className="text-mute">/ threshold {pct(r.rootCause.threshold)}</span></KV>
        <KV label="Blast radius">{r.blastRadius.pct}% of estate</KV>
        <KV label="Business impact">{r.businessImpact.level} <span className="text-mute">({r.businessImpact.score})</span></KV>
        <KV label="Verification">{r.verification ? (r.verification.passed ? "Passed" : "Not passed") : r.execution ? (r.execution.status === "rolled_back" ? "Rolled back" : r.execution.status === "failed" ? "Failed" : "In progress") : "No execution"}</KV>
      </dl>

      <div>
        <h3 className="font-mono text-[10.5px] uppercase tracking-label text-gold">Root cause</h3>
        <p className="mt-2 text-[14px] text-ivory">{r.rootCause.statement ?? "No root cause identified: the system abstained."}</p>
        <p className="mt-1 text-[12.5px] leading-relaxed text-mute">{r.rootCause.explanation}</p>
      </div>

      <div className="grid gap-5 md:grid-cols-3">
        <EvidenceList title="Supporting" items={r.evidence.supporting} tone="text-success" />
        <EvidenceList title="Contradicting" items={r.evidence.contradicting} tone="text-warning" />
        <EvidenceList title="Missing" items={r.evidence.missing} tone="text-critical" />
      </div>

      <div>
        <h3 className="font-mono text-[10.5px] uppercase tracking-label text-gold">Affected services</h3>
        <ul className="mt-2 flex flex-wrap gap-2">{r.affectedServices.map((s) => <li key={s.id} className="flex items-center gap-2 rounded-md border border-line px-2.5 py-1.5 text-[12.5px] text-ivory">{s.name}<StateBadge state={s.state} /></li>)}</ul>
      </div>

      {r.recommendationRationale && (
        <div>
          <h3 className="font-mono text-[10.5px] uppercase tracking-label text-gold">Recommendation</h3>
          <p className="mt-2 text-[13px] leading-relaxed text-ivory">{r.recommendationRationale}</p>
        </div>
      )}

      {r.approvals.length > 0 && (
        <div>
          <h3 className="font-mono text-[10.5px] uppercase tracking-label text-gold">Approvals</h3>
          <ul className="mt-2 space-y-1 text-[13px] text-ivory">{r.approvals.map((a) => <li key={a.id}>{a.id} · {a.status}{a.decidedBy ? ` by ${a.decidedBy}` : ""} · requested by {a.requestedBy ?? "agent"}</li>)}</ul>
        </div>
      )}

      {r.verification && (
        <p className="text-[13px] text-ivory">{r.verification.summary} <span className="text-mute">Measured from {r.verification.source}.</span></p>
      )}

      <div>
        <h3 className="font-mono text-[10.5px] uppercase tracking-label text-gold">Timeline</h3>
        <ol className="mt-2 max-h-[300px] space-y-1.5 overflow-y-auto pr-1 font-mono text-[11.5px]">
          {r.timeline.map((t, i) => <li key={i} className="flex gap-3 text-mute"><span className="shrink-0">{clock(t.ts)}</span><span className="w-[88px] shrink-0 text-gold">{t.source}</span><span className="min-w-0 text-ivory">{t.message}</span></li>)}
        </ol>
      </div>

      <div className="grid gap-5 md:grid-cols-2">
        <div>
          <h3 className="font-mono text-[10.5px] uppercase tracking-label text-gold">Lessons</h3>
          <ul className="mt-2 list-disc space-y-1.5 pl-5 text-[13px] text-ivory">{r.lessons.map((l) => <li key={l}>{l}</li>)}</ul>
        </div>
        <div>
          <h3 className="font-mono text-[10.5px] uppercase tracking-label text-gold">Similar past incidents</h3>
          {r.similarIncidents.length === 0 ? <p className="mt-2 text-[12.5px] text-mute">None.</p> : (
            <ul className="mt-2 space-y-1.5 text-[13px] text-ivory">{r.similarIncidents.map((s) => <li key={s.id}>{s.id} · {s.title} <span className="text-mute">({s.outcome})</span></li>)}</ul>
          )}
          <p className="mt-2 text-[11.5px] text-mute">{r.similarIncidents[0]?.note ?? "Historical outcomes are context, never proof that an action is safe."}</p>
        </div>
      </div>

      <div className="rounded-md border border-line bg-deep p-3">
        <h3 className="font-mono text-[10.5px] uppercase tracking-label text-gold">Provenance</h3>
        <ul className="mt-2 list-disc space-y-1 pl-5 text-[12px] leading-relaxed text-mute">{r.provenance.map((p) => <li key={p}>{p}</li>)}</ul>
      </div>
    </div>
  );
}

/** Structured per-incident report. Only the backend produces these; the demo provider says so instead of faking one. */
export function IncidentReportPanel() {
  const p = useProvider();
  const { id } = useActiveIncidentId();
  const q = useIncidentReport(id);
  return (
    <Panel className="mb-5" title="Incident report" subtitle={id ? `Structured report for ${id}` : "Select an incident"} actions={<IncidentSwitcherBar />}>
      {p.kind !== "live" ? (
        <EmptyState title="Incident reports need the backend" body="The demo provider does not generate structured incident reports. Connect a backend (VITE_API_BASE_URL) to see them." className="py-8" />
      ) : !id ? (
        <EmptyState title="No incident yet" body="Simulate an incident to generate a report." className="py-8" />
      ) : q.isLoading ? (
        <Skeleton className="h-48" />
      ) : q.isError ? (
        <EmptyState title="Report unavailable" body={q.error instanceof ApiError ? q.error.message : "The report could not be loaded."} className="py-8" />
      ) : q.data ? (
        <Body r={q.data.data} />
      ) : null}
    </Panel>
  );
}
