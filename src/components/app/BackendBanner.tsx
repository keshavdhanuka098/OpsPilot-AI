import { AlertTriangle, FlaskConical, WifiOff } from "lucide-react";
import { useBackendHealth } from "../../hooks/queries";
import { useProvider } from "../../hooks/useProvider";

/**
 * Honest connection state for the live provider.
 *  - unreachable → red, says the data on screen is the last successful read.
 *  - reachable   → states what the backend is actually monitoring (synthetic telemetry in this build).
 */
export function BackendBanner() {
  const p = useProvider();
  const q = useBackendHealth();
  if (p.kind !== "live") return null;

  if (q.isError) {
    return (
      <div role="alert" className="flex items-start gap-2.5 border-b border-critical/40 bg-critical/10 px-4 py-2 text-[12.5px] text-critical md:px-8">
        <WifiOff size={15} className="mt-0.5 shrink-0" />
        <span>The OpsPilot backend is unreachable. What you see is the last successful read and may be stale. Actions are disabled until it answers; retrying automatically.</span>
      </div>
    );
  }
  const h = q.data?.data;
  if (!h) return null;
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-line bg-deep px-4 py-1.5 text-[11.5px] text-mute md:px-8" role="status">
      {h.telemetryMode === "synthetic" && <span className="inline-flex items-center gap-1.5 text-gold"><FlaskConical size={13} /> Synthetic telemetry · simulated actions only</span>}
      {h.notice && <span className="min-w-0 truncate">{h.notice}</span>}
      {h.authMode === "dev" && <span>Auth: dev (unauthenticated)</span>}
      {h.approvalBackend && <span>Approvals: {h.approvalBackend}</span>}
      {h.auditChainOk === false && <span className="inline-flex items-center gap-1.5 text-critical"><AlertTriangle size={13} /> Audit chain verification FAILED</span>}
    </div>
  );
}
