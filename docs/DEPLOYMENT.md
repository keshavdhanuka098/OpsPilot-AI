# OpsPilot AI: running and deploying

## What this build is (read first)

- **All telemetry and infrastructure are synthetic.** The backend runs 9 scripted scenarios with known ground truth.
  Every execution is `mode: "simulated"` and the UI says so. Nothing real is monitored or changed.
- Agents, evidence scoring, graph analysis, counterfactual simulation, safety policy, approvals, audit chain, memory
  and reports are real code paths. Only the data source and the "infrastructure" are simulated.
- **TrueFoundry approval adapter**: the webhook payload contract (`POST /api/approvals/webhook/truefoundry`, HMAC-signed)
  is an assumption. It was not verified against a live TrueFoundry deployment. Use `OPSPILOT_APPROVAL_BACKEND=local`
  unless you have validated the contract.
- The zip contained no backend; `backend/` was written for this project.

## Run locally

```bash
# backend (Python 3.11+)
cd backend && pip install -r requirements.txt
uvicorn app.main:app_factory --factory --port 8000

# frontend
cp .env.example .env.local      # VITE_API_BASE_URL=http://localhost:8000
npm install && npm run dev      # http://localhost:5173
```

Without `VITE_API_BASE_URL` the frontend uses its labelled demo provider (Simulation only).

## Backend environment variables

| Variable | Default | Meaning |
|---|---|---|
| `OPSPILOT_DB` | `opspilot.db` | SQLite file (incidents, approvals, executions, memory, audit) |
| `OPSPILOT_STEP_DELAY` | `0.5` | Seconds of pacing between pipeline steps (0 for tests) |
| `OPSPILOT_TOOL_TIMEOUT` / `_TOOL_RETRIES` | see `config.py` | Tool timeout, retries (read-only tools only) |
| `OPSPILOT_CONFIDENCE_THRESHOLD` | `0.60` | Below this, or on any abstention rule, the system abstains |
| `OPSPILOT_AUTH_MODE` | `dev` | `dev` = unauthenticated admin; `token` = bearer tokens |
| `OPSPILOT_TOKENS` | | `user:role:token,...` roles: viewer < operator < approver < admin |
| `OPSPILOT_FOUR_EYES` | on in token mode | Requester cannot approve their own request |
| `OPSPILOT_APPROVAL_BACKEND` | `local` | `local` or `truefoundry` |
| `OPSPILOT_APPROVAL_TTL` | `1800` | Approval lifetime (s); approvals are single-use and bound to the action hash |
| `TRUEFOUNDRY_APPROVAL_URL`, `_API_TOKEN`, `_WEBHOOK_SECRET` | | Only for the truefoundry backend |
| `OPSPILOT_CORS_ORIGINS` | localhost:5173/4173 | Comma-separated |

**`dev` auth mode is for local use only.** For any shared deployment set `OPSPILOT_AUTH_MODE=token`,
put the backend behind TLS, and enter the token in Settings (kept in session storage).

## Frontend build variables

`VITE_API_BASE_URL`, `VITE_WS_BASE_URL` (optional), `VITE_REQUEST_TIMEOUT_MS` (optional). They are inlined at build time.

## Verify

```bash
npm run typecheck && npm test && npm run build          # frontend
cd backend && python -m pytest tests -q                 # 54 backend tests
python -m bench.run --repeats 5                         # benchmarks -> bench/RESULTS.md, results.json
# E2E (backend on :8077, `VITE_API_BASE_URL=http://localhost:8077 npm run build`, `npx vite preview --port 4173`)
node e2e/lifecycle.mjs
```

## Benchmarks: how to read them

`backend/bench/RESULTS.md` is generated, not hand-written. Metrics are computed on the 9 synthetic scenarios against
two documented baselines (page-owner, hottest-node). Caveats stated in that file apply: the standard scenario world
shares the propagation model with the simulator, so recovery numbers are optimistic by construction; MTTD is
compute-time only; none of this measures production accuracy.
