import { API_BASE_URL } from "../../services/config";
import type { PreventionApi } from "./api";
import { HttpPreventionProvider } from "./http.provider";
import { MockPreventionProvider } from "./mock.provider";

export type { PreventionApi } from "./api";
export { PreventionApiError } from "./http.provider";

/** The single place a provider is chosen. UI code only ever imports `preventionApi`. */
export function createPreventionApi(): PreventionApi {
  const kind = import.meta.env.VITE_PREVENTION_PROVIDER ?? "mock";
  if (kind === "http") return new HttpPreventionProvider(import.meta.env.VITE_OPSPILOT_API_URL || API_BASE_URL || "http://localhost:8000");
  return new MockPreventionProvider();
}

export const preventionApi: PreventionApi = createPreventionApi();
