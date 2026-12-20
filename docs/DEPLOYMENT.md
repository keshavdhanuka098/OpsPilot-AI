# OpsPilot AI: running and deploying

## What this build is (read first)

- **All telemetry and infrastructure are synthetic.** The backend runs 9 scripted scenarios with known ground truth.
  Every execution is `mode: "simulated"` and the UI says so. Nothing real is monitored or changed.
- Agents, evidence scoring, graph analysis, counterfactual simulation, safety policy, approvals, audit chain, memory
  and reports are real code paths. Only the data source and the "infrastructure" are simulated.
- **TrueFoundry approval (optional, NOT yet verified live)**: with `OPSPILOT_APPROVAL_BACKEND=truefoundry` a human decides in TrueFoundry's
  documented MCP Tool Approval. OpsPilot sends a gated MCP `tools/call` through the TrueFoundry MCP Gateway, re-sends it until the human has decided,
  and its own `/mcp` endpoint re-verifies everything before anything runs. There is **no webhook** and no decision callback: TrueFoundry documents
  none. It is unit-tested against a mocked gateway only. See [TRUEFOUNDRY.md](TRUEFOUNDRY.md) and [TRUEFOUNDRY_LIVE_TEST.md](TRUEFOUNDRY_LIVE_TEST.md).
  Use `OPSPILOT_APPROVAL_BACKEND=local` unless you have run the live test.
- The zip contained no backend; `backend/` was written for this project.

## Run locally

```bash
# backend (Python 3.11+)
cd backend && pip install -r requirements.txt
uvicorn app.main:app_factory --factory --port 8000

# frontend
cd frontend
cp .env.example .env.local      # VITE_API_BASE_URL=http://localhost:8000
npm install && npm run dev      # http://localhost:5173
```

Without `VITE_API_BASE_URL` the frontend uses its labelled demo provider (Simulation only).

## Backend environment variables

| Variable | Default | Meaning |
|---|---|---|
| `OPSPILOT_DB` | `opspilot.db` | SQLite file (incidents, approvals, executions, memory, audit) |
| `OPSPILOT_DATASET_DB` | bundled `backend/data/teammate/teammate_incidents.db` | Optional, read-only teammate evidence database. **Never** set it to the same file as `OPSPILOT_DB`; see [DATASET_INTEGRATION.md](DATASET_INTEGRATION.md) |
| `OPSPILOT_STEP_DELAY` | `0.5` | Seconds of pacing between pipeline steps (0 for tests) |
| `OPSPILOT_TOOL_TIMEOUT` / `_TOOL_RETRIES` | see `config.py` | Tool timeout, retries (read-only tools only) |
| `OPSPILOT_CONFIDENCE_THRESHOLD` | `0.60` | Below this, or on any abstention rule, the system abstains |
| `OPSPILOT_AUTH_MODE` | `dev` | `dev` = unauthenticated admin; `token` = bearer tokens |
| `OPSPILOT_TOKENS` | | `user:role:token,...` roles: viewer < operator < approver < admin |
| `OPSPILOT_FOUR_EYES` | on in token mode | Requester cannot approve their own request |
| `OPSPILOT_APPROVAL_BACKEND` | `local` | `local` or `truefoundry` |
| `OPSPILOT_APPROVAL_TTL` | `1800` | Approval lifetime (s); approvals are single-use and bound to the action hash |
| `TRUEFOUNDRY_MCP_GATEWAY_URL` | | truefoundry only: MCP endpoint of the OpsPilot server **as exposed by the TrueFoundry gateway** (copy it from the TrueFoundry UI) |
| `TRUEFOUNDRY_API_TOKEN` | | truefoundry only: token of the OpsPilot **service** identity. Secret |
| `TRUEFOUNDRY_MCP_TOOL_NAME` | `opspilot_execute_recovery` | Tool name as the gateway exposes it (a virtual server may prefix it) |
| `OPSPILOT_MCP_SERVER_TOKEN` | | truefoundry only: random secret, at least 24 characters. The gateway sends it to `/mcp` as `Authorization: Bearer ...`; `/mcp` refuses everything without it. Secret |
| `TRUEFOUNDRY_POLL_INTERVAL` | `5` | Seconds between re-sends of the gated call while an approval is pending |
| `TRUEFOUNDRY_REQUEST_TIMEOUT` | `15` | Seconds per gateway request |
| `TRUEFOUNDRY_MAX_FAILURES` | `3` | Consecutive gateway failures before the approval is failed closed and the incident escalated |
| `TRUEFOUNDRY_ASSERT_ONCE_VALIDITY` | `0` | Set `1` only after configuring the policy as count-based, count 1. Startup refuses truefoundry mode otherwise |
| `TRUEFOUNDRY_ASSERT_REQUESTER_NOT_APPROVER` | `0` | Set `1` only after confirming the OpsPilot service identity has no MCP Server Approver role and is not a tenant admin. Startup refuses truefoundry mode otherwise |

