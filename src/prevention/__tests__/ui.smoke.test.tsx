// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import PreventionRoutes, { BASE } from "../pages/PreventionRoutes";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Suspense, lazy } from "react";
import { AppLayout } from "../../components/app/AppLayout";
import { BootProvider } from "../../boot/BootContext";
import { NAV } from "../../app/nav";

beforeAll(() => {
  HTMLCanvasElement.prototype.getContext = (() => new Proxy({}, { get: () => () => ({}), set: () => true })) as never;
  (globalThis as unknown as { IntersectionObserver: unknown }).IntersectionObserver = class { observe() {} unobserve() {} disconnect() {} takeRecords() { return []; } };
  class RO { observe() {} unobserve() {} disconnect() {} }
  (globalThis as unknown as { ResizeObserver: typeof RO }).ResizeObserver = RO;
  (globalThis as unknown as { DOMMatrixReadOnly: unknown }).DOMMatrixReadOnly = class { m22 = 1; constructor() {} };
  window.matchMedia = window.matchMedia || ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false }) as MediaQueryList);
  (window as unknown as { scrollTo: () => void }).scrollTo = () => {};
});
afterEach(cleanup);

const mount = async (path: string) => {
  render(<MemoryRouter initialEntries={[`${BASE}/${path}`]}><Routes><Route path="/prevention/*" element={<PreventionRoutes />} /></Routes></MemoryRouter>);
  await waitFor(() => expect(screen.queryByText(/Analysing infrastructure/)).toBeNull(), { timeout: 5000 });
};
const click = (name: RegExp | string) => act(async () => { fireEvent.click(screen.getByRole("button", { name })); });

describe("Prevention Mode UI", () => {
  it("renders every section without errors", async () => {
    for (const p of ["", "resilience-score", "scenario-lab", "digital-twin", "weaknesses", "cascade-forecast", "recommendations", "what-if", "rehearsal", "report"]) {
      await mount(p);
      expect(screen.getAllByText(/Prevention|Resilience|Scenario|twin|Single point|Cascading|recommendations|What-if|rehearsal|report/i).length).toBeGreaterThan(0);
      cleanup();
    }
  });
  it("overview shows deterministic figures", async () => {
    await mount("");
    expect(screen.getByText("Services analysed")).toBeTruthy();
    expect(screen.getByText("Failure scenarios tested").parentElement?.textContent).toContain("8");
  });
  it("scenario lab runs and resets a simulation", async () => {
    await mount("scenario-lab");
    await click(/Run simulation/);
    await waitFor(() => expect(screen.getByText(/Simulated cascading effects/)).toBeTruthy());
    await click(/^Reset$/);
    expect(screen.queryByText(/Simulated cascading effects/)).toBeNull();
  });
  it("what-if compares before and after", async () => {
    await mount("what-if");
    await click(/Introduce database failover/);
    await click(/Compare results/);
    await waitFor(() => expect(screen.getByText(/Projected result from simulation/)).toBeTruthy());
    expect(screen.getByText("Every scenario, before and after")).toBeTruthy();
  });
  it("report generates and exposes downloads", async () => {
    await mount("report");
    await click(/Generate resilience report/);
    await waitFor(() => expect(screen.getAllByText(/SIMULATED INFRASTRUCTURE RESILIENCE ASSESSMENT/).length).toBeGreaterThan(0));
    for (const b of ["HTML", "Markdown", "JSON"]) expect(screen.getByRole("button", { name: b })).toBeTruthy();
  });
  it("disaster rehearsal runs through all twelve steps", async () => {
    await mount("rehearsal");
    await click(/Run disaster rehearsal/);
    await waitFor(() => expect(screen.getByText(/Step 1 of 12/)).toBeTruthy());
    for (let i = 2; i <= 12; i++) { await click(/^Next$/); expect(screen.getByText(new RegExp(`Step ${i} of 12`))).toBeTruthy(); }
    expect(screen.getAllByText(/OPA-PRV-/).length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: /Open full report/ })).toBeTruthy();
  });
  it("is registered in the app navigation and global search", () => {
    const item = NAV.find((n) => n.to === "/prevention");
    expect(item?.label).toBe("Prevention Mode");
    expect(item?.keywords).toMatch(/rehearsal/);
  });
  it("runs inside the Part 2 app layout (sidebar, query client, boot context)", async () => {
    const Lazy = lazy(() => import("../pages/PreventionRoutes"));
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}><BootProvider>
        <MemoryRouter initialEntries={["/prevention"]}>
          <Routes><Route element={<AppLayout />}><Route path="/prevention/*" element={<Suspense fallback={null}><Lazy /></Suspense>} /></Route></Routes>
        </MemoryRouter>
      </BootProvider></QueryClientProvider>,
    );
    await waitFor(() => expect(screen.getByText("Services analysed")).toBeTruthy(), { timeout: 8000 });
    expect(screen.getAllByRole("link", { name: /Prevention Mode/ }).length).toBeGreaterThan(0);
    expect(screen.getByRole("navigation", { name: "Prevention Mode sections" })).toBeTruthy();
  });
});
