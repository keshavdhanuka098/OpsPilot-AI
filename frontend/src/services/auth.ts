/** Approver/operator token for backends running OPSPILOT_AUTH_MODE=token. Kept in sessionStorage only (never persisted to disk). */
const KEY = "opspilot.token";
let memory: string | null = null;

export function getAuthToken(): string | null {
  try {
    return sessionStorage.getItem(KEY) ?? memory;
  } catch {
    return memory;
  }
}
export function setAuthToken(token: string | null) {
  memory = token;
  try {
    if (token) sessionStorage.setItem(KEY, token);
    else sessionStorage.removeItem(KEY);
  } catch {
    /* storage unavailable: in-memory only */
  }
}