`truefoundry` mode also requires `OPSPILOT_AUTH_MODE=token`. Copy `backend/.env.example` to `backend/.env` (the backend reads the process
environment and does not load `.env` itself; use `set -a; . ./.env; set +a` or your process manager).
**All TrueFoundry variables are server-side secrets or settings. None may be a `VITE_` variable**: Vite publishes every `VITE_*` value to the browser.
| `OPSPILOT_CORS_ORIGINS` | localhost:5173/4173 | Comma-separated |

**`dev` auth mode is for local use only.** For any shared deployment set `OPSPILOT_AUTH_MODE=token`,
put the backend behind TLS, and enter the token in Settings (kept in session storage).

## Frontend build variables

`VITE_API_BASE_URL`, `VITE_WS_BASE_URL` (optional), `VITE_REQUEST_TIMEOUT_MS` (optional). They are inlined at build time.

## Verify

```bash
(cd frontend && npm run typecheck && npm test && npm run build)   # frontend
cd backend && python -m pytest -q                       # backend tests (TrueFoundry ones run against a MOCK gateway)
python -m bench.run --repeats 5                         # benchmarks -> bench/RESULTS.md, results.json
# E2E (backend on :8077, in `frontend/`: `VITE_API_BASE_URL=http://localhost:8077 npm run build`, `npx vite preview --port 4173`)
node e2e/lifecycle.mjs
```

## Benchmarks: how to read them

`backend/bench/RESULTS.md` is generated, not hand-written. Metrics are computed on the 9 synthetic scenarios against
two documented baselines (page-owner, hottest-node). Caveats stated in that file apply: the standard scenario world
shares the propagation model with the simulator, so recovery numbers are optimistic by construction; MTTD is
compute-time only; none of this measures production accuracy.

## TrueFoundry approval flow (real, documented behaviour only)

1. The agents recommend a strategy. OpsPilot creates an approval ticket (`queued`), bound to incident, strategy and action hash.
2. The coordinator sends a gated `tools/call` for `opspilot_execute_recovery` through the TrueFoundry MCP Gateway. The gateway holds it and answers with
   a **successful** result whose `_meta.approval_status` is `pending` (plus `_meta.approval_request_id`). The ticket is `pending` and the UI says "Waiting for TrueFoundry approval".
3. A human with the **MCP Server Approver** role approves or denies in TrueFoundry. OpsPilot can neither approve, reject nor execute for them.
4. OpsPilot re-sends the identical call every `TRUEFOUNDRY_POLL_INTERVAL` seconds. After approval the gateway forwards it to OpsPilot's `/mcp`, whose handler
   re-verifies ticket, expiry, single use, in-flight state, request id and action hash, and only then starts the (simulated) execution.
   After a denial or expiry the next call raises a **new** request, which OpsPilot treats as "not approved": ticket `rejected`, nothing runs, incident escalated.
5. Cancel is local: it stops OpsPilot's polling but leaves the request pending in TrueFoundry, where an approver should deny it.

Only one TrueFoundry approval is in flight at a time. Setup: [TRUEFOUNDRY.md](TRUEFOUNDRY.md). Live verification: [TRUEFOUNDRY_LIVE_TEST.md](TRUEFOUNDRY_LIVE_TEST.md).
