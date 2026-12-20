import type {
  CreateReportRequest, ImprovementSimulationRequest, ImprovementSimulationResponse, RecommendationsResponse,
  ReportResponse, ResilienceScoreResponse, ScanRequest, ScanResponse, ScenariosResponse, SimulateRequest,
  SimulateResponse, WeaknessesResponse,
} from "../types";
import type { PreventionApi } from "./api";

export class PreventionApiError extends Error {
  constructor(message: string, readonly status?: number) {
    super(message);
    this.name = "PreventionApiError";
  }
}

/**
 * Typed client for the future FastAPI backend. The endpoints are documented in
 * docs/PREVENTION_MODE.md and DO NOT EXIST YET: this provider is not selected unless
 * VITE_PREVENTION_PROVIDER=http. All network access goes through `request()`.
 */
export class HttpPreventionProvider implements PreventionApi {
  readonly mode = "http" as const;
  readonly label: string;

  constructor(private readonly baseUrl: string) {
    this.baseUrl = baseUrl.replace(/\/+$/, "");
    this.label = `FastAPI · ${this.baseUrl}`;
  }

  private async request<T>(method: "GET" | "POST", path: string, body?: unknown): Promise<T> {
    let res: Response;
    try {
      res = await fetch(`${this.baseUrl}/api/prevention${path}`, {
        method,
        headers: body === undefined ? { Accept: "application/json" } : { Accept: "application/json", "Content-Type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch {
      throw new PreventionApiError(`Cannot reach the OpsPilot backend at ${this.baseUrl}.`);
    }
    if (!res.ok) throw new PreventionApiError(`Backend returned ${res.status} for ${method} ${path}.`, res.status);
    return (await res.json()) as T;
  }

  scan(req: ScanRequest = {}) { return this.request<ScanResponse>("POST", "/scan", req); }
  listScenarios() { return this.request<ScenariosResponse>("GET", "/scenarios"); }
  simulate(req: SimulateRequest) { return this.request<SimulateResponse>("POST", "/simulate", req); }
  getWeaknesses() { return this.request<WeaknessesResponse>("GET", "/weaknesses"); }
  getResilienceScore() { return this.request<ResilienceScoreResponse>("GET", "/resilience-score"); }
  getRecommendations() { return this.request<RecommendationsResponse>("GET", "/recommendations"); }
  simulateImprovements(req: ImprovementSimulationRequest) { return this.request<ImprovementSimulationResponse>("POST", "/improvements/simulate", req); }
  createReport(req: CreateReportRequest) { return this.request<ReportResponse>("POST", "/reports", req); }
  getReport(id: string) { return this.request<ReportResponse>("GET", `/reports/${encodeURIComponent(id)}`); }
}
