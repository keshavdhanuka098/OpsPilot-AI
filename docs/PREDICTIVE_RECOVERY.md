# Predictive Recovery Intelligence Engine

Every output is a **simulated estimate, not a guaranteed outcome**. The engine executes nothing.

## What it does
For an incident with at least three candidate strategies it simulates each one in a best, expected and worst case, and compares them.

| Requirement | Where |
|---|---|
| Immediate (0-9 min) and secondary (9-30 min) consequences | `consequences` per strategy, each tagged `computed` or `assumption` |
| Cascading failures | NetworkX transient-outage analysis (`cascade`): extra stress on dependents, score 0-100 |
| Recovery time, service and customer impact | `scenarios.{best,expected,worst}`; slower than the 30 min horizon is `beyondHorizon`, never a recovery |
| Problem transfer | `transfer`: stress shift, deferred work, cause persists, customer rejection, transient cascade, other-domain side effects |
| Ranking | composite of safety, effectiveness, reversibility and predicted impact (default .30/.30/.15/.25, user weights normalised) |
| Why it is safer | deterministic `explanation` plus per-alternative `comparisons`, including honest trade-offs |

Hard gates: a strategy blocked by policy, not predicted to recover, or worse than doing nothing in the worst case can never be recommended, whatever the weights. The result also reports stability across weight profiles.

## Design
- `backend/intelligence/predictive.py` wraps the platform's own `EstateGraph`, strategy catalogue, `simulate_strategy` and `apply_effect`. The expected case is the existing simulator, unchanged. Best and worst vary efficacy, edge gain and time (constants in the module, listed in `assumptions`).
- Pure and deterministic: same input gives the same `reproducibilityHash`. It imports no LLM (enforced by a test).
- LLM text is optional (`useLlm`), produced by `llm.explain_comparison` from a fixed fact sheet. Numbers, strategy ids, recommendations and certainty claims are validated, and rejected output is dropped. It never changes scores or ranking. Credentials come from server env only.
- Latest analysis per incident is stored in the `predictions` table; `prediction.generated` is audited when the hash changes.

## API
- `POST /api/predictive-recovery/analyze` (operator): `{incidentId, strategyIds?(3-20), weights?{effectiveness,safety,reversibility,impact}, useLlm?}`
- `GET /api/predictive-recovery/{incidentId}` (viewer): latest stored analysis.
- Errors: 404 unknown incident/strategy, 409 abstained/not ready/fewer than 3 strategies, 422 validation, 403 role, 501 production.

## UI
Recovery page, "Predictive Recovery Intelligence" panel: ranking chart, radar trade-offs, best/expected/worst timeline and trajectories, cascade graph, problem-transfer card, dependency exposure, weight sliders, case toggle. The demo provider refuses with a clear message instead of faking data.

## Tests
`backend/tests/test_predictive.py` (76) and `frontend/src/components/predictive/__tests__`.
