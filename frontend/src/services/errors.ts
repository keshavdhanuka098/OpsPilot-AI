import type { EnvironmentId } from "../types";

export type ApiErrorKind = "network" | "timeout" | "auth" | "forbidden" | "not_found" | "conflict" | "validation" | "not_implemented" | "server";

export class ApiError extends Error {
  status: number;
  kind: ApiErrorKind;
  constructor(message: string, status: number, kind?: ApiErrorKind) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.kind = kind ?? kindFromStatus(status);
  }
}

export function kindFromStatus(status: number): ApiErrorKind {
  if (status === 0) return "network";
  if (status === 401) return "auth";
  if (status === 403) return "forbidden";
  if (status === 404) return "not_found";
  if (status === 409) return "conflict";
  if (status === 422 || status === 400) return "validation";
  if (status === 501) return "not_implemented";
  return "server";
}

/** Raised when the selected environment has no backend. Rendered as an honest empty state, never as mock data. */
export class NotConnectedError extends Error {
  environment: EnvironmentId;
  constructor(environment: EnvironmentId) {
    super(`No backend is connected for ${environment}.`);
    this.name = "NotConnectedError";
    this.environment = environment;
  }
}

export const isAbort = (e: unknown) => e instanceof DOMException && e.name === "AbortError";
export const errorMessage = (e: unknown) => (e instanceof Error ? e.message : "Unexpected error");
