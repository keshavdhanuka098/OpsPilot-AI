# Intelligence Engine

Evidence-driven incident analysis in `backend/intelligence/`. It is additive: nothing under `backend/app/` was changed except two new routes in `main.py`.

> **Everything here runs on synthetic incidents.** Nothing real is monitored, and **nothing is ever executed**. Every outcome is a model *prediction*,
> labelled `prediction`; reports carry `executed: false`.
>
> **No live LLM has been exercised.** The development sandbox had no model credentials. The LLM layer is tested with a labelled test double and with
> mocked HTTP transports. Try a real model yourself (below) and read the `llm.calls` audit in the report before trusting it.

## Division of labour

| Pretrained LLM (optional, never trained) | Deterministic Python (custom algorithms) |
|---|---|
| proposes hypotheses (mechanism, subject, cited evidence ids) | evidence extraction (change-point detection, log-template clustering) |
| proposes recovery actions (allow-listed kind, real target) | dependency analysis and blast radius (NetworkX) |
| writes findings that cite evidence | hypothesis tests, confidence, abstention |
| | counterfactual simulation, strategy scoring, ranking, policy |

The model **cannot** set confidence, scores, simulation results or the decision: those fields are not in any schema it is asked for. Its output is validated:
cited evidence ids must exist, mechanisms and services must be real, action kinds must be on the allow-list (prohibited kinds are rejected), and every number in
a finding must appear in the cited evidence or the engine's facts. A proposal is scored by the same expectations as a rule-generated hypothesis, so the model's
preference does not move the score (a test proves a model-favoured but refuted hypothesis stays at < 0.05). Telemetry is fenced in `<data>` tags and, because
outputs are allow-list validated, an injected instruction cannot cause an action even if obeyed. If the LLM is down or unconfigured, the pipeline runs unchanged.

## The eight agents

| Agent | Responsibility | LLM |
|---|---|---|
| telemetry | collects evidence from metrics, logs, change log; runs targeted probes on request | no |
| dependency | builds the graph, criticality, blast radius, propagation-consistency evidence | no |
| hypothesis | generates hypotheses, links supporting / contradicting / missing evidence | proposes |
| confidence | scores, decides proceed / abstain, ranks missing evidence by value of information | no |
| strategy | generates strategies for every plausible hypothesis; applies safety policy | proposes |
| simulation | counterfactual simulation per strategy x hypothesis; model-fidelity check | no |
| ranking | multi-criteria scoring, Pareto, weight-sensitivity; recommends at most one | no |
| narrator | grounded explanation | writes |

Agents never call each other. The `Blackboard` raises `ContractViolation` if an agent reads or writes a key outside its declared contract. They collaborate by message: when
Confidence finds *obtainable* missing evidence (a probe) it asks Telemetry; Hypothesis re-tests; Confidence re-assesses (max 2 rounds). Unobtainable evidence stays a gap and keeps
counting against confidence. A crashed agent forces an abstention that names it.

## How the numbers are made

* **Evidence.** Each item carries its raw numbers, a source and a reliability. Unreadable telemetry becomes a *gap*, never "healthy". Readable-and-quiet telemetry becomes explicit
  `metric.healthy` / `log.quiet` evidence, which is what lets a hypothesis be *contradicted* rather than merely unsupported.
* **Hypotheses** are claims (`bad_deploy`, `config_change`, `resource_saturation`, `dependency_degraded`). Each mechanism has explicit *expectations* that resolve to support, contradict, neutral or missing.
  Changes on services that cannot affect the alerting service are excluded structurally and listed.
* **Confidence.** `log_score = ln(prior) + SUPPORT - CONTRADICTION`; each expectation counts once; same-kind evidence is discounted geometrically (1, .5, .25...). A residual hypothesis
  "cause not identified" absorbs mass when decisive evidence is missing. `confidence = posterior * (0.70 + 0.30 * coverage)`, further discounted if the cause explains little of the alert's severity, capped at 0.95.
  This is an evidence-weighted score, **not** a calibrated probability (see the evaluation for its measured calibration).
