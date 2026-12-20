# Prevention Mode: architecture and backend contract

Prevention Mode (route `/prevention`, nav entry in `frontend/src/app/nav.ts`) answers one question: **what could break our infrastructure next, and what should we do today to prevent it?**
Everything it shows is **simulated** from a synthetic topology. It never claims to measure production, and it never predicts *when* an outage will happen.

## Layout

```
frontend/src/prevention/
  types/       Shared TypeScript types. These are also the wire contract (see below).
  data/        Synthetic fixtures: infrastructure graph, 8 scenarios, 8 improvements. Deep-frozen.
  engine/      Deterministic prototype algorithms (graph, simulate, weaknesses, score, recommendations, compare, report).
  services/    PreventionApi interface, mock provider, HTTP provider, rehearsal orchestrator.
  hooks/       PreventionContext (state), useActiveViz, useHopPlayer.
  components/  InfraGraph (React Flow), ScoreRing, NodeInspector, shared UI.
  pages/       One file per section + PreventionRoutes (chrome and routing).
  utils/       Formatting, graph helpers, report export (HTML / Markdown / JSON).
```

Rules the code follows:

* UI components import `usePrevention()` and `types`, never fixtures. No `fetch` outside `services/http.provider.ts`.
* `services/index.ts` is the only place a provider is chosen (`VITE_PREVENTION_PROVIDER`).
* Simulations and what-if runs operate on a deep copy (`cloneGraph`). The fixture graph is `deepFreeze`d, so an accidental mutation throws, and the UI shows the graph fingerprint before and after every run.

## The simulation model

Impact is an ordinal level: `0 healthy`, `1 at risk`, `2 degraded`, `3 failed`. `isolated` is derived: a component that is itself fine but unreachable from every serving entry point.

| Rule | Value |
|---|---|
| Hard dependency passes level to caller | 0→0, 1→1, 2→2, 3→3 |
| Soft dependency passes level to caller | 0→0, 1→0, 2→1, 3→2 |
| Circuit breaker on an edge | −1 level |
| Fallback on an edge | −2 levels |
| Queue isolation on a queue | −1 level on edges into it |
| Replicas ≥ 2 absorb an outage by | 1 level |
| Failover or secondary provider absorb an outage by | 2 levels |
| Load propagation | `1 + (callerLoad − 1) × edge.loadFactor` |
| Utilisation thresholds | ≥80% at risk, ≥100% degraded, ≥140% failed |
| Rate limit cap at the entry point | 1.5× |
| Journey throughput | `[1, 0.92, 0.55, 0][level of the journey's entry component]` |
| Outage duration | recovery time of the faulted component (3 min with failover or fallback) |

Propagation is iterated to a fixpoint over edges sorted by id, so results are identical on every run. All parameters live in `engine/constants.ts`.

**Score** (0–100) is `Σ weight × category ÷ Σ weights` over six categories: service availability, dependency concentration, single points of failure, redundancy, failure propagation, recovery capability. Each category exposes its method, deductions and opportunities. Weights, availability target, recovery window and SPOF penalties are configurable through `ScanRequest.scoreConfig`.

**Recommendations** are measured, not asserted: each catalogue improvement is applied to a copy, the weaknesses and score are recomputed, and every scenario is rerun. Projected gains in the UI come from those runs.

## API contract

Property names are camelCase. In FastAPI use:

```python
from pydantic import BaseModel, ConfigDict
from pydantic.alias_generators import to_camel

class Wire(BaseModel):
    model_config = ConfigDict(alias_generator=to_camel, populate_by_name=True)
```

All routes are under `/api/prevention`. **None of these exist yet.** `http.provider.ts` is written against them and is only used when `VITE_PREVENTION_PROVIDER=http`.

