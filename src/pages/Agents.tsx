import { AlertTriangle, Clock, RotateCw, Wrench } from "lucide-react";
import { useState } from "react";
import { IncidentSwitcherBar } from "../components/app/IncidentSwitcher";
import { SimulateIncidentButton } from "../components/app/SimulateIncident";
import { AgentStatusBadge, EmptyState, KV, PageHeader, Panel, QueryBoundary } from "../components/app/common";
import { Badge } from "../components/ui/badge";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "../components/ui/sheet";
import { Skeleton } from "../components/ui/skeleton";
import { useActiveIncidentId, useWorkflow } from "../hooks/queries";
import { useIncidentStream } from "../hooks/useIncidentStream";
import { AGENT_STATUS_META } from "../lib/status";
import { cn, fmtDuration, fmtTime } from "../lib/utils";
import type { AgentId, AgentRun, AgentWorkflow } from "../types";

const ORDER: AgentId[] = ["sentinel", "dependency", "root-cause", "confidence", "strategist", "simulation", "execution", "reporter"];

function Trace({ run, onClose }: { run: AgentRun | undefined; onClose: () => void }) {
  const events = run
    ? [
        ...run.trace.map((t) => ({ at: t.at, kind: t.kind as string, text: t.message })),
        ...run.toolsCalled.map((t) => ({ at: t.at, kind: t.status === "ok" ? "tool" : "error", text: `${t.name}(${t.args}) → ${t.result} · ${t.durationMs} ms` })),
      ].sort((a, b) => a.at - b.at)
    : [];
  return (
    <Sheet open={!!run} onOpenChange={(o) => !o && onClose()}>
      <SheetContent width="max-w-xl" aria-describedby={undefined}>
        {run && (
          <div className="flex h-full flex-col overflow-y-auto p-6">
            <p className="eyebrow">Execution trace</p>
            <SheetTitle className="mt-3 pr-8">{run.name}</SheetTitle>
            <SheetDescription className="mt-1 text-[13px] text-mute">{run.role}</SheetDescription>
            <div className="mt-4 flex flex-wrap items-center gap-2">
              <AgentStatusBadge status={run.status} />
              {run.retryCount > 0 && <Badge tone="warning"><RotateCw size={10} /> {run.retryCount} retries</Badge>}
            </div>
            <dl className="mt-5 grid grid-cols-2 gap-4 rounded-lg border border-line bg-deep p-4">
              <KV label="Started">{run.startedAt ? fmtTime(run.startedAt) : "—"}</KV>
              <KV label="Completed">{run.completedAt ? fmtTime(run.completedAt) : "—"}</KV>
            </dl>
            <h3 className="mt-6 font-mono text-[10.5px] uppercase tracking-label text-gold">Task</h3>
            <p className="mt-2 text-[13.5px] text-ivory">{run.task}</p>
            <h3 className="mt-6 font-mono text-[10.5px] uppercase tracking-label text-gold">Input</h3>
            <pre className="mt-2 overflow-x-auto whitespace-pre-wrap break-words rounded-lg border border-line bg-deep p-3 font-mono text-[11.5px] text-ivory">{run.input}</pre>
            <h3 className="mt-6 font-mono text-[10.5px] uppercase tracking-label text-gold">Output</h3>
            <pre className="mt-2 overflow-x-auto whitespace-pre-wrap break-words rounded-lg border border-line bg-deep p-3 font-mono text-[11.5px] text-ivory">{run.output}</pre>
            {run.errors.length > 0 && (
              <>
                <h3 className="mt-6 font-mono text-[10.5px] uppercase tracking-label text-critical">Errors</h3>
                <ul className="mt-2 space-y-2">
                  {run.errors.map((e, i) => (
                    <li key={i} className="rounded-lg border border-critical/30 bg-critical/5 p-3 text-[12.5px] text-ivory">
                      <span className="font-mono text-[10.5px] text-mute">{fmtTime(e.at)} · {e.recovered ? "recovered" : "not recovered"}</span>
                      <br />{e.message}
                    </li>
                  ))}
                </ul>
              </>
            )}
            <h3 className="mt-6 font-mono text-[10.5px] uppercase tracking-label text-gold">Tools called ({run.toolsCalled.length})</h3>
            {run.toolsCalled.length === 0 ? <p className="mt-2 text-[13px] text-mute">No tools called.</p> : (
              <ul className="mt-2 space-y-2">
                {run.toolsCalled.map((t) => (
                  <li key={t.id} className="rounded-lg border border-line p-3 text-[12.5px]">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-ivory">{t.name}</span>
                      <Badge tone={t.status === "ok" ? "success" : t.status === "retrying" ? "warning" : "critical"}>{t.status}</Badge>
                    </div>
                    <p className="mt-1 break-words font-mono text-[11px] text-mute">{t.args}</p>
                    <p className="mt-1 text-ivory">{t.result}</p>
                  </li>
                ))}
              </ul>
            )}
            <h3 className="mt-6 font-mono text-[10.5px] uppercase tracking-label text-gold">Timeline</h3>
            {events.length === 0 ? <p className="mt-2 text-[13px] text-mute">{run.status === "idle" || run.status === "queued" ? "Nothing has run yet." : "No events recorded."}</p> : (
              <ol className="mt-2">
                {events.map((e, i) => (
                  <li key={i} className="flex gap-3 border-b border-line/50 py-2 text-[12.5px] last:border-0">
                    <span className="w-16 shrink-0 font-mono text-[10.5px] text-mute">{fmtTime(e.at)}</span>
                    <span className={cn("break-words", e.kind === "error" ? "text-critical" : e.kind === "decision" ? "text-gold-pale" : "text-ivory")}>{e.text}</span>
                  </li>
                ))}
              </ol>
            )}
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}

function Body({ w }: { w: AgentWorkflow }) {
  const [open, setOpen] = useState<AgentId | null>(null);
  const runs = ORDER.map((id) => w.runs.find((r) => r.agentId === id)!).filter(Boolean);
  const counts = runs.reduce<Record<string, number>>((a, r) => ((a[r.status] = (a[r.status] ?? 0) + 1), a), {});
  return (
    <>
      <p className="mb-4 rounded-md border border-line bg-deep px-4 py-2.5 font-mono text-[10.5px] uppercase tracking-label text-mute">Engine: <span className="normal-case tracking-normal text-ivory">{w.engine}</span></p>
      <ul className="mb-6 flex flex-wrap gap-2" aria-label="Status summary">
        {(Object.keys(AGENT_STATUS_META) as (keyof typeof AGENT_STATUS_META)[]).map((s) => (
          <li key={s}><Badge tone={AGENT_STATUS_META[s].tone}>{AGENT_STATUS_META[s].label} · {counts[s] ?? 0}</Badge></li>
        ))}
      </ul>

      <Panel title="Orchestration pipeline" subtitle="Agents run left to right; gated agents wait for evidence or human approval" className="mb-6">
        <ol className="flex gap-2 overflow-x-auto pb-2">
          {runs.map((r, i) => (
            <li key={r.agentId} className="flex items-center gap-2">
              <button onClick={() => setOpen(r.agentId)} aria-label={`${r.name}: ${AGENT_STATUS_META[r.status].label}`} className={cn("flex w-[132px] shrink-0 flex-col gap-2 rounded-lg border bg-deep p-3 text-left transition-colors hover:border-gold/50", r.status === "running" ? "border-gold" : r.status === "failed" ? "border-critical/50" : r.status === "awaiting_approval" ? "border-warning/50" : "border-line")}>
                <span className="font-mono text-[10px] text-mute">{String(i + 1).padStart(2, "0")}</span>
                <span className="text-[12px] leading-tight text-ivory">{r.name.replace(" Agent", "")}</span>
                <AgentStatusBadge status={r.status} />
              </button>
              {i < runs.length - 1 && <span aria-hidden="true" className="text-gold/50">→</span>}
            </li>
          ))}
        </ol>
      </Panel>

      <div className="grid gap-4 md:grid-cols-2 2xl:grid-cols-4">
        {runs.map((r) => (
          <button key={r.agentId} onClick={() => setOpen(r.agentId)} className={cn("panel group flex flex-col p-5 text-left transition-all duration-300 hover:-translate-y-0.5 hover:border-gold/40", r.status === "failed" && "border-critical/40")}>
            <div className="flex items-start justify-between gap-2">
              <h3 className="text-[14.5px] font-medium leading-snug text-ivory">{r.name}</h3>
              <AgentStatusBadge status={r.status} />
            </div>
            <p className="mt-2 line-clamp-2 min-h-[36px] text-[12.5px] leading-snug text-mute">{r.task}</p>
            <dl className="mt-4 grid grid-cols-2 gap-x-3 gap-y-3 border-t border-line/70 pt-4 font-mono text-[11px]">
              <div><dt className="text-[9.5px] uppercase tracking-label text-mute">Started</dt><dd className="mt-1 text-ivory">{r.startedAt ? fmtTime(r.startedAt) : "—"}</dd></div>
              <div><dt className="text-[9.5px] uppercase tracking-label text-mute">Completed</dt><dd className="mt-1 text-ivory">{r.completedAt ? fmtTime(r.completedAt) : "—"}</dd></div>
              <div><dt className="text-[9.5px] uppercase tracking-label text-mute">Tools</dt><dd className="mt-1 flex items-center gap-1 text-ivory"><Wrench size={11} />{r.toolsCalled.length}</dd></div>
              <div><dt className="text-[9.5px] uppercase tracking-label text-mute">Retries</dt><dd className={cn("mt-1 flex items-center gap-1", r.retryCount ? "text-warning" : "text-ivory")}><RotateCw size={11} />{r.retryCount}</dd></div>
            </dl>
            {r.errors.length > 0 && <p className="mt-3 flex items-start gap-2 text-[12px] leading-snug text-critical"><AlertTriangle size={13} className="mt-0.5 shrink-0" /><span className="line-clamp-2">{r.errors[r.errors.length - 1]!.message}</span></p>}
            <p className="mt-3 line-clamp-3 border-t border-line/70 pt-3 text-[12px] leading-snug text-mute"><span className="text-ivory">Output: </span>{r.output}</p>
            {r.startedAt && r.completedAt && <p className="mt-2 flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-label text-mute"><Clock size={10} />{fmtDuration(r.completedAt - r.startedAt)}</p>}
            <span className="mt-4 font-mono text-[10.5px] uppercase tracking-label text-gold opacity-70 transition-opacity group-hover:opacity-100">Open execution trace →</span>
          </button>
        ))}
      </div>
      <Trace run={runs.find((r) => r.agentId === open)} onClose={() => setOpen(null)} />
    </>
  );
}

export function Agents() {
  const { id, incidents, ready } = useActiveIncidentId();
  const q = useWorkflow(id);
  const stream = useIncidentStream(id);
  return (
    <>
      <PageHeader
        eyebrow="Agent Control Room"
        title="Orchestration, in the open"
        subtitle={`Every agent's status, tools, inputs and outputs for the selected incident. ${stream === "open" ? "Streaming over WebSocket." : stream === "demo" ? "Demo workflow engine: derived from the simulated scenario, not a live agent run." : ""}`}
        source={q.data?.source}
        actions={<IncidentSwitcherBar />}
      />
      {ready && incidents.length === 0 ? (
        <div className="panel"><EmptyState title="No workflow to show" body="Agents run when an incident is opened. Simulate one to watch the pipeline." action={<SimulateIncidentButton />} /></div>
      ) : (
        <QueryBoundary query={q} skeleton={<div className="grid gap-4 md:grid-cols-2 2xl:grid-cols-4">{Array.from({ length: 8 }).map((_, i) => <Skeleton key={i} className="h-64" />)}</div>}>
          {(w) => <Body w={w} />}
        </QueryBoundary>
      )}
    </>
  );
}
