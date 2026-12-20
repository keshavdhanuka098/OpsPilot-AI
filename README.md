# OpsPilot AI

When something breaks at 3 a.m., the hard part is rarely the fix. It is working out *what* broke, *how far* it spread, and whether the fix will make
things worse. OpsPilot is a console for exactly that stretch: a team of agents investigates, a graph shows the blast radius, candidate recoveries are
replayed on a copy before anyone touches anything, and a human has to say yes. A separate Prevention Mode hunts for the weak spots before they page you.

## Before you get excited: what is real and what is staged

Everything you see runs on **synthetic** data. The backend plays nine scripted incidents whose true causes are known, and every execution is
labelled `mode: "simulated"`. Nothing real is watched and nothing real is changed.

| Real code | Staged |
|---|---|
| Agent pipeline, evidence scoring, abstention, graph analysis, counterfactual simulation, safety policy, approvals, audit chain, memory, reports | The telemetry and the "infrastructure" they operate on |

The optional **TrueFoundry approval backend** is written and unit-tested against a *mock* gateway. It has never been run against a live TrueFoundry tenant
([details](#truefoundry-approvals)).

## Jump to

[Run it](#run-it) · [Windows](#running-on-windows-powershell) · [Repo map](#repo-map) · [Configuration](#configuration) · [The frontend](#the-frontend) · [The backend](#the-backend) ·
[Approvals](#how-a-recovery-gets-approved) · [TrueFoundry](#truefoundry-approvals) · [Prevention Mode](#prevention-mode) · [Analysis engine](#analysis-engine-and-predictive-recovery) ·
[Teammate database](#the-teammate-database) · [Tests](#tests) · [More docs](#more-docs)

## Run it

**Just look around** (frontend only, labelled demo data, Simulation environment only):

```bash
cd frontend
npm install
npm run dev          # http://localhost:5173
```

**The real thing** (needs Python 3.11+): two terminals.

```bash
# terminal 1: backend
cd backend
pip install -r requirements.txt
uvicorn app.main:app_factory --factory --port 8000

# terminal 2: frontend
cd frontend
cp .env.example .env.local        # points the UI at http://localhost:8000
npm install
npm run dev
```

Also available in `frontend/`: `npm run build` (typecheck plus production build), `npm run preview`, `npm run typecheck`, `npm test`.

> The default `dev` auth mode (used whenever `OPSPILOT_TOKENS` is not set) is for your own machine only. For anything shared, switch to token auth and put TLS in front:
> [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md).

## Running on Windows (PowerShell)

You need Python 3.11+ (`py -3.11 --version`) and Node.js 20 or newer (`node -v`; the build here was checked on Node 22).
These commands use only cross-platform tools, but they have **not been run on a Windows machine yet**.

```powershell
cd .\opspilot\backend
py -3.11 -m venv .venv
.\.venv\Scripts\Activate.ps1          # blocked? Set-ExecutionPolicy -Scope Process -ExecutionPolicy Bypass
python -m pip install -r requirements-dev.txt
python -m pytest -q                   # everything should pass
python -m datasets.evaluate           # writes datasets\EVALUATION.md and evaluation.json
uvicorn app.main:app_factory --factory --port 8000
```

Leave that window running, open a second one:

```powershell
cd .\opspilot\frontend
Copy-Item .env.example .env.local     # VITE_API_BASE_URL=http://localhost:8000
npm ci
npm run build
npm run dev                           # http://localhost:5173
```

Poke the teammate database once the backend is up:

```powershell
Invoke-RestMethod http://localhost:8000/api/datasets/status
Invoke-RestMethod http://localhost:8000/api/datasets/incidents
Invoke-RestMethod -Method Post http://localhost:8000/api/datasets/incidents/INC-002/analyze | ConvertTo-Json -Depth 6
Invoke-RestMethod http://localhost:8000/api/datasets/incidents/INC-001/predictive-compatibility | ConvertTo-Json -Depth 6
```

To use a different copy of that database (never the application database):

```powershell
$env:OPSPILOT_DATASET_DB = "C:\data\teammate_incidents.db"
```

## Repo map

| Where | What lives there |
|---|---|
| `frontend/` | React + TypeScript app built with Vite |
| `frontend/src/brand`, `frontend/public/logo` | OP monogram geometry, logo components, wordmark outlines, SVG set |
| `frontend/src/boot` | The loading sequence: `LoadingScreen`, `progress.ts`, `BootContext`, `readiness.ts` |
| `frontend/src/landing` | Landing page sections |
| `frontend/src/services` | Config, HTTP client, API contract (`api.ts`), the `ops.ts` adapter, the `demo/` provider |
| `frontend/src/types`, `stores`, `hooks` | Domain types, Zustand stores, TanStack Query hooks |
| `frontend/src/components/{ui,app,graph}` | shadcn-style primitives, app shell and shared widgets, React Flow graph |
| `frontend/src/pages` | The screens |
| `frontend/src/prevention` | Prevention Mode, self-contained |
| `backend/app` | FastAPI service: platform, agent pipeline, approvals, safety policy, MCP server, TrueFoundry coordinator |
| `backend/intelligence` | Evidence-driven analysis engine and predictive recovery |
| `backend/datasets` | Read-only adapter for the teammate database: mapping, validation, analysis, overlap-only predictive report, separate evaluation module |
| `backend/data/teammate` | The teammate's database exactly as delivered (`MANIFEST.sha256`), plus their generator and schema |
| `backend/tests`, `backend/bench` | Tests, and benchmarks (`RESULTS.md` is generated, not hand-written) |
| `backend/live` | Live TrueFoundry check (`live_check.py`, skipped unless `TF_LIVE=1`) |
| `docs/` | Deployment, TrueFoundry, intelligence engine, predictive recovery, Prevention Mode, dataset integration |
| `e2e/` | End-to-end lifecycle script |

## Configuration

**Frontend.** Copy `frontend/.env.example` to `.env.local`. Vite bakes every `VITE_*` value into the public bundle, so a secret must **never** go in one.

| Variable | What it does |
|---|---|
| `VITE_API_BASE_URL` | Backend URL, no trailing slash. Leave unset and there is no backend: you get the labelled demo provider, Simulation only |
| `VITE_WS_BASE_URL` | Optional. Defaults to the API URL with a `ws(s)` scheme |
| `VITE_REQUEST_TIMEOUT_MS` | Optional per-request timeout, default 15000 |
| `VITE_PREVENTION_PROVIDER` | `mock` (default, engine runs in the browser) or `http` (typed client for `/api/prevention/*`, which the backend does not have yet) |
| `VITE_OPSPILOT_API_URL` | Optional override for the Prevention `http` provider |

**Backend.** Copy `backend/.env.example` to `backend/.env`. The server reads the process environment; it does not load `.env` on its own. Every variable, TrueFoundry ones included, is
listed in [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md). No TrueFoundry or token variable may ever be a `VITE_` variable.

## The frontend

Routes share one persistent layout: `/command-centre`, `/incidents[/:id]`, `/dependencies`, `/recovery`, `/prevention/*`, `/agents`, `/memory`, `/reports`, `/settings`.

### Where the data comes from, and how the UI stays honest

`frontend/src/services/ops.ts` is the only adapter. Each call ends up **live**, **demo** or **disconnected**:

- **Backend configured** (`VITE_API_BASE_URL`, and Settings not forcing demo): live. Failures show an error state with Retry. Live data is never swapped for demo data.
- **No backend, or demo forced:** demo provider, Simulation environment only. Responses carry a `DataSource` stamp, pages show a "Demo data" badge, and a banner stays on screen.
- **Staging or Production with no backend:** a "not connected" empty state. Nothing is shown or implied.
- A reload always lands back in Simulation.

Risky recoveries need a backend approval. With the local backend, `Execute` stays locked until `POST /api/approvals` returns `approved`, and `POST /api/recovery/execute`
carries the `approvalId`. The demo provider applies the same rule (HTTP 403 otherwise). A strategy blocked by safety policy can be neither approved nor executed.
With the TrueFoundry backend the UI has no Approve, Reject or Execute buttons at all.

Demo analytics are deterministic sample series, not measurements, and are never compared with outside benchmarks.
The two demo scenarios: *pool exhaustion* (confident, full recovery path) and *intermittent checkout timeouts* (agents abstain, one fails after retries, one service is `unknown`).

### The API the UI speaks (`frontend/src/services/api.ts`)

| Endpoint | Client method |
|---|---|
| `/api/dashboard` | `getDashboard` |
| `/api/incidents/simulate` | `simulateIncident` |
| `/api/incidents/{id}` | `getIncident` |
| `/api/incidents/{id}/evidence` | `getEvidence` |
| `/api/dependencies[?incident=]` | `getDependencies` |
| `/api/simulations` | `runSimulations` |
| `/api/approvals` | `submitApproval` (`decision`: `request`, `approve`, `reject` or `cancel`) |
| `/api/recovery/execute` | `executeRecovery` |
| `/api/reports/{id}?from&to` | `getReport` |
| `WS /ws/incidents/{id}` | `useIncidentStream` (each message refreshes queries) |

Added beyond the first brief: `GET /api/incidents/scenarios`, `/api/incidents/{id}/workflow`, `/api/memory`, `/api/memory/{id}/similar`, `/api/health`. The HTTP client sends `X-OpsPilot-Environment`.

### The loading sequence

`frontend/src/boot/LoadingScreen.tsx` runs a seven-second command-centre intro drawn from the real logo geometry. The scene parts are in `frontend/src/boot/scene/`;
the timing is plain CSS on a single clock in `frontend/src/boot/loader.css`.

| Seconds | On screen |
|---|---|
| 0-1 | A dark hall lights up: fog, floor reflection, a light sweep |
| 1-2 | The logo strokes itself in, then the metallic fill settles |
| 2-3 | Nodes and links come alive in dependency order |
| 3-4 | Health, services and incident panels animate; detection comes online |
| 4-5 | A scan beam crosses the graph and isolates a root cause |
| 5-6 | Recovery and prevention checks turn ready |
| 6-7 | One logo pulse, progress completes, fade into the app |

What the loader does *not* fake:

- The panel numbers are scripted and labelled "Demo" / "Preview metrics, illustrative, not live data".
- Seven seconds is choreography only. `frontend/src/boot/readiness.ts` watches what the first screen truly needs (fonts, the route chunk, first dashboard data if a provider exists).
  Until those settle the bar waits at 95% with a "Waiting for ..." message; "System ready" and 100% appear only afterwards. If a task fails the bar still completes but says
  "Opening with limited data", and after 15 seconds past the sequence the loader moves on with that same message.
- `prefers-reduced-motion` shows the finished scene without animation; progress and messages still track real readiness.
- Under 1024px the side panels collapse into status chips, with lighter labels and blur.
- If a screen must have backend data first, call `useBoot().holdEssential()` while it loads and call the function it returns when it lands. If the loader finishes first, `AppLoading` appears.

### Type

Display: Bodoni Moda. Body: Plus Jakarta Sans (variable). Mono: IBM Plex Mono. Configured in `frontend/tailwind.config.js`, imported in `frontend/src/main.tsx`. The wordmark is outlined artwork.

## The backend

`backend/app` is a FastAPI service. It pushes scripted synthetic incidents through a pipeline: telemetry collection, dependency analysis, evidence-driven hypotheses with
confidence and abstention, counterfactual strategy simulation, safety policy, human approval, simulated execution with verification and rollback. Around that sit a hash-chained
audit log, incident memory and reports. State lives in SQLite (`OPSPILOT_DB`).

Running it, auth modes, environment variables and benchmarks: [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md).

## How a recovery gets approved

The rule: a risky recovery never runs without an approval the backend recorded itself. Nothing from the frontend, and nothing an LLM returns, can flip an approval to approved.

| `OPSPILOT_APPROVAL_BACKEND` | Who decides | Through what |
|---|---|---|
| `local` (default) | A signed-in OpsPilot user with the `approver` role. Four-eyes: you cannot approve your own request | `POST /api/approvals` |
| `truefoundry` | A person in TrueFoundry holding the **MCP Server Approver** role | TrueFoundry's documented MCP Tool Approval. OpsPilot cannot approve, reject or execute for them |

Approvals are single-use, they expire, and each one is bound to a hash of the exact action plus its rollback plan.

## TrueFoundry approvals

*Optional, and not yet verified against a live tenant.* Setting `OPSPILOT_APPROVAL_BACKEND=truefoundry` hands the decision to TrueFoundry:

1. OpsPilot opens an approval ticket and sends a gated MCP `tools/call` (`opspilot_execute_recovery`) through the TrueFoundry MCP Gateway.
2. The gateway parks the call and replies with a **successful** result whose `_meta.approval_status` is `pending`. The UI reads "Waiting for TrueFoundry approval".
3. A human approves or denies inside TrueFoundry.
4. OpsPilot keeps re-sending the identical call until the gateway lets it through to OpsPilot's own `/mcp` endpoint. That endpoint re-checks the ticket, expiry, single use,
   in-flight state, request id and action hash before the (simulated) execution starts. After a denial or expiry the gateway raises a *new* request; OpsPilot treats that as
   "not approved", runs nothing and escalates the incident.

There is **no webhook and no decision callback**, because TrueFoundry documents none. The OpsPilot UI cannot approve, reject or execute TrueFoundry-backed approvals (its
"Cancel request" is local only). One approval is in flight at a time, since TrueFoundry grants are per requester and tool, not per set of arguments.
All TrueFoundry settings are server-side (`backend/.env.example`) and **never** `VITE_` variables.

| Document | Use it for |
|---|---|
| [docs/TRUEFOUNDRY.md](docs/TRUEFOUNDRY.md) | Workspace setup, MCP server registration, policy, roles; architecture, safety layers, known limits, every UNVERIFIED item |
| [docs/TRUEFOUNDRY_LIVE_TEST.md](docs/TRUEFOUNDRY_LIVE_TEST.md) | Runbook and pass/fail criteria for a real tenant with `backend/live/live_check.py` (skipped unless `TF_LIVE=1`) |

## Prevention Mode

Recovery reacts. Prevention Mode goes looking first. It has a sidebar entry (`/prevention`) and shows up in global search.

Sections: Overview, Resilience score, Scenario lab, Digital twin (React Flow), Weaknesses (single-point-of-failure detector), Cascade forecast, Recommendations, What-if simulator,
**Disaster rehearsal**, and Report (HTML, Markdown or JSON download).

**Try this:** Prevention Mode, then Disaster rehearsal, then *Run disaster rehearsal*. It picks the costliest scenario and the best fix, then plays twelve computed steps: inject, propagate,
impact, weaknesses, recommendations, apply the fix to a separate copy, rerun the same failure, compare, report.

- **Self-contained.** All of it is in `frontend/src/prevention/` behind one `PreventionApi` interface. The rest of the app only gained a nav entry, a lazy route
  (`frontend/src/app/nav.ts`, `frontend/src/App.tsx`), two colour tokens and one CSS animation.
- **Honest about what it is.** Always a simulation of a synthetic topology, independent of the Simulation / Staging / Production selector, and every screen and report says so.
- **Providers.** `mock` (default) runs the deterministic engine in the browser. `http` is a typed client for `/api/prevention/*` (`VITE_PREVENTION_PROVIDER=http`); those backend
  endpoints do not exist yet, and it has never been run against a real server.

Design, simulation model, endpoint contract and Pydantic notes: [docs/PREVENTION_MODE.md](docs/PREVENTION_MODE.md).

## Analysis engine and predictive recovery

- **Intelligence engine.** Multi-agent analysis driven by evidence: hypotheses, confidence, abstention, NetworkX blast radius, ranked counterfactual strategies. Synthetic only; nothing
  is executed. See [docs/INTELLIGENCE_ENGINE.md](docs/INTELLIGENCE_ENGINE.md).
- **Predictive Recovery Intelligence.** On the Recovery page, at least three strategies are compared in best, expected and worst cases, with NetworkX cascade and
  problem-transfer analysis. Simulated estimates only. See [docs/PREDICTIVE_RECOVERY.md](docs/PREDICTIVE_RECOVERY.md).

## The teammate database

A teammate handed over a synthetic incident database. It sits in `backend/data/teammate/` and is used **read-only, next to** the application database: never edited, never merged.
Ground truth is reachable only from the separate evaluation module. Four endpoints were added, and nothing existing was changed:
`GET /api/datasets/status`, `GET /api/datasets/incidents`, `POST /api/datasets/incidents/{id}/analyze`, `GET /api/datasets/incidents/{id}/predictive-compatibility`.

Things worth knowing up front:

* Predictive Recovery is wired in **overlap-only**. The endpoint reports what is usable and what blocks a run; it does **not** run on dataset incidents (the database has no recovery-action
  data, and 5 of the 6 catalogue services have no usable metrics).
* Two dependency edges have a direction nobody can determine from the data. They are **left out, not guessed**, until the teammate confirms.
* `python -m datasets.evaluate` scores eight synthetic incidents. That is a behavioural check, **not** a statistically meaningful accuracy figure.

Mapping, validation, open questions and limitations: [docs/DATASET_INTEGRATION.md](docs/DATASET_INTEGRATION.md).

## Tests

```bash
# frontend
cd frontend
npm run typecheck          # tsc -b --noEmit
npm test                   # vitest: engine tests plus jsdom UI tests
npm run build
cd ..

# backend
cd backend && pip install -r requirements-dev.txt
python -m pytest -q                # TrueFoundry tests use a MOCK gateway; tests/test_datasets.py covers the teammate database
python -m datasets.evaluate        # teammate-database evaluation (synthetic, n=8)
python -m bench.run --repeats 5    # benchmarks -> bench/RESULTS.md, results.json

# end to end: backend on :8077; in frontend/ run `VITE_API_BASE_URL=http://localhost:8077 npm run build` then `npx vite preview --port 4173`
node e2e/lifecycle.mjs

# live TrueFoundry check (real tenant, humans in the loop); skipped unless TF_LIVE=1
cd backend && TF_LIVE=1 python live/live_check.py --phase tools pending
```

About the benchmarks: `backend/bench/RESULTS.md` is generated. Metrics come from the nine synthetic scenarios, scored against two documented baselines (page-owner and hottest-node).
The standard scenario world shares its propagation model with the simulator, so recovery numbers are optimistic by construction. MTTD is compute time only. None of this measures production accuracy.

## More docs

| Document | Covers |
|---|---|
| [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) | Running, auth, every backend environment variable, benchmarks, TrueFoundry flow |
| [docs/TRUEFOUNDRY.md](docs/TRUEFOUNDRY.md) | TrueFoundry MCP Tool Approval: setup, architecture, safety layers, known limits |
| [docs/TRUEFOUNDRY_LIVE_TEST.md](docs/TRUEFOUNDRY_LIVE_TEST.md) | Live verification runbook |
| [docs/INTELLIGENCE_ENGINE.md](docs/INTELLIGENCE_ENGINE.md) | Evidence, hypotheses, abstention, counterfactuals |
| [docs/PREDICTIVE_RECOVERY.md](docs/PREDICTIVE_RECOVERY.md) | Strategy comparison and cascade analysis |
| [docs/PREVENTION_MODE.md](docs/PREVENTION_MODE.md) | Prevention Mode architecture and contract |
| [docs/DATASET_INTEGRATION.md](docs/DATASET_INTEGRATION.md) | Teammate database: architecture, mapping, validation, open questions, limitations |