* **Abstention (any rule fires -> no action recommended):** A1 low confidence, A2 ambiguous top two, A3 decisive evidence missing, A4 < 2 independent evidence kinds, A5 no alert telemetry,
  A6 no supporting evidence, A7 unknown-cause mass, A8 unstable under perturbation, A9 cause explains < 60% of severity, A10 low coverage, A11 a structurally independent second cause is
  itself strongly supported, A12 an alternative cannot be ruled out because its decisive evidence is unavailable.
* **Blast radius.** Strongest-path transmission on the impact graph (Dijkstra on -log strength), potential reach, user-facing impact, business-weighted impact, and precision/recall against what telemetry shows. Unobservable services are reported as unverified.
* **Simulation.** Time-stepped stress propagation with per-strategy effects; every strategy is simulated under every plausible hypothesis (seeded Monte Carlo over efficacy, delay, edge gains). Fidelity is measured by
  replaying do-nothing against observed stress; poor fidelity shrinks the model-derived utilities toward neutral. The synthetic generator uses different dynamics from the simulator, so fidelity is a real test (~0.55-0.8).
  Efficacy values are **documented assumptions** in `strategies.py`.
* **Strategy scoring.** success, worst-case success, residual impact, speed, safety, cost; weights perturbed 300x to report how stable the top choice is. Strategies not predicted to reach P(success) >= 0.5 are never recommended; if
  one still removes >= 40% of the impact it is shown as a *partial mitigation (not a recovery)*.

## Run it

```bash
cd backend
python -m intelligence.demo                          # all 7 scenarios, seed 0  (see intelligence/DEMO_OUTPUT.md)
python -m intelligence.demo --scenario pool-exhaustion --seed 3 --json out.json
python -m intelligence.evaluate --seeds 30           # -> intelligence/EVALUATION.md, evaluation.json
python -m pytest tests -q                            # 54 existing + 41 intelligence tests
# real LLM (server env only; credentials are never accepted from clients)
export OPSPILOT_LLM_PROVIDER=anthropic ANTHROPIC_API_KEY=...        # optional OPSPILOT_LLM_MODEL
# or a local pretrained model behind an OpenAI-style server:
export OPSPILOT_LLM_PROVIDER=openai_compat OPSPILOT_LLM_BASE_URL=http://localhost:11434/v1 OPSPILOT_LLM_MODEL=...
python -m intelligence.demo --llm env
```

API (same auth/environment rules as the rest of the backend; `operator` role needed to analyse): `GET /api/intelligence/scenarios`, `POST /api/intelligence/analyze {scenario, seed, useLlm}`.

## Scenarios

`pool-exhaustion`, `bad-deploy`, `provider-degraded`, `cache-saturation` (solvable, each with decoy changes); `ambiguous-no-telemetry`, `concurrent-faults`, `telemetry-blackout` (must abstain).
Same (scenario, seed) gives byte-identical reports (`reproducibilityHash`). Ground truth lives in the case and is read only by `evaluate.py` and the tests.

## Known limits (read these)

* The generator and the engine were written together; near-perfect scores on it say little about real systems. B2 (earliest anomaly) matches the engine's root-cause accuracy on single-cause scenarios here.
* Priors, K weights, thresholds and strategy efficacies are hand-set assumptions, not learned. Leader confidence is under-confident (ECE ~0.15).
* Compound incidents are detected and abstained on (A11); they are not decomposed into two diagnoses.
* The cache scenario shows the model's conservative recovery bar: the right action (scale out) is shown only as a partial mitigation because the assumed 70% efficacy does not reach the 2% SLO.
* Recovery is judged on the alert service's error rate only; latency and saturation SLOs are not modelled in the recovery criterion.
* The existing `app/` pipeline (catalog-bound scenarios, approvals, executor) is unchanged and is not yet wired to this engine; approval/execution of a recommended plan would go through it.
