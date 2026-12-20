# OpsPilot AI — Part 1

Royal luxury identity, seven-second loader and cinematic landing page.

```bash
npm install
npm run dev      # development
npm run build    # typecheck + production build
npm run preview  # serve the production build
```

- `src/brand` — OP monogram geometry, React logo components, generated wordmark outlines
- `public/logo` — SVG set: horizontal, emblem, sidebar, loading, favicon, monochrome, gold-on-black
- `src/boot` — loader (`LoadingScreen`), time-based `progress.ts`, `BootContext` (once per boot, essential-data gate)
- `src/landing` — hero, problem cascade, intelligence, recovery, safety, architecture, final CTA
- Essential backend data: call `useBoot().holdEssential()` while must-have data loads and call the returned function when it lands. If the loader finishes first, `AppLoading` is shown.

---

# Part 2 — Command Centre and application

Routes (all under one persistent layout): `/command-centre`, `/incidents[/:id]`, `/dependencies`, `/recovery`, `/prevention/*`, `/agents`, `/memory`, `/reports`, `/settings`.

## Data honesty rules

- `src/services/ops.ts` is the only adapter. Each call resolves to **live**, **demo** or **disconnected**.
  - `VITE_API_BASE_URL` set (and Settings not forcing demo) → live. Failures render as error states with Retry. **Live data is never replaced by demo data.**
  - No backend, or demo forced → demo provider, **Simulation environment only**. Every response is stamped with a `DataSource`; pages show a "Demo data" badge and the app shows a persistent banner.
  - Staging / Production without a backend → "not connected" empty state. Nothing is shown or implied.
- Reloading always starts in Simulation.
- Risky recovery needs a backend approval: `Execute` stays locked until `POST /api/approvals` returns `approved`, and `POST /api/recovery/execute` carries the `approvalId`. The demo provider enforces the same rule (HTTP 403 otherwise). Strategies blocked by safety policy cannot be approved or executed.
- Demo analytics are deterministic sample series, not measurements, and are never compared to external benchmarks.

## API contract (`src/services/api.ts`)

| Endpoint | Method |
| --- | --- |
| `/api/dashboard` | `getDashboard` |
| `/api/incidents/simulate` | `simulateIncident` |
| `/api/incidents/{id}` | `getIncident` |
| `/api/incidents/{id}/evidence` | `getEvidence` |
| `/api/dependencies[?incident=]` | `getDependencies` |
| `/api/simulations` | `runSimulations` |
| `/api/approvals` | `submitApproval` (`decision: request \| approve \| reject`) |
| `/api/recovery/execute` | `executeRecovery` |
| `/api/reports/{id}?from&to` | `getReport` |
| `WS /ws/incidents/{id}` | `useIncidentStream` (messages trigger query refresh) |

Additions beyond the brief (marked `(+)` in code): `GET /api/incidents/scenarios`, `GET /api/incidents/{id}/workflow`, `GET /api/memory`, `GET /api/memory/{id}/similar`, `GET /api/health`.
The live HTTP client sends `X-OpsPilot-Environment`. It has not been exercised against a real backend, since none exists yet.

## Layout of the code

`src/types` domain types · `src/services` config, http, api contract, adapter, `demo/` provider · `src/stores` Zustand · `src/hooks` TanStack Query hooks · `src/components/ui` shadcn-style primitives (Radix + cva) · `src/components/app` shell and shared widgets · `src/components/graph` React Flow · `src/pages` the eight screens.

Demo scenarios: *pool exhaustion* (confident, full recovery path) and *intermittent checkout timeouts* (agents abstain, one agent fails after retries, a service is `unknown`).


---

## Backend integration (Part 3)

The frontend now talks to a FastAPI backend (`backend/`) when `VITE_API_BASE_URL` is set. All data there is synthetic and all
executions are simulated. See [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) for setup, auth, approvals, benchmarks and tests.
# Part 3 — Prevention Mode

Where Part 2 recovers from incidents, Prevention Mode looks for weaknesses before they happen. It is in the sidebar as **Prevention Mode** (`/prevention`) and is found by global search.

