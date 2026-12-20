import { describe, expect, it } from "vitest";
import { BASE_GRAPH } from "../../data/infrastructure";
import { SCENARIOS } from "../../data/scenarios";
import { IMPROVEMENTS } from "../../data/improvements";
import { applyImprovements, compareImprovements, computeResilienceScore, detectWeaknesses, fingerprint, runScan, simulate } from "..";

const sc = (id: string) => SCENARIOS.find((s) => s.id === id)!;
const state = (r: ReturnType<typeof simulate>, id: string) => r.nodes.find((n) => n.nodeId === id)!.state;

describe("immutability", () => {
  it("never mutates the original graph (frozen fixture would throw)", () => {
    const before = fingerprint(BASE_GRAPH);
    for (const s of SCENARIOS) simulate(BASE_GRAPH, s);
    for (const i of IMPROVEMENTS) applyImprovements(BASE_GRAPH, [i.id]);
    compareImprovements(BASE_GRAPH, ["db-failover", "rate-limiting"], SCENARIOS);
    runScan(BASE_GRAPH, SCENARIOS);
    expect(fingerprint(BASE_GRAPH)).toBe(before);
    expect(Object.isFrozen(BASE_GRAPH.nodes[0])).toBe(true);
  });
  it("simulation result carries its own copy", () => {
    const r = simulate(BASE_GRAPH, sc("latency-increase"));
    expect(r.simulatedGraph).not.toBe(BASE_GRAPH);
    expect(r.simulatedGraph.edges[0].baseLatencyMs).toBeGreaterThan(BASE_GRAPH.edges[0].baseLatencyMs);
  });
});

describe("determinism", () => {
  it("returns identical results on repeat runs", () => {
    const a = JSON.stringify(simulate(BASE_GRAPH, sc("db-failure")));
    const b = JSON.stringify(simulate(BASE_GRAPH, sc("db-failure")));
    expect(a).toBe(b);
    expect(computeResilienceScore(BASE_GRAPH).overall).toBe(computeResilienceScore(BASE_GRAPH).overall);
  });
});

describe("propagation", () => {
  it("database failure cascades upstream and isolates cut-off components", () => {
    const r = simulate(BASE_GRAPH, sc("db-failure"));
    for (const id of ["primary-database", "order-service", "inventory-service", "checkout-service"]) expect(state(r, id)).toBe("failed");
    for (const id of ["payment-gateway", "message-queue", "external-api"]) expect(state(r, id)).toBe("isolated");
    expect(r.impact.revenueAtRiskPct).toBe(1);
    expect(r.paths[0].nodeIds[0]).toBe("primary-database");
  });
  it("payment outage leaves unrelated services serving", () => {
    const r = simulate(BASE_GRAPH, sc("payment-outage"));
    expect(state(r, "checkout-service")).toBe("failed");
    expect(state(r, "order-service")).toBe("healthy");
  });
  it("waves are ordered by hop and start at injected components", () => {
    const r = simulate(BASE_GRAPH, sc("db-failure"));
    expect(r.waves[0].nodeIds).toEqual(["primary-database"]);
    expect(r.waves.map((w) => w.hop)).toEqual([...r.waves.map((w) => w.hop)].sort((a, b) => a - b));
  });
  it("traffic spike is driven by capacity, and rate limiting contains it", () => {
    expect(simulate(BASE_GRAPH, sc("traffic-spike")).counts.degraded).toBeGreaterThan(0);
    const r = simulate(applyImprovements(BASE_GRAPH, ["rate-limiting"]), sc("traffic-spike"), ["rate-limiting"]);
    expect(r.counts.failed + r.counts.degraded + r.counts.atRisk).toBe(0);
    expect(r.mitigations.join(" ")).toMatch(/rate limiting/i);
  });
});

describe("improvements", () => {
  it("database failover cuts the database scenario impact and duration", () => {
    const base = simulate(BASE_GRAPH, sc("db-failure"));
    const imp = simulate(applyImprovements(BASE_GRAPH, ["db-failover"]), sc("db-failure"), ["db-failover"]);
    expect(imp.impact.estimatedLoss).toBeLessThan(base.impact.estimatedLoss * 0.1);
    expect(imp.counts.failed).toBe(0);
  });
  it("circuit breakers and fallbacks reduce propagation", () => {
    const base = simulate(BASE_GRAPH, sc("external-timeout"));
    const imp = simulate(applyImprovements(BASE_GRAPH, ["external-fallback"]), sc("external-timeout"));
    expect(imp.counts.failed).toBeLessThan(base.counts.failed);
  });
  it("improvements raise the score and shrink the weakness list", () => {
    const all = IMPROVEMENTS.map((i) => i.id);
    const c = compareImprovements(BASE_GRAPH, all, SCENARIOS);
    expect(c.after.score.overall).toBeGreaterThan(c.before.score.overall + 25);
    expect(c.after.weaknesses.length).toBeLessThan(c.before.weaknesses.length);
  });
  it("every recommendation has a positive projected benefit", () => {
    const scan = runScan(BASE_GRAPH, SCENARIOS);
    expect(scan.recommendations.length).toBeGreaterThan(4);
    for (const r of scan.recommendations) expect(r.scoreDelta).toBeGreaterThanOrEqual(0);
  });
});

describe("scoring and weaknesses", () => {
  it("scores in range with six categories and honours weights", () => {
    const s = computeResilienceScore(BASE_GRAPH);
    expect(s.categories).toHaveLength(6);
    expect(s.overall).toBeGreaterThan(0);
    expect(s.overall).toBeLessThan(100);
    const spofOnly = computeResilienceScore(BASE_GRAPH, { weights: { availability: 0, concentration: 0, spof: 1, redundancy: 0, propagation: 0, recovery: 0 } });
    expect(spofOnly.overall).toBe(spofOnly.categories.find((c) => c.id === "spof")!.score);
  });
  it("detects the database as a critical single point of failure", () => {
    const w = detectWeaknesses(BASE_GRAPH);
    expect(w.find((x) => x.id === "database_no_failover:primary-database")?.severity).toBe("critical");
    expect(w.find((x) => x.type === "single_point_of_failure")?.componentId).toBe("inventory-service");
  });
});
