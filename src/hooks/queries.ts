import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ops } from "../services/ops";
import { ApiError, NotConnectedError, isAbort } from "../services/errors";
import { useAppStore } from "../stores/appStore";
import { errorMessage } from "../services/errors";
import type { DateRange, PredWeights } from "../types";
import { useProvider } from "./useProvider";

// Retry once, but never for "not connected", 4xx answers (they will not change) or caller cancellation.
const retry = (count: number, err: unknown) => {
  if (err instanceof NotConnectedError || isAbort(err)) return false;
  if (err instanceof ApiError && err.status >= 400 && err.status < 500) return false;
  return count < 1;
};

export function useDashboard() {
  const p = useProvider();
  return useQuery({
    queryKey: ["dashboard", p.key],
    queryFn: ({ signal }) => ops.getDashboard(signal),
    refetchInterval: 4000,
    retry,
  });
}

/** Resolves which incident the workspace is looking at: explicit > remembered > most recent open > most recent. */
export function useActiveIncidentId(explicit?: string) {
  const { data } = useDashboard();
  const stored = useAppStore((s) => s.activeIncidentId);
  const incidents = data?.data.incidents ?? [];
  const valid = (id: string | null | undefined) => (id && incidents.some((i) => i.id === id) ? id : null);
  const fallback = incidents.find((i) => i.status !== "resolved")?.id ?? incidents[0]?.id ?? null;
  // An explicit id (from the URL) is trusted: a just-created incident may not be in the cached list yet.
  return { id: explicit ?? valid(stored) ?? fallback, incidents, ready: !!data };
}

export function useIncident(id: string | null) {
  const p = useProvider();
  return useQuery({
    queryKey: ["incident", p.key, id],
    queryFn: ({ signal }) => ops.getIncident(id!, signal),
    enabled: !!id,
    refetchInterval: 2000,
    retry,
  });
}

export function useEvidence(id: string | null) {
  const p = useProvider();
  return useQuery({
    queryKey: ["evidence", p.key, id],
    queryFn: ({ signal }) => ops.getEvidence(id!, signal),
    enabled: !!id,
    refetchInterval: 3000,
    retry,
  });
}

export function useWorkflow(id: string | null) {
  const p = useProvider();
  return useQuery({
    queryKey: ["workflow", p.key, id],
    queryFn: ({ signal }) => ops.getWorkflow(id!, signal),
    enabled: !!id,
    refetchInterval: 1500,
    retry,
  });
}

export function useDependencies(incidentId: string | null) {
  const p = useProvider();
  return useQuery({
    queryKey: ["dependencies", p.key, incidentId],
    queryFn: ({ signal }) => ops.getDependencies(incidentId ?? undefined, signal),
    refetchInterval: 2000,
    retry,
  });
}

export function useMemoryRecords() {
  const p = useProvider();
  return useQuery({ queryKey: ["memory", p.key], queryFn: ({ signal }) => ops.listMemory(signal), retry });
}

export function useSimilar(id: string | null) {
  const p = useProvider();
  return useQuery({ queryKey: ["similar", p.key, id], queryFn: ({ signal }) => ops.getSimilar(id!, signal), enabled: !!id, retry });
}

export function useReport(range: DateRange) {
  const p = useProvider();
  return useQuery({
    queryKey: ["report", p.key, range.from, range.to],
    queryFn: ({ signal }) => ops.getReport("operations", range, signal),
    retry,
  });
}

export function useIncidentReport(id: string | null) {
  const p = useProvider();
  return useQuery({
    queryKey: ["incident-report", p.key, id],
    queryFn: ({ signal }) => ops.getIncidentReport(id!, signal),
    enabled: !!id && p.kind === "live",
    retry,
  });
}

export function useAudit(id: string | null) {
  const p = useProvider();
  return useQuery({
    queryKey: ["audit", p.key, id],
    queryFn: ({ signal }) => ops.getAudit(id!, signal),
    enabled: !!id && p.kind === "live",
    retry,
  });
}

