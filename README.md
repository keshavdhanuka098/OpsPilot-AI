# OpsPilot AI

An incident-response and resilience console: multi-agent investigation, blast-radius analysis, counterfactual recovery planning,
human-gated recovery, and a Prevention Mode that looks for weaknesses before they cause incidents.

> **Read this first: what this build is.**
> All telemetry and infrastructure are **synthetic**. The backend runs 9 scripted scenarios with known ground truth, and every execution is
> `mode: "simulated"` (the UI says so). Nothing real is monitored or changed. The agents, evidence scoring, graph analysis, counterfactual simulation,
> safety policy, approvals, audit chain, memory and reports are real code paths; only the data source and the "infrastructure" are simulated.
>
> The optional **TrueFoundry approval backend** is implemented and unit-tested against a *mocked* gateway. It has **not** been verified against a
> live TrueFoundry tenant. See [TrueFoundry approvals](#truefoundry-approvals-optional-not-yet-verified-live).

## Contents

1. [Quick start](#quick-start)
2. [Repository layout](#repository-layout)
3. [Configuration](#configuration)
4. [Frontend](#frontend)
5. [Backend](#backend)
6. [Approvals](#approvals)
7. [TrueFoundry approvals](#truefoundry-approvals-optional-not-yet-verified-live)
8. [Prevention Mode](#prevention-mode)
9. [Intelligence engine and predictive recovery](#intelligence-engine-and-predictive-recovery)
10. [Evidence database (teammate SQLite)](#evidence-database-teammate-sqlite)
11. [Windows setup (PowerShell)](#windows-setup-powershell)
12. [Testing](#testing)
13. [Documentation index](#documentation-index)

## Quick start

Frontend only (labelled demo data, Simulation environment only):

```bash
cd frontend
npm install
npm run dev          # http://localhost:5173
```

With the backend (Python 3.11+):

```bash
# terminal 1: backend
cd backend
pip install -r requirements.txt
uvicorn app.main:app_factory --factory --port 8000

# terminal 2: frontend
cd frontend
cp .env.example .env.local        # sets VITE_API_BASE_URL=http://localhost:8000
npm install
npm run dev
```

Other frontend scripts: `npm run build` (typecheck + production build), `npm run preview` (serve the build), `npm run typecheck`, `npm test`.

> `dev` auth mode (the default without `OPSPILOT_TOKENS`) is for local use only. For any shared deployment use token auth and TLS:
> [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md).

## Repository layout

| Path | Contents |
|---|---|
| `frontend/` | React + TypeScript frontend (Vite): `src/`, `public/`, configs, `package.json` |
| `frontend/src/brand`, `frontend/public/logo` | OP monogram geometry, React logo components, generated wordmark outlines, SVG logo set |
| `frontend/src/boot` | Cinematic loader (`LoadingScreen`), time-based `progress.ts`, `BootContext`, `readiness.ts` |
| `frontend/src/landing` | Landing page: hero, problem cascade, intelligence, recovery, safety, architecture, final CTA |
| `frontend/src/services` | Config, http client, API contract (`api.ts`), the `ops.ts` adapter, `demo/` provider |
| `frontend/src/types`, `frontend/src/stores`, `frontend/src/hooks` | Domain types, Zustand stores, TanStack Query hooks |
| `frontend/src/components/ui`, `frontend/src/components/app`, `frontend/src/components/graph` | shadcn-style primitives (Radix + cva), app shell and shared widgets, React Flow graph |
| `frontend/src/pages` | The application screens |
| `frontend/src/prevention` | Self-contained Prevention Mode module |
| `backend/app` | FastAPI backend: platform, agents pipeline, approvals, safety policy, MCP server, TrueFoundry coordinator |
| `backend/intelligence` | Evidence-driven analysis engine and predictive recovery |
| `backend/datasets` | Read-only adapter for the teammate's evidence database: mapping, validation, analysis, overlap-only predictive report, separate evaluation module |
| `backend/data/teammate` | The teammate's original database (byte-identical, `MANIFEST.sha256`), generator and schema |
| `backend/tests`, `backend/bench` | Backend tests; benchmarks (`RESULTS.md` is generated) |
| `backend/live` | Live TrueFoundry check (`live_check.py`, skipped unless `TF_LIVE=1`) |
| `docs/` | Deployment, TrueFoundry, intelligence, predictive recovery, Prevention Mode |
| `e2e/` | End-to-end lifecycle script |

## Configuration

**Frontend (browser build)**: `frontend/.env.example` → `.env.local`. Vite inlines every `VITE_*` variable into the public bundle, so **never put a secret in one**.

| Variable | Meaning |
|---|---|
| `VITE_API_BASE_URL` | Backend base URL, no trailing slash. Unset = no backend: the labelled demo provider is used, Simulation only |
| `VITE_WS_BASE_URL` | Optional. Defaults to the API base with a `ws(s)` scheme |
| `VITE_REQUEST_TIMEOUT_MS` | Optional per-request timeout (default 15000) |
| `VITE_PREVENTION_PROVIDER` | `mock` (default, in-browser engine) or `http` (typed client for `/api/prevention/*`, which does not exist yet) |
| `VITE_OPSPILOT_API_URL` | Optional override for the Prevention `http` provider |

**Backend (server side)**: `backend/.env.example` → `backend/.env`. The backend reads the process environment (it does not load `.env` itself).
Every variable, including the TrueFoundry ones, is documented in [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md).
**None of the TrueFoundry or token variables may ever be a `VITE_` variable.**

## Frontend

Routes (one persistent layout): `/command-centre`, `/incidents[/:id]`, `/dependencies`, `/recovery`, `/prevention/*`, `/agents`, `/memory`, `/reports`, `/settings`.

### Data honesty rules

- `frontend/src/services/ops.ts` is the only adapter. Each call resolves to **live**, **demo** or **disconnected**.
  - `VITE_API_BASE_URL` set (and Settings not forcing demo) → live. Failures render as error states with Retry. **Live data is never replaced by demo data.**
  - No backend, or demo forced → demo provider, **Simulation environment only**. Every response is stamped with a `DataSource`; pages show a "Demo data" badge and the app shows a persistent banner.
  - Staging / Production without a backend → "not connected" empty state. Nothing is shown or implied.
- Reloading always starts in Simulation.
- Risky recovery needs a backend approval. With the local backend, `Execute` stays locked until `POST /api/approvals` returns `approved`, and
  `POST /api/recovery/execute` carries the `approvalId`. The demo provider enforces the same rule (HTTP 403 otherwise). Strategies blocked by safety policy
  cannot be approved or executed. With the TrueFoundry backend the UI has no Approve, Reject or Execute at all ([below](#approvals)).
- Demo analytics are deterministic sample series, not measurements, and are never compared to external benchmarks.

Demo scenarios: *pool exhaustion* (confident, full recovery path) and *intermittent checkout timeouts* (agents abstain, one agent fails after retries, a service is `unknown`).

### API contract (`frontend/src/services/api.ts`)

| Endpoint | Method |
|---|---|
| `/api/dashboard` | `getDashboard` |
| `/api/incidents/simulate` | `simulateIncident` |
| `/api/incidents/{id}` | `getIncident` |
| `/api/incidents/{id}/evidence` | `getEvidence` |
| `/api/dependencies[?incident=]` | `getDependencies` |
| `/api/simulations` | `runSimulations` |
| `/api/approvals` | `submitApproval` (`decision`: `request` \| `approve` \| `reject` \| `cancel`) |
| `/api/recovery/execute` | `executeRecovery` |
| `/api/reports/{id}?from&to` | `getReport` |
| `WS /ws/incidents/{id}` | `useIncidentStream` (messages trigger query refresh) |

Additions beyond the original brief: `GET /api/incidents/scenarios`, `GET /api/incidents/{id}/workflow`, `GET /api/memory`, `GET /api/memory/{id}/similar`, `GET /api/health`.
The live HTTP client sends `X-OpsPilot-Environment`.

### Cinematic loader

`frontend/src/boot/LoadingScreen.tsx` plays a 7-second infrastructure command-centre sequence built from the original logo geometry (`frontend/src/brand`).
Scene parts live in `frontend/src/boot/scene/`; all choreography is declarative CSS on one clock in `frontend/src/boot/loader.css`.

| Time | Scene |
|---|---|
| 0–1s | Dark hall lights up (fog, floor reflection, light sweep) |
| 1–2s | Original logo strokes itself in, then the metallic fill resolves |
| 2–3s | Infrastructure nodes and connections activate in dependency order |
| 3–4s | Health, services and incident panels animate; detection comes online |
| 4–5s | A scan beam crosses the dependency graph; root cause is isolated |
| 5–6s | Recovery and prevention checks become ready |
| 6–7s | Logo pulses once, progress completes, the loader fades into the app |

Honesty rules for the loader:

- The panels show scripted, illustrative metrics and are labelled "Demo" / "Preview metrics · illustrative, not live data".
- The 7 seconds is choreography only. `frontend/src/boot/readiness.ts` tracks what the first screen really needs (fonts, the route chunk, first dashboard data when a provider is available).
  Until those settle, progress is held at 95% and the message reads "Waiting for …". "System ready" and 100% appear only after they have. A failed task completes the bar but says
  "Opening with limited data". After 15s of waiting past the sequence the loader continues with a "limited data" message.
- `prefers-reduced-motion` shows the finished scene with no animation; progress and messages still follow real readiness.
- Below 1024px the side panels become a row of status chips; labels and glass blur are reduced on small screens.
- Essential backend data: call `useBoot().holdEssential()` while must-have data loads and call the returned function when it lands. If the loader finishes first, `AppLoading` is shown.

### Typography

Display: Bodoni Moda · Body: Plus Jakarta Sans (variable) · Mono: IBM Plex Mono. Set in `frontend/tailwind.config.js` and imported in `frontend/src/main.tsx`. The logo wordmark is outlined artwork.

## Backend

A FastAPI service (`backend/app`) that runs scripted synthetic incidents through an agent pipeline: telemetry collection, dependency analysis, evidence-driven
hypotheses with confidence and abstention, counterfactual strategy simulation, safety policy, human approval, simulated execution with verification and rollback,
a hash-chained audit log, incident memory and reports. State is stored in SQLite (`OPSPILOT_DB`).

Run, auth modes, environment variables and benchmarks: [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md).

## Approvals

OpsPilot never executes a risky recovery without an approval that the backend itself recorded. Nothing the frontend sends, and nothing an LLM returns, can mark an approval as approved.

| Backend (`OPSPILOT_APPROVAL_BACKEND`) | Who decides | How |
|---|---|---|
| `local` (default) | An authenticated OpsPilot user with the `approver` role (four-eyes: the requester cannot approve their own request) | `POST /api/approvals` |
| `truefoundry` | A human in TrueFoundry with the **MCP Server Approver** role | TrueFoundry's documented MCP Tool Approval; OpsPilot cannot approve, reject or execute on their behalf |

Approvals are single-use, expire, and are bound to a hash of the exact action and its rollback plan.

## TrueFoundry approvals (optional, not yet verified live)

`OPSPILOT_APPROVAL_BACKEND=truefoundry` hands the approval decision to TrueFoundry's documented MCP Tool Approval:

1. OpsPilot creates an approval ticket and sends a gated MCP `tools/call` (`opspilot_execute_recovery`) through the TrueFoundry MCP Gateway.
2. The gateway holds the call and answers with a **successful** result whose `_meta.approval_status` is `pending`. The UI shows "Waiting for TrueFoundry approval".
3. A human approves or denies in TrueFoundry.
4. OpsPilot re-sends the identical call until the gateway releases it to OpsPilot's own `/mcp` endpoint, which re-verifies ticket, expiry, single use, in-flight state,
   request id and action hash before starting the (simulated) execution. After a denial or expiry the gateway raises a *new* request, which OpsPilot treats as "not approved":
   nothing runs and the incident is escalated.

**There is no webhook and no decision callback**: TrueFoundry documents none, so none exists here. The OpsPilot UI cannot approve, reject or execute TrueFoundry-backed approvals
(its "Cancel request" is local only). Only one approval is in flight at a time, because TrueFoundry grants are per requester and tool, not per arguments.

All TrueFoundry settings are server-side only (`backend/.env.example`), and **none may be a `VITE_` variable**.

| Document | Purpose |
|---|---|
| [docs/TRUEFOUNDRY.md](docs/TRUEFOUNDRY.md) | Configure the workspace, register the MCP server, create the policy, grant roles; architecture, safety layers, known limits, every UNVERIFIED item |
| [docs/TRUEFOUNDRY_LIVE_TEST.md](docs/TRUEFOUNDRY_LIVE_TEST.md) | Runbook and pass/fail criteria for verifying against a real tenant with `backend/live/live_check.py` (skipped unless `TF_LIVE=1`) |

## Prevention Mode

Where recovery reacts to incidents, Prevention Mode looks for weaknesses before they happen. It is in the sidebar (`/prevention`) and found by global search.

Sections: Overview, Resilience score, Scenario lab, Digital twin (React Flow), Weaknesses (single-point-of-failure detector), Cascade forecast, Recommendations,
What-if simulator, **Disaster rehearsal** and Report (HTML / Markdown / JSON download).

Try it: **Prevention Mode → Disaster rehearsal → Run disaster rehearsal**. It picks the costliest scenario and the best fix, then replays twelve computed steps:
inject, propagate, impact, weaknesses, recommendations, fix applied to a separate copy, same failure rerun, comparison, report.

- **Self-contained module:** everything is in `frontend/src/prevention/` and talks to a single `PreventionApi` interface. The rest of the app only gains a nav entry, a lazy route
  (`frontend/src/app/nav.ts`, `frontend/src/App.tsx`), two colour tokens and one CSS animation.
- **Data honesty:** always a simulation of a synthetic topology. It is **independent of the Simulation / Staging / Production selector** and never presents its output as live.
  Every screen and the report are labelled simulated.
- **Providers:** `mock` (default) runs the deterministic engine in the browser. `http` is a typed client for `/api/prevention/*` (`VITE_PREVENTION_PROVIDER=http`); those backend
  endpoints do not exist yet and it has not been run against a real server.

Architecture, the simulation model, the endpoint contract and Pydantic notes: [docs/PREVENTION_MODE.md](docs/PREVENTION_MODE.md).

## Intelligence engine and predictive recovery

- **Intelligence engine:** evidence-driven multi-agent analysis with hypotheses, confidence, abstention, NetworkX blast radius and counterfactual strategy ranking.
  Synthetic only; nothing is executed. [docs/INTELLIGENCE_ENGINE.md](docs/INTELLIGENCE_ENGINE.md)
- **Predictive Recovery Intelligence:** the Recovery page compares at least three strategies in best / expected / worst cases with NetworkX cascade and problem-transfer analysis.
  Simulated estimates only. [docs/PREDICTIVE_RECOVERY.md](docs/PREDICTIVE_RECOVERY.md)

## Evidence database (teammate SQLite)

A teammate's synthetic incident database is bundled in `backend/data/teammate/` and used **read-only, side by side** with the application database. It is never modified or merged;
ground truth is reachable only from the separate evaluation module. Four additive endpoints: `GET /api/datasets/status`, `GET /api/datasets/incidents`,
`POST /api/datasets/incidents/{id}/analyze`, `GET /api/datasets/incidents/{id}/predictive-compatibility`.

* Predictive Recovery integration is **overlap-only**: it reports compatibility and blockers and does **not** run on dataset incidents (no recovery-action data; 5 of 6 catalogue services lack metrics).
* Two dependency edges whose direction cannot be determined are **excluded, not guessed**, pending teammate confirmation.
* Evaluation (`python -m datasets.evaluate`) covers 8 synthetic incidents and is **not** a statistically meaningful accuracy measure.

Details, mapping, open questions and limitations: [docs/DATASET_INTEGRATION.md](docs/DATASET_INTEGRATION.md).

## Windows setup (PowerShell)

Prerequisites: Python 3.11+ (`py -3.11 --version`) and Node.js 20 or newer (`node -v`; the build here was verified on Node 22). Not yet executed on Windows by the authors; the commands use only cross-platform tooling.

```powershell
# 1. Extract the zip, then:
cd .\opspilot

# 2. Backend: virtual environment, dependencies, tests
cd backend
py -3.11 -m venv .venv
.\.venv\Scripts\Activate.ps1          # if blocked: Set-ExecutionPolicy -Scope Process -ExecutionPolicy Bypass
python -m pip install -r requirements-dev.txt
python -m pytest -q                      # expects: all tests pass

# 3. Evaluate the evidence database (writes datasets\EVALUATION.md and evaluation.json)
python -m datasets.evaluate

# 4. Run the backend (leave this window open)
uvicorn app.main:app_factory --factory --port 8000
```

In a **second** PowerShell window:

```powershell
cd .\opspilot\frontend
Copy-Item .env.example .env.local        # VITE_API_BASE_URL=http://localhost:8000
npm ci
npm run build                            # production build
npm run dev                              # http://localhost:5173
```

Try the evidence database (third window or the same one after the backend is up):

```powershell
Invoke-RestMethod http://localhost:8000/api/datasets/status
Invoke-RestMethod http://localhost:8000/api/datasets/incidents
Invoke-RestMethod -Method Post http://localhost:8000/api/datasets/incidents/INC-002/analyze | ConvertTo-Json -Depth 6
Invoke-RestMethod http://localhost:8000/api/datasets/incidents/INC-001/predictive-compatibility | ConvertTo-Json -Depth 6
```

Optional: use another copy of the evidence database (never the application database):

```powershell
$env:OPSPILOT_DATASET_DB = "C:\data\teammate_incidents.db"
```

## Testing

```bash
# frontend
cd frontend
npm run typecheck          # tsc -b --noEmit
npm test                   # vitest (engine tests and jsdom UI tests)
npm run build
cd ..

# backend
cd backend && pip install -r requirements-dev.txt
python -m pytest -q        # TrueFoundry tests run against a MOCK gateway; tests/test_datasets.py covers the evidence database
python -m datasets.evaluate        # evidence-database evaluation (synthetic, n=8)
python -m bench.run --repeats 5    # benchmarks -> bench/RESULTS.md, results.json

# end to end (backend on :8077; in `frontend/`: `VITE_API_BASE_URL=http://localhost:8077 npm run build`; `npx vite preview --port 4173`)
node e2e/lifecycle.mjs

# live TrueFoundry check (real tenant, humans in the loop): skipped unless TF_LIVE=1
cd backend && TF_LIVE=1 python live/live_check.py --phase tools pending
```

Benchmarks: `backend/bench/RESULTS.md` is generated, not hand-written. Metrics are computed on the 9 synthetic scenarios against two documented baselines (page-owner, hottest-node).
The standard scenario world shares the propagation model with the simulator, so recovery numbers are optimistic by construction; MTTD is compute-time only;
none of this measures production accuracy.

## Documentation index

| Document | Topic |
|---|---|
| [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) | Running, auth, every backend environment variable, benchmarks, TrueFoundry flow |
| [docs/TRUEFOUNDRY.md](docs/TRUEFOUNDRY.md) | TrueFoundry MCP Tool Approval: setup, architecture, safety layers, known limits |
| [docs/TRUEFOUNDRY_LIVE_TEST.md](docs/TRUEFOUNDRY_LIVE_TEST.md) | Live verification runbook |
| [docs/INTELLIGENCE_ENGINE.md](docs/INTELLIGENCE_ENGINE.md) | Evidence, hypotheses, abstention, counterfactuals |
| [docs/PREDICTIVE_RECOVERY.md](docs/PREDICTIVE_RECOVERY.md) | Strategy comparison and cascade analysis |
| [docs/PREVENTION_MODE.md](docs/PREVENTION_MODE.md) | Prevention Mode architecture and contract |
| [docs/DATASET_INTEGRATION.md](docs/DATASET_INTEGRATION.md) | Teammate evidence database: architecture, mapping, validation, open questions, limitations |