Sections: Overview, Resilience score, Scenario lab, Digital twin (React Flow), Weaknesses (single-point-of-failure detector), Cascade forecast, Recommendations, What-if simulator, **Disaster rehearsal** and Report (HTML / Markdown / JSON download).

```bash
npm install
npm run dev          # open /prevention
npm run typecheck
npm test             # 13 engine tests + 8 UI tests (jsdom)
npm run build
```

Try it: **Prevention Mode → Disaster rehearsal → Run disaster rehearsal**. It picks the costliest scenario and the best fix, then replays twelve computed steps: inject, propagate, impact, weaknesses, recommendations, fix applied to a separate copy, same failure rerun, comparison, report.

## How it fits with Parts 1 and 2

- **Self-contained module:** everything is in `src/prevention/` and talks to a single `PreventionApi` interface. The rest of the app only gains a nav entry, a lazy route (`src/app/nav.ts`, `src/App.tsx`), two colour tokens and one CSS animation.
- **Data honesty:** Prevention Mode is always a simulation of a synthetic topology. It is **independent of the Simulation / Staging / Production selector** and never presents its output as live. Every screen and the report are labelled simulated. It does not follow Part 2's demo/live provider switch because those backend endpoints do not exist.
- **Providers:** `mock` (default) runs the deterministic engine in the browser. `http` is a typed client for `/api/prevention/*`; select it with `VITE_PREVENTION_PROVIDER=http`. Its base URL is `VITE_OPSPILOT_API_URL`, falling back to Part 2's `VITE_API_BASE_URL`. It has not been run against a real server.
- **Layout:** pages reuse Part 2's header and panel styling, and the digital twin uses Part 2's React Flow theme.

Architecture, the simulation model, the endpoint contract and Pydantic notes are in [`docs/PREVENTION_MODE.md`](docs/PREVENTION_MODE.md).
## Cinematic loader

`src/boot/LoadingScreen.tsx` plays a 7-second infrastructure command-centre sequence built from the original logo geometry
(`src/brand`). Scene parts live in `src/boot/scene/`, all choreography is declarative CSS on one clock in `src/boot/loader.css`.

| Time | Scene |
|---|---|
| 0–1s | Dark hall lights up (fog, floor reflection, light sweep) |
| 1–2s | Original logo strokes itself in, then the metallic fill resolves |
| 2–3s | Infrastructure nodes and connections activate in dependency order |
| 3–4s | Health, services and incident panels animate; detection comes online |
| 4–5s | A scan beam crosses the dependency graph; root cause is isolated |
| 5–6s | Recovery and prevention checks become ready |
| 6–7s | Logo pulses once, progress completes, the loader fades into the app |

**Honesty rules**
- The panels show scripted, illustrative metrics and are labelled "Demo" / "Preview metrics · illustrative, not live data".
- The 7 seconds is choreography only. `src/boot/readiness.ts` tracks what the first screen really needs (fonts, the route chunk,
  first dashboard data when a provider is available). Until those settle, progress is held at 95% and the message reads
  "Waiting for …". "System ready" and 100% appear only after they have. A failed task completes the bar but says
  "Opening with limited data". After 15s of waiting past the sequence the loader continues with a "limited data" message.
- `prefers-reduced-motion` shows the finished scene with no animation; progress and messages still follow real readiness.
- Below 1024px the side panels become a row of status chips; labels and glass blur are reduced on small screens.

## Typography
Display: Bodoni Moda · Body: Plus Jakarta Sans (variable) · Mono: IBM Plex Mono. Set in `tailwind.config.js` and imported in `src/main.tsx`. The logo wordmark is outlined artwork and is unchanged.


---

## Intelligence engine (Part 4)

Evidence-driven multi-agent analysis with hypotheses, confidence, abstention, NetworkX blast radius and counterfactual strategy ranking: see [docs/INTELLIGENCE_ENGINE.md](docs/INTELLIGENCE_ENGINE.md). Synthetic only; nothing is executed.

## Predictive Recovery Intelligence
The Recovery page compares at least three strategies in best/expected/worst cases with NetworkX cascade and problem-transfer analysis. Simulated estimates only; see [docs/PREDICTIVE_RECOVERY.md](docs/PREDICTIVE_RECOVERY.md).
