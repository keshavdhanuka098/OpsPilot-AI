import { useAppStore } from "../stores/appStore";
import type { DataSource, Envelope, EnvironmentId } from "../types";
import type { OpsApi } from "./api";
import { createHttpApi } from "./api";
import { BACKEND_CONFIGURED, API_BASE_URL } from "./config";
import { demoApi } from "./demo/demoApi";
import { NotConnectedError } from "./errors";

/**
 * The adapter. One rule: data is never silently swapped.
 *
 *   backend configured + mode "auto"  → live (errors surface as errors, never as mock data)
 *   no backend, or mode "demo"        → demo provider, only in the Simulation environment, always labelled
 *   anything else                     → NotConnectedError (rendered as an honest empty state)
 */
export type ProviderKind = "live" | "demo" | "disconnected";

export function resolveProvider(environment: EnvironmentId, dataMode: "auto" | "demo"): ProviderKind {
  if (BACKEND_CONFIGURED && dataMode === "auto") return "live";
  return environment === "simulation" ? "demo" : "disconnected";
}

export function currentProvider(): { kind: ProviderKind; environment: EnvironmentId } {
  const { environment, dataMode } = useAppStore.getState();
  return { kind: resolveProvider(environment, dataMode), environment };
}

function source(kind: "live" | "demo", environment: EnvironmentId): DataSource {
  return {
    kind,
    environment,
    fetchedAt: Date.now(),
    label: kind === "live" ? `Live · ${API_BASE_URL}` : "Demo data — simulated, not live infrastructure",
  };
}

async function call<T>(fn: (api: OpsApi) => Promise<T>): Promise<Envelope<T>> {
  const { kind, environment } = currentProvider();
  if (kind === "disconnected") throw new NotConnectedError(environment);
  const api = kind === "live" ? createHttpApi(environment) : demoApi;
  const data = await fn(api);
  return { data, source: source(kind, environment) };
}

export const ops = {
  getDashboard: (...args: Parameters<OpsApi["getDashboard"]>) => call((a) => a.getDashboard(...args)),
  listScenarios: (...args: Parameters<OpsApi["listScenarios"]>) => call((a) => a.listScenarios(...args)),
  simulateIncident: (...args: Parameters<OpsApi["simulateIncident"]>) => call((a) => a.simulateIncident(...args)),
  getIncident: (...args: Parameters<OpsApi["getIncident"]>) => call((a) => a.getIncident(...args)),
  getEvidence: (...args: Parameters<OpsApi["getEvidence"]>) => call((a) => a.getEvidence(...args)),
  getWorkflow: (...args: Parameters<OpsApi["getWorkflow"]>) => call((a) => a.getWorkflow(...args)),
  getAudit: (...args: Parameters<OpsApi["getAudit"]>) => call((a) => a.getAudit(...args)),
  getIncidentReport: (...args: Parameters<OpsApi["getIncidentReport"]>) => call((a) => a.getIncidentReport(...args)),
  getDependencies: (...args: Parameters<OpsApi["getDependencies"]>) => call((a) => a.getDependencies(...args)),
  runSimulations: (...args: Parameters<OpsApi["runSimulations"]>) => call((a) => a.runSimulations(...args)),
  submitApproval: (...args: Parameters<OpsApi["submitApproval"]>) => call((a) => a.submitApproval(...args)),
  executeRecovery: (...args: Parameters<OpsApi["executeRecovery"]>) => call((a) => a.executeRecovery(...args)),
  getReport: (...args: Parameters<OpsApi["getReport"]>) => call((a) => a.getReport(...args)),
  listMemory: (...args: Parameters<OpsApi["listMemory"]>) => call((a) => a.listMemory(...args)),
  predictRecovery: (...args: Parameters<OpsApi["predictRecovery"]>) => call((a) => a.predictRecovery(...args)),
  getSimilar: (...args: Parameters<OpsApi["getSimilar"]>) => call((a) => a.getSimilar(...args)),
  ping: (...args: Parameters<OpsApi["ping"]>) => call((a) => a.ping(...args)),
};
