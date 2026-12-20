import { API_BASE_URL, REQUEST_TIMEOUT_MS } from "./config";
import { ApiError } from "./errors";
import { getAuthToken } from "./auth";
import type { EnvironmentId } from "../types";

type Init = { method?: "GET" | "POST"; body?: unknown; signal?: AbortSignal; timeoutMs?: number };

/** FastAPI returns `detail` as a string, or a list of {loc,msg} for 422. Always produce readable text. */
export function readDetail(j: unknown, fallback: string): string {
  const d = (j as { detail?: unknown; message?: unknown } | null)?.detail ?? (j as { message?: unknown } | null)?.message;
  if (typeof d === "string") return d;
  if (Array.isArray(d)) {
    return d.map((x) => (x && typeof x === "object" && "msg" in x ? `${(x as { loc?: unknown[] }).loc?.slice(1).join(".") ?? ""} ${(x as { msg: string }).msg}`.trim() : String(x))).join("; ");
  }
  return fallback;
}

/**
 * One request = one AbortController combining the caller's signal (TanStack Query cancels it on unmount /
 * key change) and a timeout. Caller cancellation rethrows the AbortError untouched so it is never shown as a failure.
 */
export async function http<T>(environment: EnvironmentId, path: string, init: Init = {}): Promise<T> {
  const ctl = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    ctl.abort();
  }, init.timeoutMs ?? REQUEST_TIMEOUT_MS);
  const onAbort = () => ctl.abort();
  if (init.signal?.aborted) ctl.abort();
  init.signal?.addEventListener("abort", onAbort, { once: true });

  const token = getAuthToken();
  try {
    let res: Response;
    try {
      res = await fetch(`${API_BASE_URL}${path}`, {
        method: init.method ?? "GET",
        headers: {
          Accept: "application/json",
          "X-OpsPilot-Environment": environment,
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          ...(init.body !== undefined ? { "Content-Type": "application/json" } : {}),
        },
        body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
        signal: ctl.signal,
      });
    } catch (e) {
      if (timedOut) throw new ApiError(`The backend did not answer within ${Math.round((init.timeoutMs ?? REQUEST_TIMEOUT_MS) / 1000)} s.`, 0, "timeout");
      if (init.signal?.aborted) throw e; // caller cancelled: not an error
      throw new ApiError(`Cannot reach the OpsPilot backend at ${API_BASE_URL || "this origin"}.`, 0, "network");
    }
    if (!res.ok) {
      let detail = res.statusText;
      try {
        detail = readDetail(await res.json(), detail);
      } catch {
        /* not json */
      }
      const hint = res.status === 401 ? " Add an access token in Settings." : res.status === 403 ? " Your role does not allow this action." : "";
      throw new ApiError((detail || `Request failed (${res.status})`) + hint, res.status);
    }
    try {
      return (await res.json()) as T;
    } catch {
      throw new ApiError("The backend returned a response that is not valid JSON.", res.status, "server");
    }
  } finally {
    clearTimeout(timer);
    init.signal?.removeEventListener("abort", onAbort);
  }
}