| Method and path | Request | Response (type in `frontend/src/prevention/types/index.ts`) |
|---|---|---|
| `POST /scan` | `ScanRequest` `{ infrastructureId?, scoreConfig? }` | `ScanResponse` `{ scanId, scannedAt, graph, score, weaknesses, recommendations, improvements, scenarios, notice }` |
| `GET /scenarios` | none | `Scenario[]` |
| `POST /simulate` | `SimulateRequest` `{ scenarioId, appliedImprovementIds? }` | `SimulationResult` |
| `GET /weaknesses` | none | `Weakness[]` |
| `GET /resilience-score` | none | `ResilienceScore` |
| `GET /recommendations` | none | `Recommendation[]` |
| `POST /improvements/simulate` | `ImprovementSimulationRequest` `{ improvementIds, scenarioIds?, scoreConfig? }` | `ImprovementComparison` |
| `GET /reports/{id}` | none | `ResilienceReport` |
| `POST /reports` *(proposed extension)* | `CreateReportRequest` `{ improvementIds?, rehearsalScenarioId?, scoreConfig? }` | `ResilienceReport` |

`POST /reports` is not in the original endpoint list. The UI needs a way to create a report, and `GET /reports/{id}` alone cannot. Drop it if you prefer to create reports as a side effect of another call.

Shape notes for the Pydantic models:

* `InfrastructureGraph`: `nodes[]` (`id, label, kind, external, entryPoint, criticality, baseAvailability, mttrMinutes, loadHeadroom, resilience{replicas, failover, fallbackProvider, rateLimit, connectionPool, queueIsolation}, position{x,y}`), `edges[]` (`source` calls `target`; `strength: hard|soft`; `protections{circuitBreaker, fallback}`; `loadFactor`, latency fields), `journeys[]` (`entryNodeId`, `required[]`, `optional[]`, `revenuePerMinute`).
* `SimulationResult.nodes[]` is the per-component state (`state`, `level`, `hop`, `origin`, `causedBy`, `reason`); `waves[]` drives the animated propagation; `paths[]` are origin→caller chains; `impact` is the business impact.
* `Weakness.id` is deterministic: `` `${type}:${componentId}` ``.
* Every result carries `simulated: true` or a `notice`; keep that on the backend.

### NetworkX mapping

`engine/graph.ts` and `engine/simulate.ts` are written to port directly: build a `DiGraph` with edges caller→dependency; `unmitigatedDependents` is `nx.ancestors` over the subgraph of hard unprotected edges; propagation is a relaxation over `G.edges` sorted by id; reachability is `nx.descendants` from serving entry points. Keep the constants table above identical so frontend fixtures and backend results agree.

## Connecting the FastAPI backend

1. Implement the endpoints above (SQLite for persisted scans and reports is fine).
2. `cd frontend && cp .env.example .env`, then set `VITE_PREVENTION_PROVIDER=http`. The base URL is `VITE_OPSPILOT_API_URL`, or Part 2's `VITE_API_BASE_URL` if that is empty, or `http://localhost:8000`.
3. Enable CORS for the Vite dev origin on the backend.
4. Restart `npm run dev`. The section bar badge changes from "Mock provider" to the API URL.

Prevention Mode does not use Part 2's demo/live switch or environment selector: it is a simulation of a synthetic topology in every environment, and says so on every screen.

No UI code changes are needed. If a response differs from the types, TypeScript surfaces it at the provider boundary.

## Implemented versus simulated

| Implemented (real code, deterministic) | Simulated (synthetic input) |
|---|---|
| Graph traversal, propagation, isolation, load model | The topology, availability and recovery figures |
| Weakness detection, scoring, recommendations | Revenue rates and therefore dollar impact |
| What-if comparison on graph copies | Improvement effort and risk ratings (authored) |
| Disaster rehearsal trace and report generation | Scenario descriptions and "expected consequences" text |
| Mock/HTTP provider split, typed contract | The backend itself (not built) |

## Testing

```
cd frontend && npm run typecheck
npm test            # engine tests + UI smoke tests (jsdom)
npm run build
```

Engine tests cover immutability (frozen fixture plus fingerprint), determinism, propagation and isolation, load and rate limiting, improvements, scoring weights and weakness detection. UI tests mount every section and drive scenario run and reset, what-if compare, report generation and all twelve rehearsal steps.
