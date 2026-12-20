// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { DependencyGraph, PredWeights, PredictiveRecovery as Data } from "../../../types";
import { TooltipProvider } from "../../ui/tooltip";
import { ApiError } from "../../../services/errors";
import fixture from "./pool-exhaustion.fixture.json";

// The fixture is a real response of POST /api/predictive-recovery/analyze (pool-exhaustion), not hand-written numbers.
const data = fixture.analysis as unknown as Data;
const graph = fixture.graph as unknown as DependencyGraph;

const last = <T,>(a: T[]) => a[a.length - 1]!;
const hook = vi.fn();
const provider = vi.fn();
vi.mock("../../../hooks/queries", () => ({ usePredictiveRecovery: (...a: unknown[]) => hook(...a) }));
vi.mock("../../../hooks/useProvider", () => ({ useProvider: () => provider() }));

import { PredictiveRecovery } from "../PredictiveRecovery";

beforeAll(() => {
  class RO { observe() {} unobserve() {} disconnect() {} }
  (globalThis as unknown as { ResizeObserver: typeof RO }).ResizeObserver = RO;
  (globalThis as unknown as { IntersectionObserver: unknown }).IntersectionObserver = class { observe() {} unobserve() {} disconnect() {} takeRecords() { return []; } };
  (globalThis as unknown as { DOMMatrixReadOnly: unknown }).DOMMatrixReadOnly = class { m22 = 1; };
});
beforeEach(() => {
  provider.mockReturnValue({ kind: "live", key: "k" });
  hook.mockReturnValue({ isPending: false, isError: false, isFetching: false, data: { data, source: { kind: "live" } }, refetch: vi.fn() });
});
afterEach(() => { cleanup(); vi.clearAllMocks(); });

const mount = () => render(<QueryClientProvider client={new QueryClient()}><TooltipProvider><MemoryRouter><PredictiveRecovery incidentId={data.incidentId} graph={graph} /></MemoryRouter></TooltipProvider></QueryClientProvider>);
const tab = (name: RegExp) => act(async () => { fireEvent.mouseDown(screen.getByRole("tab", { name }), { button: 0 }); fireEvent.click(screen.getByRole("tab", { name })); });

describe("PredictiveRecovery panel", () => {
  it("labels everything as a simulated estimate and shows the recommendation", () => {
    mount();
    expect(screen.getByRole("note").textContent).toMatch(/Simulated estimates, not guaranteed outcomes/);
    expect(screen.getByText(/Nothing has been executed/)).toBeTruthy();
    expect(screen.getAllByText(/Revert config 8f31c2 on Inventory Sync/).length).toBeGreaterThan(0);
    expect(screen.getAllByText("Recommended").length).toBeGreaterThan(0);
    expect(screen.getAllByText(/Moves the problem/).length).toBeGreaterThanOrEqual(3);      // isolate, shed load, scale, restart each flagged
    expect(screen.getAllByText("Blocked by policy").length).toBe(1);
  });

  it("lists every compared strategy in rank order", () => {
    mount();
    const picker = screen.getByRole("radiogroup", { name: "Strategy to inspect" });
    const labels = within(picker).getAllByRole("radio").map((r) => r.textContent ?? "");
    expect(labels.length).toBe(data.strategies.length);
    expect(labels.length).toBeGreaterThanOrEqual(3);
    expect(labels[0]).toMatch(/^#1 Revert/);
  });

  it("switching the outcome case changes the figures it reports", async () => {
    mount();
    await tab(/Outcomes/);
    const rec = data.strategies.find((s) => s.recommended)!;
    expect(screen.getAllByText(`${rec.scenarios.expected.recoveryMin} min`).length).toBeGreaterThan(0);
    await act(async () => { fireEvent.click(screen.getByRole("radio", { name: "Worst case" })); });
    expect(rec.scenarios.worst.recovers).toBe(false);
    expect(screen.getAllByText(/Not predicted to fully recover/).length).toBeGreaterThan(0);
  });

  it("shows immediate and secondary consequences, cascade and transfer for the selected strategy", async () => {
    mount();
    await act(async () => { fireEvent.click(screen.getByRole("radio", { name: /Isolate Inventory Sync/ })); });
    await tab(/Consequences/);
    expect(screen.getByText(/Immediate consequences/)).toBeTruthy();
    expect(screen.getByText(/Secondary consequences/)).toBeTruthy();
    expect(screen.getByText(/Problem transfer/)).toBeTruthy();
    expect(screen.getAllByText(/work is deferred/).length).toBeGreaterThan(0);
    expect(screen.getAllByText("not modelled").length).toBeGreaterThan(0);                      // honest about what the graph cannot see
  });

  it("explains why the recommendation is safer, with the engine's own text", async () => {
    mount();
    await tab(/Why this one/);
    expect(screen.getByText(/Why the recommendation is safer than the alternatives/)).toBeTruthy();
    for (const c of data.ranking.comparisons) expect(screen.getAllByText(c.text).length).toBeGreaterThan(0);
    expect(screen.getByText(/LLM commentary \(separate from the calculations\)/)).toBeTruthy();
    expect(screen.getByText(/Assumptions and limits/)).toBeTruthy();
  });

  it("applies changed weights through the backend and can reset them", async () => {
    mount();
    expect(hook).toHaveBeenLastCalledWith(data.incidentId, undefined, false);
    const apply = screen.getByRole("button", { name: "Apply weights" }) as HTMLButtonElement;
    expect(apply.disabled).toBe(true);
    await act(async () => { fireEvent.change(screen.getByLabelText("Safety weight"), { target: { value: "90" } }); });
    expect(apply.disabled).toBe(false);
    await act(async () => { fireEvent.click(apply); });
    const w = last(hook.mock.calls)[1] as PredWeights;
    expect(w.safety).toBe(90);
    await act(async () => { fireEvent.click(screen.getByLabelText(/Add LLM commentary/)); });
    expect(last(hook.mock.calls)[2]).toBe(true);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Reset" })); });
    expect(last(hook.mock.calls)[1]).toBeUndefined();
  });

  it("never fabricates a result: demo mode, abstained incidents and errors are honest states", () => {
    provider.mockReturnValue({ kind: "demo", key: "k" });
    mount();
    expect(screen.getByText("Needs a live backend")).toBeTruthy();
    expect(screen.queryByText(/Recommended/)).toBeNull();
    cleanup();
    provider.mockReturnValue({ kind: "live", key: "k" });
    hook.mockReturnValue({ isPending: false, isError: true, isFetching: false, error: new ApiError("The investigation abstained, so no recovery strategies exist to analyse.", 409), refetch: vi.fn() });
    mount();
    expect(screen.getByText(/investigation abstained/)).toBeTruthy();
    expect(screen.queryByRole("note")).toBeNull();
  });
});
