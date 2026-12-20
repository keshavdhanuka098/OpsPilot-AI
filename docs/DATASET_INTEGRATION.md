# Evidence database integration (teammate's SQLite)

A teammate supplied a synthetic incident database (`opspilot.db`, `schema.sql`, `create_db.py`). It is integrated **side by side and read-only**.
Nothing in the existing application database, API contracts, incident memory, audit chain or approval workflow was changed.

> **Everything here is synthetic.** The data comes from a seeded generator. Nothing real is monitored. The eight-incident evaluation is a behavioural
> check of the integration, **not** a statistically meaningful accuracy measurement, and must not be quoted as one.

## Architecture

```
backend/data/teammate/teammate_incidents.db   original file, byte-identical (SHA-256 in MANIFEST.sha256), opened mode=ro
        |                                       never OPSPILOT_DB, never merged, never written
        v
backend/datasets/repository.py
   TelemetryRepository   services, dependencies, incidents, metrics, logs, alerts, deployments, config_changes, traces, incident_demand
                         ground_truth / incident_memory / simulated_faults are DENIED by a SQLite authorizer (not just by convention)
   EvaluationRepository  ground_truth (+ ids only). Imported by datasets/evaluate.py and nothing else (a test enforces it)
        |
        +-- adapter.py        rows -> existing engine types (Topology, TelemetrySource, alert). Missing data = SourceUnavailable (a gap)
        +-- validation.py     schema, integrity, relationships, missing records, edge-direction ambiguity
        +-- analysis.py       runs the EXISTING intelligence engine (analyze_incident), unchanged
        +-- predictive_overlap.py   overlap-only Predictive Recovery compatibility report
        +-- evaluate.py       ground-truth comparison, separate module, CLI only
```

The application database (`OPSPILOT_DB`, default `opspilot.db`) is untouched. The two databases cannot be shared: both define an `incidents` table with different
columns, and pointing the application at the teammate file crashes it at start-up (`no such column: incident_id`; reproduced in `tests/test_datasets.py`).

### API (all additive)

| Endpoint | Role | Purpose |
|---|---|---|
| `GET /api/datasets/status` | viewer | availability, SHA-256, validation issues. `503`/`available:false` if the file is absent; the rest of the app is unaffected |
| `GET /api/datasets/incidents` | viewer | list stored incidents (refuses if validation has errors) |
| `POST /api/datasets/incidents/{id}/analyze` | operator | run the existing intelligence engine; read-only; writes one `dataset.analyzed` audit event |
| `GET /api/datasets/incidents/{id}/predictive-compatibility` | viewer | overlap-only Predictive Recovery report |

There is **no endpoint that serves ground truth or evaluation results**; evaluation is a CLI (`python -m datasets.evaluate`), consistent with the existing rule that truth is never served.

## Mapping (datasets/mapping.py, datasets/adapter.py)

| Item | Treatment |
|---|---|
| Service ids | The engine is given the DB's own ids (`order_svc`, ...); no renaming. Only the six-service catalogue overlap is mapped (below) |
| `error_rate` | fraction x 100 -> percent |
| `latency_ms` | used as the engine's latency metric. **The DB does not say which percentile** |
| `utilization` | x 100 -> saturation percent, **not clamped** (79 samples exceed 1.0). Only 4 services have it |
| `rps`, probes, previous deploy version | not in the DB: reported as gaps, never filled |
| Config changes | `previous_ref` is the DB's recorded `old_value` |
| Roles | from `services.type`; no `user_facing` role is assigned (the DB has no such marker) |
| Edges | see "Open questions" |
| Alert | earliest CRITICAL alert (else earliest); threshold parsed from its text; observed = median of last 3 samples; an unparseable alert is **refused** |
| `t_detect` | last stored sample (retrospective analysis; the engine needs >= 36 points) |
| Timestamps | naive strings read as UTC |

## Validation

`datasets/validation.py` reports `error` / `warning` / `info` items and the service refuses to analyse a database with any error:
incompatible schema (missing tables or columns), SQLite integrity and foreign-key checks, dangling service/incident references, dependency self-loops, incidents with no
metrics or alerts, invalid time windows, records outside the window, incomplete or absent metric series (INC-006/007 contain deliberate gaps; they are reported, not hidden),
bundled-file checksum drift, and ambiguous edges. Ground-truth references are validated separately in `datasets/evaluate.py`.

## Open questions (teammate confirmation not available): preserved, not guessed

