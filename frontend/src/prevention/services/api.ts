import type {
  CreateReportRequest, ImprovementSimulationRequest, ImprovementSimulationResponse, RecommendationsResponse,
  ReportResponse, ResilienceScoreResponse, ScanRequest, ScanResponse, ScenariosResponse, SimulateRequest,
  SimulateResponse, WeaknessesResponse,
} from "../types";

/**
 * The only surface the Prevention Mode UI talks to. Implementations:
 *   - mock.provider.ts  deterministic in-browser engine on synthetic fixtures (default)
 *   - http.provider.ts  typed client for the future FastAPI backend
 */
export interface PreventionApi {
  readonly mode: "mock" | "http";
  readonly label: string;
  /** POST /api/prevention/scan */
  scan(req?: ScanRequest): Promise<ScanResponse>;
  /** GET /api/prevention/scenarios */
  listScenarios(): Promise<ScenariosResponse>;
  /** POST /api/prevention/simulate */
  simulate(req: SimulateRequest): Promise<SimulateResponse>;
  /** GET /api/prevention/weaknesses */
  getWeaknesses(): Promise<WeaknessesResponse>;
  /** GET /api/prevention/resilience-score */
  getResilienceScore(): Promise<ResilienceScoreResponse>;
  /** GET /api/prevention/recommendations */
  getRecommendations(): Promise<RecommendationsResponse>;
  /** POST /api/prevention/improvements/simulate */
  simulateImprovements(req: ImprovementSimulationRequest): Promise<ImprovementSimulationResponse>;
  /** POST /api/prevention/reports  (proposed extension) */
  createReport(req: CreateReportRequest): Promise<ReportResponse>;
  /** GET /api/prevention/reports/{id} */
  getReport(id: string): Promise<ReportResponse>;
}
