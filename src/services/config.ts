/**
 * Runtime configuration.
 *   VITE_API_BASE_URL  e.g. https://ops.example.com  (no trailing slash). Unset = no backend configured.
 *   VITE_WS_BASE_URL   optional; defaults to the API base with ws(s) scheme.
 */
const raw = (import.meta.env.VITE_API_BASE_URL as string | undefined)?.trim() ?? "";
export const API_BASE_URL = raw.replace(/\/+$/, "");
export const BACKEND_CONFIGURED = API_BASE_URL.length > 0;

const wsRaw = (import.meta.env.VITE_WS_BASE_URL as string | undefined)?.trim();
export const WS_BASE_URL = wsRaw
  ? wsRaw.replace(/\/+$/, "")
  : API_BASE_URL.replace(/^http/, "ws");

export const ENVIRONMENTS = [
  { id: "simulation", label: "Simulation", hint: "Synthetic scenarios. Nothing real is touched." },
  { id: "staging", label: "Staging", hint: "Requires a configured backend." },
  { id: "production", label: "Production", hint: "Requires a configured backend." },
] as const;

/** Per-request timeout. Execution is asynchronous on the backend, so every call should return quickly. */
export const REQUEST_TIMEOUT_MS = Number(import.meta.env.VITE_REQUEST_TIMEOUT_MS ?? 15000) || 15000;