/** Backend health, polled slowly. Drives the "backend unreachable" banner and the synthetic-telemetry notice. */
export function useBackendHealth() {
  const p = useProvider();
  return useQuery({
    queryKey: ["health", p.key],
    queryFn: ({ signal }) => ops.ping(signal),
    enabled: p.kind === "live",
    refetchInterval: 10000,
    retry: false,
  });
}

export function useScenarios() {
  const p = useProvider();
  return useQuery({ queryKey: ["scenarios", p.key], queryFn: ({ signal }) => ops.listScenarios(signal), retry });
}

/** Invalidate everything that depends on incident state. */
function useRefresh() {
  const qc = useQueryClient();
  return () => {
    for (const k of ["dashboard", "incident", "evidence", "workflow", "dependencies", "memory", "incident-report", "audit"]) {
      void qc.invalidateQueries({ queryKey: [k] });
    }
  };
}

export function useSimulateIncident() {
  const refresh = useRefresh();
  const { toast, setActiveIncident } = useAppStore.getState();
  return useMutation({
    mutationFn: (scenarioId: string) => ops.simulateIncident({ scenarioId }),
    onSuccess: ({ data, source }) => {
      setActiveIncident(data.id);
      refresh();
      toast({ tone: "info", title: `${data.id} opened`, description: source.kind === "demo" ? "Simulated incident. Agents are investigating in the demo workflow." : "Incident created on the backend." });
    },
    onError: (e) => useAppStore.getState().toast({ tone: "critical", title: "Could not simulate incident", description: errorMessage(e) }),
  });
}

export function useRunSimulations(incidentId: string | null) {
  const refresh = useRefresh();
  return useMutation({
    mutationFn: (strategyIds: string[]) => ops.runSimulations({ incidentId: incidentId!, strategyIds }),
    onSuccess: ({ data }) => {
      refresh();
      useAppStore.getState().toast({ tone: "success", title: `${data.length} simulation${data.length > 1 ? "s" : ""} complete`, description: "Nothing was changed. Results are predictions." });
    },
    onError: (e) => useAppStore.getState().toast({ tone: "critical", title: "Simulation failed", description: errorMessage(e) }),
  });
}

export function useApproval() {
  const refresh = useRefresh();
  return useMutation({
    mutationFn: (req: Parameters<typeof ops.submitApproval>[0]) => ops.submitApproval(req),
    onSuccess: ({ data }) => {
      refresh();
      const tone = data.status === "approved" ? "success" : data.status === "rejected" ? "warning" : "info";
      useAppStore.getState().toast({ tone, title: `Approval ${data.status}`, description: data.status === "pending" ? "Waiting for a human decision." : `Recorded by ${data.decidedBy ?? "backend"}.` });
    },
    onError: (e) => useAppStore.getState().toast({ tone: "critical", title: "Approval request failed", description: errorMessage(e) }),
  });
}

export function useExecuteRecovery() {
  const refresh = useRefresh();
  return useMutation({
    mutationFn: (req: Parameters<typeof ops.executeRecovery>[0]) => ops.executeRecovery(req),
    onSuccess: ({ source }) => {
      refresh();
      useAppStore.getState().toast({ tone: "info", title: "Recovery execution started", description: source.kind === "demo" ? "Demo provider: no real infrastructure is being changed." : "Executing on the backend." });
    },
    onError: (e) => useAppStore.getState().toast({ tone: "critical", title: "Execution refused", description: errorMessage(e) }),
  });
}

/**
 * Predictive Recovery Intelligence. The analysis is deterministic and read-only, so a POST is safe to cache and re-run:
 * it is keyed by incident, weights and LLM choice, never polled, and only ever asked of a live backend.
 */
export function usePredictiveRecovery(incidentId: string | null, weights?: PredWeights, useLlm = false) {
  const p = useProvider();
  return useQuery({
    queryKey: ["predictive-recovery", p.key, incidentId, weights ?? null, useLlm],
    queryFn: ({ signal }) => ops.predictRecovery({ incidentId: incidentId!, weights, useLlm }, signal),
    enabled: !!incidentId && p.kind === "live",
    staleTime: Infinity,
    retry,
  });
}
