import type {
  AgentWorkflow,
  AuditTrail,
  BackendHealth,
  IncidentReport,
  ApprovalRequest,
  Approval,
  Dashboard,
  DateRange,
  DependencyGraph,
  EnvironmentId,
  EvidenceBundle,
  Execution,
  ExecuteRequest,
  Incident,
  IncidentDetail,
  MemoryRecord,
  PredictRecoveryRequest,
  PredictiveRecovery,
  Report,
  RunSimulationsRequest,
  ScenarioOption,
  SimilarIncident,
  SimulateIncidentRequest,
  SimulationResult,
} from "../types";
import { http } from "./http";

/**
 * The single contract every provider implements. `HttpApi` talks to the real backend;
 * `DemoApi` (services/demo) implements the same shape against in-memory scenarios.
 *
 * Endpoints from the Part 2 brief map 1:1. Four additions are marked (+) and documented in the README.
 */
export interface OpsApi {
  getDashboard(signal?: AbortSignal): Promise<Dashboard>; //                                GET  /api/dashboard
  listScenarios(signal?: AbortSignal): Promise<ScenarioOption[]>; //                        GET  /api/incidents/scenarios (+)
  simulateIncident(req: SimulateIncidentRequest, signal?: AbortSignal): Promise<Incident>; // POST /api/incidents/simulate
  getIncident(id: string, signal?: AbortSignal): Promise<IncidentDetail>; //                  GET  /api/incidents/{id}
  getEvidence(id: string, signal?: AbortSignal): Promise<EvidenceBundle>; //                  GET  /api/incidents/{id}/evidence
  getWorkflow(id: string, signal?: AbortSignal): Promise<AgentWorkflow>; //                   GET  /api/incidents/{id}/workflow (+)
  getAudit(id: string, signal?: AbortSignal): Promise<AuditTrail>; //                         GET  /api/incidents/{id}/audit (+)
  getDependencies(incidentId?: string, signal?: AbortSignal): Promise<DependencyGraph>; //    GET  /api/dependencies
  runSimulations(req: RunSimulationsRequest, signal?: AbortSignal): Promise<SimulationResult[]>; // POST /api/simulations
  submitApproval(req: ApprovalRequest, signal?: AbortSignal): Promise<Approval>; //           POST /api/approvals
  executeRecovery(req: ExecuteRequest, signal?: AbortSignal): Promise<Execution>; //          POST /api/recovery/execute
  getReport(id: string, range: DateRange, signal?: AbortSignal): Promise<Report>; //          GET  /api/reports/operations
  getIncidentReport(incidentId: string, signal?: AbortSignal): Promise<IncidentReport>; //     GET  /api/reports/{incidentId}
  listMemory(signal?: AbortSignal): Promise<MemoryRecord[]>; //                             GET  /api/memory (+)
  getSimilar(id: string, signal?: AbortSignal): Promise<SimilarIncident[]>; //                GET  /api/memory/{id}/similar (+)
  predictRecovery(req: PredictRecoveryRequest, signal?: AbortSignal): Promise<PredictiveRecovery>; //  POST /api/predictive-recovery/analyze (+)
  ping(signal?: AbortSignal): Promise<BackendHealth>; //                                    GET  /api/health (+)
}

export function createHttpApi(env: EnvironmentId): OpsApi {
  const q = (id: string) => encodeURIComponent(id);
  return {
    getDashboard: (signal) => http(env, "/api/dashboard", { signal }),
    listScenarios: (signal) => http(env, "/api/incidents/scenarios", { signal }),
    simulateIncident: (body, signal) => http(env, "/api/incidents/simulate", { method: "POST", body, signal }),
    getIncident: (id, signal) => http(env, `/api/incidents/${q(id)}`, { signal }),
    getEvidence: (id, signal) => http(env, `/api/incidents/${q(id)}/evidence`, { signal }),
    getWorkflow: (id, signal) => http(env, `/api/incidents/${q(id)}/workflow`, { signal }),
    getAudit: (id, signal) => http(env, `/api/incidents/${q(id)}/audit`, { signal }),
    getDependencies: (incidentId, signal) => http(env, `/api/dependencies${incidentId ? `?incident=${q(incidentId)}` : ""}`, { signal }),
    runSimulations: (body, signal) => http(env, "/api/simulations", { method: "POST", body, signal }),
    submitApproval: (body, signal) => http(env, "/api/approvals", { method: "POST", body, signal }),
    executeRecovery: (body, signal) => http(env, "/api/recovery/execute", { method: "POST", body, signal }),
    getReport: (id, r, signal) => http(env, `/api/reports/${q(id)}?from=${r.from}&to=${r.to}`, { signal }),
    getIncidentReport: (id, signal) => http(env, `/api/reports/${q(id)}`, { signal }),
    listMemory: (signal) => http(env, "/api/memory", { signal }),
    getSimilar: (id, signal) => http(env, `/api/memory/${q(id)}/similar`, { signal }),
    predictRecovery: (body, signal) => http(env, "/api/predictive-recovery/analyze", { method: "POST", body, signal, timeoutMs: 30000 }),
    ping: (signal) => http(env, "/api/health", { signal, timeoutMs: 5000 }),
  };
}
