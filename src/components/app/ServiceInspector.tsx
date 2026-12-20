import { ArrowRight, ExternalLink } from "lucide-react";
import { Link } from "react-router-dom";
import { STATE_META } from "../../lib/status";
import { fmtAgo, num } from "../../lib/utils";
import type { DependencyGraph, NodeState, ServiceId } from "../../types";
import { Button } from "../ui/button";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "../ui/sheet";
import { KV, StateBadge } from "./common";

/** Context-sensitive inspector for one service. */
export function ServiceInspector({
  graph,
  serviceId,
  states,
  onClose,
  onSelect,
  hideOpenLink,
}: {
  graph: DependencyGraph | undefined;
  serviceId: ServiceId | null;
  states?: Partial<Record<ServiceId, NodeState>>;
  onClose: () => void;
  onSelect?: (id: ServiceId) => void;
  hideOpenLink?: boolean;
}) {
  const svc = graph?.services.find((s) => s.id === serviceId);
  const state = svc ? (states?.[svc.id] ?? svc.state) : "unknown";
  const ups = graph?.edges.filter((e) => e.to === serviceId) ?? [];
  const downs = graph?.edges.filter((e) => e.from === serviceId) ?? [];
  const name = (id: ServiceId) => graph?.services.find((s) => s.id === id)?.name ?? id;
  const isRoot = graph?.rootCauseId === serviceId;

  return (
    <Sheet open={!!svc} onOpenChange={(o) => !o && onClose()}>
      <SheetContent aria-describedby={undefined}>
        {svc && (
          <div className="flex h-full flex-col overflow-y-auto p-6">
            <p className="eyebrow">Service inspector</p>
            <SheetTitle className="mt-3 pr-8">{svc.name}</SheetTitle>
            <SheetDescription className="mt-1 text-[13px] text-mute">
              {svc.kind} · owned by {svc.owner}
            </SheetDescription>
            <div className="mt-4 flex flex-wrap gap-2">
              <StateBadge state={state} />
              {isRoot && <span className="rounded-full border border-gold/50 bg-gold/10 px-2.5 py-0.5 font-mono text-[10px] uppercase tracking-label text-gold">Root cause</span>}
              {graph?.affectedIds.includes(svc.id) && !isRoot && <span className="rounded-full border border-critical/40 bg-critical/10 px-2.5 py-0.5 font-mono text-[10px] uppercase tracking-label text-critical">Affected</span>}
            </div>
            <dl className="mt-6 grid grid-cols-3 gap-4 rounded-lg border border-line bg-deep p-4">
              <KV label="Latency">{num(svc.metrics.latencyMs, " ms")}</KV>
              <KV label="Errors">{num(svc.metrics.errorRate, "%", 1)}</KV>
              <KV label="Utilisation">{num(svc.metrics.utilization, "%")}</KV>
            </dl>
            {state === "unknown" && (
              <p className="mt-4 rounded-lg border border-line bg-elevated p-3 text-[13px] leading-relaxed text-mute">
                No usable telemetry. OpsPilot does not guess a health state for this service.
              </p>
            )}
            {svc.note && <p className="mt-4 text-[13.5px] leading-relaxed text-ivory">{svc.note}</p>}
            <p className="mt-4 font-mono text-[10.5px] uppercase tracking-label text-mute">
              Last telemetry {svc.lastTelemetryAt ? fmtAgo(svc.lastTelemetryAt) : "never"}
            </p>

            {[["Depends on (upstream)", ups.map((e) => ({ id: e.from, label: e.label }))], ["Impacts (downstream)", downs.map((e) => ({ id: e.to, label: e.label }))]].map(([title, items]) => (
              <div key={title as string} className="mt-7">
                <h3 className="font-mono text-[10.5px] uppercase tracking-label text-gold">{title as string}</h3>
                <ul className="mt-3 space-y-2">
                  {(items as { id: ServiceId; label: string }[]).length === 0 && <li className="text-[13px] text-mute">None</li>}
                  {(items as { id: ServiceId; label: string }[]).map((x) => {
                    const cur = graph?.services.find((s) => s.id === x.id);
                    const st = cur ? (states?.[cur.id] ?? cur.state) : "unknown";
                    return (
                      <li key={x.id + x.label}>
                        <button
                          onClick={() => onSelect?.(x.id)}
                          disabled={!onSelect}
                          className="flex w-full items-center justify-between gap-3 rounded-md border border-line px-3 py-2.5 text-left transition-colors enabled:hover:border-gold/40"
                        >
                          <span className="flex items-center gap-2.5 text-[13.5px] text-ivory">
                            <span className="h-2 w-2 rounded-full" style={{ background: STATE_META[st].hex }} />
                            {name(x.id)}
                          </span>
                          <span className="text-[11.5px] text-mute">{x.label}</span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </div>
            ))}

            <div className="mt-auto flex flex-wrap gap-3 pt-8">
              {!hideOpenLink && (
                <Button variant="gold" asChild>
                  <Link to={`/dependencies?service=${svc.id}`}>
                    Open in Dependency Intelligence <ArrowRight size={13} />
                  </Link>
                </Button>
              )}
              {graph?.incidentId && (
                <Button variant="outline" asChild>
                  <Link to={`/incidents/${graph.incidentId}`}>
                    Investigation <ExternalLink size={13} />
                  </Link>
                </Button>
              )}
            </div>
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}