| Question | What was done |
|---|---|
| Direction/meaning of `sync_job -> db_pool` | The edge touches a batch job, so its direction cannot be read off the data. **Excluded** from the topology and listed in every result (`dataset.excludedEdges`). Not converted into a "contention" edge |
| `order_svc -> payment_gw` | Not in the original question list: one trace agrees with the DB convention and one contradicts it. **Excluded** and listed |
| Edge convention for the other 20 edges | DB `from -> to` read as provider -> consumer. 10 are corroborated by traces (no contradictions); 10 have no trace containing both services, so the convention is applied and flagged `convention` |
| Latency percentile, timezone | Documented assumptions (see Mapping); the analysis only uses relative times |
| Repeated deployment timestamps (`payment_gw v1.9.2` appears at two dates in two incidents), `root_cause_service = 'unknown'` (INC-006) | Change history is used per incident only, never merged globally; `unknown` is accepted solely for an abstain case |

To record a confirmed answer, add it to `EDGE_RESOLUTIONS` in `datasets/mapping.py` (`"contention"` or `"exclude"`); a test shows the resolution is honoured. **The edge exclusions
matter:** they make the engine abstain on four incidents it would otherwise have reasoned about differently, so confirming them with the teammate is the single most useful next step.

## Predictive Recovery: overlap only

Predictive Recovery is **not refactored** and the six-service catalogue (`app/catalog.py`) is unchanged. `GET .../predictive-compatibility` reports, per incident:

* the six overlapping services (`sync_job`, `db_pool`, `inventory_api`, `order_svc`, `payment_gw`, `checkout`) and which of the three metrics the platform's stress model needs
  (latency, error rate, utilization) the DB actually has. Only `db_pool` has all three, so the platform would treat the other five as *unknown*, as it does for any service without telemetry;
* each catalogue edge: `confirmed` / `convention` / `ambiguous` / `catalogue_only`; DB edges between overlapping services that the catalogue does not have
  (`order_svc -> payment_gw`) are listed but **not added**;
* **10 unsupported services** (`auth_svc`, `card_network`, `cart_svc`, `catalog_svc`, `message_queue`, `notification_svc`, `recommendation_svc`, `redis_cache`, `search_svc`, `shipping_svc`);
* **no recovery-action data**: the DB has no candidate actions, efficacy, preconditions or rollback information. `correct_fix` labels are evaluation-only and unreachable here.

Result for all eight incidents: `eligible: false`. Predictive Recovery was **not run** on dataset incidents, and no figure is estimated for them. Its behaviour on the built-in scenarios is unchanged (existing tests pass).

## Evaluation (datasets/evaluate.py)

```
cd backend && python -m datasets.evaluate        # writes datasets/EVALUATION.md and datasets/evaluation.json
```

Rules: primary and secondary root causes are scored separately (INC-005's missing secondary never turns a correct primary into a miss); a correct abstention, and an abstention where
the right action is "no action" (INC-008), are valid; an abstention where an action was expected is reported as *conservative abstain* (neither wrong nor a success);
confidence bands are shown, not scored; the engine's abstention *reason* is not checked.

Latest generated result (this run, these 8 cases): 0 correct proceeds, **0 wrong proceeds**, 6 conservative abstains, 1 correct abstain (INC-006), 1 valid no-action abstain (INC-008);
the leading hypothesis named the true root service on 2 of the 6 act-expected incidents (INC-004, INC-005). On INC-004 and INC-005 the engine abstained only because the database has no
probe data (rule A4, insufficient independent evidence). INC-005's secondary cause (`message_queue`) was not considered. **These counts are not an accuracy estimate.**
Nothing was tuned against these labels. An earlier throwaway probe that treated both ambiguous edges as provider -> consumer produced different outcomes, which shows the sensitivity to that unconfirmed choice
and is why it was not adopted.

## Limitations

* Synthetic, single-author, n = 8, one run each. No statistical claim is possible.
* Ambiguous edges are excluded, which weakens causal reasoning through them until confirmed.
* The engine's fixed 30-point baseline overlaps early fault onsets in some incidents (onsets at minute 14-30); the engine was deliberately not modified.
* Predictive Recovery cannot run on dataset incidents (see above). The frontend has no dataset screens; the API is the interface.
* `incident_memory` (INC-P01..P08) is not imported: it mirrors the evaluation incidents and would leak into similar-incident retrieval.
  `simulated_faults` (fault-injection notes) is not used.
* Tested on Linux only. The Windows instructions in the README use standard cross-platform Python/SQLite APIs (`pathlib`, SQLite URI) but have not been executed on Windows.
