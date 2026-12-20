import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, isAbort } from "./errors";
import { http, readDetail } from "./http";
import { setAuthToken } from "./auth";

const fail = async (p: Promise<unknown>): Promise<ApiError> => { try { await p; } catch (e) { return e as ApiError; } throw new Error("expected rejection"); };
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  setAuthToken(null);
});

describe("http client", () => {
  it("returns parsed JSON and sends the environment header", async () => {
    const f = vi.spyOn(globalThis, "fetch").mockResolvedValue(json(200, { ok: true }));
    await expect(http("simulation", "/api/health")).resolves.toEqual({ ok: true });
    const headers = (f.mock.calls[0]![1] as RequestInit).headers as Record<string, string>;
    expect(headers["X-OpsPilot-Environment"]).toBe("simulation");
    expect(headers.Authorization).toBeUndefined();
  });

  it("sends the bearer token when one is set", async () => {
    setAuthToken("tok-1");
    const f = vi.spyOn(globalThis, "fetch").mockResolvedValue(json(200, {}));
    await http("simulation", "/api/whoami");
    expect(((f.mock.calls[0]![1] as RequestInit).headers as Record<string, string>).Authorization).toBe("Bearer tok-1");
  });

  it("maps FastAPI 422 detail lists to readable text", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(json(422, { detail: [{ loc: ["body", "scenarioId"], msg: "field required" }] }));
    const e = await fail(http("simulation", "/x", { method: "POST", body: {} }));
    expect(e).toBeInstanceOf(ApiError);
    expect(e.kind).toBe("validation");
    expect(e.message).toContain("scenarioId field required");
  });

  it("classifies 409, 501 and 403 and explains 401/403", async () => {
    for (const [status, kind, hint] of [[409, "conflict", ""], [501, "not_implemented", ""], [403, "forbidden", "role"], [401, "auth", "token"]] as const) {
      vi.spyOn(globalThis, "fetch").mockResolvedValue(json(status, { detail: "nope" }));
      const e = await fail(http("simulation", "/x"));
      expect(e.kind).toBe(kind);
      expect(e.message.toLowerCase()).toContain(hint);
    }
  });

  it("reports an unreachable backend as a network error, not a crash", async () => {
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new TypeError("Failed to fetch"));
    const e = await fail(http("simulation", "/x"));
    expect(e).toBeInstanceOf(ApiError);
    expect(e.kind).toBe("network");
  });

  it("rethrows caller cancellation as an AbortError (never shown as a failure)", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation((_u, init) => new Promise((_res, rej) => {
      (init!.signal as AbortSignal).addEventListener("abort", () => rej(new DOMException("aborted", "AbortError")));
    }));
    const ctl = new AbortController();
    const p = http("simulation", "/slow", { signal: ctl.signal });
    ctl.abort();
    const e: unknown = await p.catch((x: unknown) => x);
    expect(isAbort(e)).toBe(true);
    expect(e).not.toBeInstanceOf(ApiError);
  });

  it("times out with a timeout error", async () => {
    vi.useFakeTimers();
    vi.spyOn(globalThis, "fetch").mockImplementation((_u, init) => new Promise((_res, rej) => {
      (init!.signal as AbortSignal).addEventListener("abort", () => rej(new DOMException("aborted", "AbortError")));
    }));
    const p = fail(http("simulation", "/hang", { timeoutMs: 1000 }));
    await vi.advanceTimersByTimeAsync(1001);
    const e = await p;
    expect(e).toBeInstanceOf(ApiError);
    expect(e.kind).toBe("timeout");
  });

  it("rejects non-JSON success bodies with a clear error", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("<html>", { status: 200 }));
    const e = await fail(http("simulation", "/x"));
    expect(e).toBeInstanceOf(ApiError);
    expect(e.message).toContain("not valid JSON");
  });

  it("readDetail falls back when there is no detail", () => {
    expect(readDetail({}, "fallback")).toBe("fallback");
  });
});
