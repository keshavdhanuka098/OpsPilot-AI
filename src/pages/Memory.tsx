import { Search } from "lucide-react";
import { useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { EmptyState, KV, PageHeader, Panel, QueryBoundary, SeverityBadge } from "../components/app/common";
import { Badge, type Tone } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../components/ui/select";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "../components/ui/sheet";
import { Skeleton } from "../components/ui/skeleton";
import { useMemoryRecords, useSimilar } from "../hooks/queries";
import { fmtDateTime, pct } from "../lib/utils";
import type { MemoryRecord } from "../types";

const OUTCOME: Record<MemoryRecord["outcome"], { label: string; tone: Tone }> = {
  resolved: { label: "Resolved", tone: "success" },
  partial: { label: "Partial", tone: "warning" },
  rolled_back: { label: "Rolled back", tone: "warning" },
  abstained: { label: "AI abstained", tone: "info" },
  escalated: { label: "Escalated", tone: "gold" },
};

function Details({ rec, onClose, onOpen }: { rec: MemoryRecord | undefined; onClose: () => void; onOpen: (id: string) => void }) {
  const sim = useSimilar(rec?.id ?? null);
  return (
    <Sheet open={!!rec} onOpenChange={(o) => !o && onClose()}>
      <SheetContent width="max-w-xl" aria-describedby={undefined}>
        {rec && (
          <div className="flex h-full flex-col overflow-y-auto p-6">
            <p className="eyebrow">{rec.id}</p>
            <SheetTitle className="mt-3 pr-8">{rec.title}</SheetTitle>
            <SheetDescription className="mt-1 text-[13px] text-mute">{fmtDateTime(rec.occurredAt)}</SheetDescription>
            <div className="mt-4 flex flex-wrap gap-2"><SeverityBadge severity={rec.severity} /><Badge tone={OUTCOME[rec.outcome].tone}>{OUTCOME[rec.outcome].label}</Badge>{rec.source && <Badge tone="neutral">{rec.source === "seed" ? "Synthetic seed record" : "Recorded by this backend"}</Badge>}</div>
            <p className="mt-3 text-[12px] text-mute">Historical outcomes are context, never proof that an action is safe now.</p>
            <p className="mt-5 text-[14px] leading-relaxed text-ivory">{rec.summary}</p>
            <dl className="mt-5 grid gap-4 rounded-lg border border-line bg-deep p-4 sm:grid-cols-2">
              <KV label="Root cause">{rec.rootCause}</KV>
              <KV label="Recovery action">{rec.recoveryAction}</KV>
              <KV label="Resolution time">{rec.resolutionMin == null ? "Not resolved by agents" : `${rec.resolutionMin} min`}</KV>
              <KV label="Affected services"><span className="flex flex-wrap gap-1.5">{rec.affectedServices.map((s) => <Badge key={s}>{s}</Badge>)}</span></KV>
            </dl>
            <h3 className="mt-6 font-mono text-[10.5px] uppercase tracking-label text-gold">Lessons</h3>
            <ul className="mt-2 list-disc space-y-1.5 pl-5 text-[13px] text-ivory">{rec.lessons.map((l) => <li key={l}>{l}</li>)}</ul>
            <h3 className="mt-6 font-mono text-[10.5px] uppercase tracking-label text-gold">Similar incidents</h3>
            {sim.isPending && <Skeleton className="mt-3 h-24" />}
            {sim.isError && <p className="mt-2 text-[13px] text-critical">Could not load similar incidents.</p>}
            {sim.data && sim.data.data.length === 0 && <p className="mt-2 text-[13px] text-mute">Nothing similar enough was found.</p>}
            <ul className="mt-3 space-y-2">
              {sim.data?.data.map((s) => (
                <li key={s.record.id}>
                  <button onClick={() => onOpen(s.record.id)} className="w-full rounded-lg border border-line p-3 text-left transition-colors hover:border-gold/40">
                    <div className="flex items-center justify-between gap-3"><span className="text-[13.5px] text-ivory"><span className="mr-2 font-mono text-[11px] text-gold">{s.record.id}</span>{s.record.title}</span><span className="shrink-0 font-mono text-[12px] text-gold-pale">{pct(s.similarity)}</span></div>
                    <p className="mt-1 text-[11.5px] text-mute">{s.reasons.join(" · ")}</p>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}

function Body({ records }: { records: MemoryRecord[] }) {
  const [params, setParams] = useSearchParams();
  const [q, setQ] = useState("");
  const [sev, setSev] = useState("all");
  const [out, setOut] = useState("all");
  const [svc, setSvc] = useState("all");
  const openId = params.get("record");
  const setOpen = (id: string | null) => { const p = new URLSearchParams(params); if (id) p.set("record", id); else p.delete("record"); setParams(p, { replace: true }); };

  const services = useMemo(() => [...new Set(records.flatMap((r) => r.affectedServices))].sort(), [records]);
  const rows = useMemo(() => {
    const t = q.trim().toLowerCase();
    return records.filter((r) =>
      (sev === "all" || r.severity === sev) && (out === "all" || r.outcome === out) && (svc === "all" || r.affectedServices.includes(svc as never)) &&
      (!t || `${r.id} ${r.title} ${r.rootCause} ${r.recoveryAction} ${r.tags.join(" ")}`.toLowerCase().includes(t)),
    );
  }, [records, q, sev, out, svc]);
  const filtered = q || sev !== "all" || out !== "all" || svc !== "all";

  const sel = (label: string, v: string, set: (v: string) => void, opts: [string, string][]) => (
    <Select value={v} onValueChange={set}>
      <SelectTrigger aria-label={label} className="w-full sm:w-[170px]"><SelectValue /></SelectTrigger>
      <SelectContent>{[["all", `All ${label.toLowerCase()}`] as [string, string], ...opts].map(([k, l]) => <SelectItem key={k} value={k}>{l}</SelectItem>)}</SelectContent>
    </Select>
  );

  return (
    <>
      <div className="mb-5 flex flex-col gap-3 lg:flex-row">
        <div className="relative flex-1">
          <Search size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-mute" />
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search by ID, root cause, action or tag" aria-label="Search incident memory" className="pl-9" />
        </div>
        <div className="flex flex-wrap gap-3">
          {sel("Severities", sev, setSev, [["critical", "Critical"], ["high", "High"], ["medium", "Medium"], ["low", "Low"]])}
          {sel("Outcomes", out, setOut, Object.entries(OUTCOME).map(([k, v]) => [k, v.label] as [string, string]))}
          {sel("Services", svc, setSvc, services.map((s) => [s, s] as [string, string]))}
          {filtered && <Button variant="ghost" onClick={() => { setQ(""); setSev("all"); setOut("all"); setSvc("all"); }}>Clear</Button>}
        </div>
      </div>
      <Panel bodyClassName="p-0" title={`${rows.length} of ${records.length} incidents`}>
        {rows.length === 0 ? (
          <EmptyState title="No matching incidents" body="Try a different search term or clear the filters." action={<Button variant="outline" onClick={() => { setQ(""); setSev("all"); setOut("all"); setSvc("all"); }}>Clear filters</Button>} />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[920px] text-left text-[13px]">
              <thead className="font-mono text-[10px] uppercase tracking-label text-mute">
                <tr className="border-b border-line"><th className="px-5 py-3 font-normal">Incident</th><th className="px-3 font-normal">Root cause</th><th className="px-3 font-normal">Severity</th><th className="px-3 font-normal">Services</th><th className="px-3 font-normal">Recovery action</th><th className="px-3 text-right font-normal">Time</th><th className="px-5 font-normal">Outcome</th></tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id} tabIndex={0} onClick={() => setOpen(r.id)} onKeyDown={(e) => e.key === "Enter" && setOpen(r.id)} className="cursor-pointer border-b border-line/60 transition-colors last:border-0 hover:bg-ivory/[0.03] focus-visible:bg-ivory/[0.05]">
                    <td className="px-5 py-3.5"><span className="font-mono text-[11px] text-gold">{r.id}</span><span className="block max-w-[240px] truncate text-ivory">{r.title}</span></td>
                    <td className="max-w-[220px] px-3 text-mute"><span className="line-clamp-2">{r.rootCause}</span></td>
                    <td className="px-3"><SeverityBadge severity={r.severity} /></td>
                    <td className="px-3 text-mute">{r.affectedServices.length} services</td>
                    <td className="max-w-[220px] px-3 text-mute"><span className="line-clamp-2">{r.recoveryAction}</span></td>
                    <td className="px-3 text-right font-mono text-[12px] text-ivory">{r.resolutionMin == null ? "—" : `${r.resolutionMin}m`}</td>
                    <td className="px-5"><Badge tone={OUTCOME[r.outcome].tone}>{OUTCOME[r.outcome].label}</Badge></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
      <Details rec={records.find((r) => r.id === openId)} onClose={() => setOpen(null)} onOpen={setOpen} />
    </>
  );
}

export function Memory() {
  const q = useMemoryRecords();
  return (
    <>
      <PageHeader eyebrow="Incident Memory" title="What the estate has learned" subtitle="Searchable history of root causes, actions and outcomes. The agents retrieve similar incidents from here when planning recovery." source={q.data?.source} />
      <QueryBoundary query={q} skeleton={<Skeleton className="h-[480px]" />}>{(r) => <Body records={r} />}</QueryBoundary>
    </>
  );
}
