# Intelligence engine: evaluation on synthetic incidents

> SYNTHETIC. 7 scenarios x 30 seeds = 210 runs with hidden ground truth. These numbers describe behaviour on this generator,
> not production accuracy. The simulator was deliberately given a simpler model than the generator, but both were written by the same author.

| Metric | Value |
|---|---|
| Root-cause correct AND proceeded (single-cause scenarios) | 1.0 |
| Engine proceeds on single-cause scenarios | 1.0 |
| Precision when proceeding (leader correct) | 1.0 |
| Correct abstention (scenarios where evidence cannot support a diagnosis) | 1.0 |
| Wrong-action rate (proceeded on wrong root, or when it should abstain) | 0.0 |
| Recommended strategy is appropriate per truth (no recommendation counts as a miss) | 0.75 |
| Recommendation OR labelled partial mitigation is appropriate | 0.958 |
| Blast radius precision / recall vs latent truth | 0.998 / 1.0 |
| Calibration: ECE / Brier of leader confidence | 0.153 / 0.083 |
| Baseline B1 (blame alerting service) accuracy | 0.0 |
| Baseline B2 (blame earliest anomaly) accuracy on single-cause scenarios | 1.0 |
| Baseline B2 wrong-action rate (it never abstains) | 0.429 |

Reading this honestly: on single-cause scenarios in this generator a naive earliest-anomaly rule also finds the root, so root-cause accuracy there is not where
the engine earns its keep. The differences are abstention on ambiguous, concurrent and blind incidents, evidence-backed explanations, and ranked, simulated recovery options.

## Per scenario

| Scenario | Proceed rate | Correct when proceeding | Right action recommended | Abstention rules seen |
|---|---|---|---|---|
| pool-exhaustion | 1.0 | 1.0 | 1.0 | - |
| bad-deploy | 1.0 | 1.0 | 1.0 | - |
| provider-degraded | 1.0 | 1.0 | 1.0 | - |
| cache-saturation | 1.0 | 1.0 | 0.0 | - |
| ambiguous-no-telemetry | 0.0 | None | None | A1, A9, A11, A12 |
| concurrent-faults | 0.0 | None | None | A11 |
| telemetry-blackout | 0.0 | None | None | A1, A2, A3, A4, A5, A6, A7, A8, A10 |

## Misses

- none
