# TrueFoundry MCP Tool Approval for OpsPilot

OpsPilot can hand the decision "may this recovery action run?" to a human in **TrueFoundry's MCP Tool Approval**
(<https://www.truefoundry.com/docs/ai-gateway/mcp/mcp-tool-approval>). This document says how to configure it, how it works,
which safety layers sit around it, and what is **not** known.

> **Status: implemented and unit-tested against a mocked gateway. NOT yet verified against a live TrueFoundry tenant.**
> Everything below marked **UNVERIFIED** is an assumption or something this repository could not check.
> Run [TRUEFOUNDRY_LIVE_TEST.md](TRUEFOUNDRY_LIVE_TEST.md) before relying on this integration.

All execution in this build is `mode: "simulated"`. Approving a request starts a simulated recovery; no real infrastructure exists to change.

## 1. What TrueFoundry documents, and what this integration relies on

Only these behaviours are used. Nothing else is assumed to exist.

| Documented behaviour | How OpsPilot uses it |
|---|---|
| A gated `tools/call` returns a **successful** result with `_meta.approval_status = "pending"` and `_meta.approval_request_id`; the tool has not run. | "Waiting" state. Not success, not failure. |
| After approval, **re-calling the same call** runs the tool. | OpsPilot re-sends the identical call every `TRUEFOUNDRY_POLL_INTERVAL` seconds. This is the only way it learns of an approval. |
| After a **denial or expiry** the next call raises a **new** request. | A changed `approval_request_id` is treated as "the old request was not approved" (ticket → `rejected`, incident escalated). |
| Grants are per **requester + server + tool**, **not bound to arguments**. | Drives the single in-flight design and every check in section 4. |
| Policy fields `approval_scope` (`named` / `destructive` / `all`) and `validity_mode` (count-based with count 1, or time-based). | Policy: `named`, count-based, count `1`. |
| Approvers hold the **MCP Server Approver** role. | Humans only; the OpsPilot service identity must not hold it. |

**No API is documented to list, approve or deny requests.** OpsPilot therefore has no webhook, no decision callback, no status endpoint and
no "approve" button. The decision is observed only as the outcome of the real gated call. (An earlier draft of this project described an
HMAC-signed `POST /api/approvals/webhook/truefoundry`. That payload was invented; it does not exist and has been removed.)

## 2. Architecture

```
 Browser (UI)            OpsPilot backend                      TrueFoundry MCP Gateway           TrueFoundry UI
 ------------            ----------------                      -----------------------           --------------
 shows state  <--WS/REST-- 1. agents recommend a strategy
 (no approve,               2. ticket APR-n: queued, bound to
  no execute)                  incident + strategy + action hash
                            3. coordinator: tools/call  ───────────►  policy gate holds the call
                               opspilot_execute_recovery              returns _meta.approval_status=pending
                            ◄─────────────────────────────────────    + approval_request_id         ──► Pending Requests
                            4. re-send identical call every Ns  ──►   (reuses the pending request)       approver (human,
                               ticket = pending                                                          MCP Server Approver)
                                                                                                         approves / denies
                            5. re-send ───────────────────────────►   approved: forwards to OpsPilot
                            /mcp  ◄── tools/call (Bearer OPSPILOT_MCP_SERVER_TOKEN) ──────────────────
                            6. handler re-verifies EVERYTHING (section 4),
                               marks ticket approved, consumes it, starts
                               the simulated execution
                            ─── tool result ─────────────────────────►
```

* **`app/tfapproval.py`**: the coordinator. Creates the gated call from the ticket, polls, classifies outcomes, fails closed.
* **`app/gateway.py`**: the MCP client for the gateway (`initialize`, `tools/list`, `tools/call`; JSON or SSE replies).
* **`app/mcp_server.py`**: OpsPilot's own MCP endpoint `POST /mcp` exposing exactly one tool, `opspilot_execute_recovery`
  (`readOnlyHint: false`, `destructiveHint: true`). It is the **only** code path that can approve a TrueFoundry-backed ticket and start execution.
* **`app/approvals.py`**: ticket state machine `queued → pending → approved(consumed) | rejected | expired | cancelled | failed`.
  `decide()` refuses TrueFoundry tickets, so `POST /api/approvals` cannot approve or reject them.
* **Frontend (`ApprovalPanel`)**: displays real backend state; for TrueFoundry tickets it renders no Approve, Reject or Execute control.
  It only offers "Cancel request", which is local (section 6).

The `/mcp` endpoint speaks plain JSON-RPC over `POST` (no SSE stream, no `Mcp-Session-Id`, `GET`/`DELETE` answer 405). It returns 404 unless the
backend runs in `truefoundry` mode with a complete configuration. **UNVERIFIED:** that the gateway accepts a stateless, POST-only JSON server as a
registered MCP server (checked by the `tools` phase of the live test).

## 3. Configure TrueFoundry and OpsPilot, step by step

Use a **non-production** workspace first.

> **UI navigation is UNVERIFIED.** The documented facts are the field names and the role name. Menu names, button labels and where each
> setting lives were not available to this repository; follow TrueFoundry's current documentation for the exact clicks, and treat the
> navigation hints below as unconfirmed. Do not skip a step because a label differs.

### Step 0: prerequisites

* The OpsPilot backend is reachable by the TrueFoundry gateway over HTTPS at some `https://<host>/mcp`. **UNVERIFIED:** how the gateway reaches
  your network (SaaS egress vs self-hosted); put the backend behind TLS.
* Two kinds of TrueFoundry identity: **(a)** a service identity for OpsPilot (it holds `TRUEFOUNDRY_API_TOKEN`) and **(b)** one or more **humans** who will approve.
  They must be different identities.

### Step 1: generate the secrets (never commit them, never use a `VITE_` name)

```bash
openssl rand -hex 32   # -> OPSPILOT_MCP_SERVER_TOKEN   (>= 24 chars is enforced at startup)
openssl rand -hex 32   # -> one OPSPILOT_TOKENS entry per OpsPilot user, e.g. alice:operator:<token>
```

Copy `backend/.env.example` to `backend/.env`. Server-side only; **none** of these values may be a `VITE_` variable
(Vite publishes `VITE_*` to every browser).

### Step 2: bootstrap the backend (a chicken-and-egg you must know about)

Registering the server needs OpsPilot's `/mcp` to answer, but `/mcp` is disabled (404) and startup is refused until `OPSPILOT_APPROVAL_BACKEND=truefoundry`
**and** both attestations are `1`, and the attestations describe a policy that cannot exist before the server is registered.

Resolution (the only one that works if the gateway needs a live server at registration; **UNVERIFIED** whether it does, in which case skip this):

1. Start the backend with `OPSPILOT_APPROVAL_BACKEND=truefoundry`, `OPSPILOT_AUTH_MODE=token`, `OPSPILOT_TOKENS`, `OPSPILOT_MCP_SERVER_TOKEN`,
   `TRUEFOUNDRY_API_TOKEN` set, `TRUEFOUNDRY_MCP_GATEWAY_URL=https://placeholder.invalid/mcp`, and **both attestations temporarily `1`**.
2. **Open no incident** until step 7. The attestations are knowingly untrue during this window.
   It fails closed meanwhile: with no policy, the gateway returns no approval metadata, OpsPilot ends the ticket `failed`, and the `/mcp` handler refuses
   any ticket the gateway has not reported as pending (unit test `test_missing_gateway_policy_means_the_call_is_not_human_gated_and_nothing_runs`).
3. After step 7, set the attestations honestly and the real gateway URL, and restart.

### Step 3: register the OpsPilot MCP server in TrueFoundry

* Server URL: `https://<your-backend-host>/mcp`
* Authentication: a **bearer header**: `Authorization: Bearer <OPSPILOT_MCP_SERVER_TOKEN>` (exactly the value from step 1).
  **UNVERIFIED:** the name of the registration field; that the gateway forwards it unchanged to OpsPilot on every call.
* Transport: Streamable HTTP / HTTP. **UNVERIFIED** which option name the UI uses.
* After registration, copy the **MCP endpoint of this server as exposed by the gateway** (the URL OpsPilot will call). That is `TRUEFOUNDRY_MCP_GATEWAY_URL`.
  **UNVERIFIED:** its shape. Do not construct it by hand.
* Confirm the tool is listed as `opspilot_execute_recovery` (a virtual server may prefix it; if so set `TRUEFOUNDRY_MCP_TOOL_NAME` to the gateway's name)
  and that its annotations show `destructiveHint: true` (live test, phase `tools`).

### Step 4: create the MCP Tool Approval policy

| Field | Value | Why |
|---|---|---|
| Server | the OpsPilot server from step 3 | |
| `approval_scope` | **`named`**, listing `opspilot_execute_recovery` | Deterministic: exactly this tool is gated, independent of annotations. (`destructive` would also match because the tool is annotated destructive, but it depends on the gateway reading that annotation: UNVERIFIED. Never use `all` here.) |
| `validity_mode` | **count-based, count `1`** | One approval releases one call. A time window would let other calls ride the grant. |
| Approvers | role **MCP Server Approver** (step 5) | |

**UNVERIFIED:** UI labels, whether the policy is scoped to specific requesters, request-expiry duration and whether it is configurable.
Once this policy is in place, set `TRUEFOUNDRY_ASSERT_ONCE_VALIDITY=1`. OpsPilot cannot read the policy through any documented API, so this is an
attestation you make. The `once-validity` live phase then checks it empirically.

### Step 5: roles: humans only

* Grant **MCP Server Approver** to the **human** approvers.
* **Do not** grant it to the OpsPilot service identity (the one behind `TRUEFOUNDRY_API_TOKEN`), and do not make that identity a tenant admin.
  If the requester could approve, the human gate would be meaningless.
* **UNVERIFIED:** whether a tenant admin implicitly can approve, and whether TrueFoundry itself blocks a requester from approving its own request.
  That is why OpsPilot demands an explicit attestation instead of assuming. Set `TRUEFOUNDRY_ASSERT_REQUESTER_NOT_APPROVER=1` only after checking both
  points in your tenant.

### Step 6: give the service identity access

Create the API token for the OpsPilot service identity and make sure that identity may call the OpsPilot server through the gateway.
**UNVERIFIED:** the permission name. A wrong setup shows up as HTTP 401/403 in the backend log ("The TrueFoundry gateway refused the credentials").

### Step 7: final OpsPilot configuration and check

```bash
cd backend && set -a && . ./.env && set +a
uvicorn app.main:app_factory --factory --port 8000
curl -s localhost:8000/api/health   # approvalBackend: "truefoundry", truefoundry.configured: true, inFlightApprovalId: null
```

The backend refuses to start (and says why) unless: gateway URL is http(s), `TRUEFOUNDRY_API_TOKEN` set, `OPSPILOT_MCP_SERVER_TOKEN` at least 24 chars,
`OPSPILOT_AUTH_MODE=token`, both attestations `1`, tool name non-empty. Then run the live test. The frontend needs no TrueFoundry configuration.

## 4. Safety layers

Each layer is independent: the gateway's approval is **necessary but never sufficient**, because TrueFoundry's grant is not bound to arguments.
Unit-test coverage lives in `backend/tests/test_truefoundry.py` and runs against a **mock** gateway.

| # | Layer | Enforced in |
|---|---|---|
| 1 | Refuses to start in `truefoundry` mode unless fully and explicitly configured, including both attestations | `config.truefoundry_problems`, `main.create_app` |
| 2 | `/mcp` is 404 unless in `truefoundry` mode; every call needs the bearer `OPSPILOT_MCP_SERVER_TOKEN` (constant-time compare); 64 KB body cap | `mcp_server.build_router` |
| 3 | **No decision path from OpsPilot**: `decide()` refuses TrueFoundry tickets (403); the UI renders no approve/reject/execute; the API cannot execute a TrueFoundry ticket (`consume` requires `via_gateway`) | `approvals.py`, `ApprovalPanel` |
| 4 | Ticket binding: the call must name an existing TrueFoundry-backed ticket whose incident and strategy match | `mcp_server.execute_recovery` |
| 5 | Ticket must be `pending`, unexpired, unconsumed, and **the single in-flight ticket** | same |
| 6 | **Pending-seen**: OpsPilot's own poller must already have seen the gateway report `pending` for *this* ticket. A stale or argument-agnostic grant that lets a brand-new call straight through is refused | same |
| 7 | **Request-id collision**: if the gateway hands a ticket a pending request that belongs to, or was raised as the orphan of, another ticket, the ticket fails closed | `tfapproval._handle` |
| 8 | **Action hash** sent equals the stored hash **and** the hash recomputed from the incident's current strategy | `mcp_server`, `approvals.consume` |
| 9 | Safety policy, environment (simulation only), incident state and "no execution yet": same checks as the local path | `executor.request_execution` |
| 10 | **Single use**: the ticket is consumed when execution starts; a later approval cannot be replayed | `approvals.consume` |
| 11 | **Fail closed on anything unrecognised**: unknown status, result with no approval metadata (policy not active), missing request id, tool error, JSON-RPC error, gateway timeout or HTTP error (after `TRUEFOUNDRY_MAX_FAILURES`), watcher crash. None is ever treated as approval | `gateway.py`, `tfapproval.py` |
| 12 | Expiry is enforced by OpsPilot too (ticket TTL), independent of TrueFoundry | `tfapproval._next/_watch`, `mcp_server` |
| 13 | Restart safe: queued/pending tickets resume from the database and still need the gateway; anything mid-execution is escalated | `main.lifespan` |
| 14 | Hash-chained audit log of every request, poll outcome, refusal, approval and execution | `db.py` |
| 15 | Secrets stay server-side: the public approval shape never includes gateway arguments, tokens or raw payloads | `approvals.public` |

## 5. Operating it

* The approver sees the tool call arguments, including `actionSummary` (incident, strategy, steps, rollback, expiry). That summary is **not**
  used for authorisation; the hash is.
* An approver decides in **TrueFoundry's pending-requests view** (**UNVERIFIED** path; the OpsPilot approval panel currently tells operators "AI Gateway → Policies → MCP Tool Approval → Pending Requests", which has not been checked against a real tenant and may need correcting after the live test).
* Approval is observed by OpsPilot on its next poll, so expect up to `TRUEFOUNDRY_POLL_INTERVAL` seconds of delay. Execution then starts automatically.
* After any **denial, expiry or cancellation, open TrueFoundry and deny leftover pending requests** (see "orphan requests") before requesting another approval.

Failure reasons shown on the ticket (verbatim) and what to do:

| Reason starts with | Meaning | Do |
|---|---|---|
| "The TrueFoundry gateway refused the credentials (HTTP 401/403)" | token or identity access wrong | fix `TRUEFOUNDRY_API_TOKEN` / identity permission |
| "The gateway returned a result with no approval metadata" | approval policy not active for this tool: the call was not gated | fix the policy (step 4) |
| "The gateway raised a new approval request instead of the original one" | the original was denied or expired | deny the new orphan request in TrueFoundry |
| "TrueFoundry reused pending request ... belongs to approval ..." | collision (section 6) | deny that request in TrueFoundry, then request again |
| "The OpsPilot tool refused or failed after the gateway released the call" | gateway approved, OpsPilot's own checks refused | read the refusal text; nothing ran |
| "TrueFoundry gateway timeout/failure after N attempts" | gateway unreachable | check network/URL; request again |

## 6. Known limits

1. **Grants are not bound to arguments** (TrueFoundry design). An approval authorises "this requester may call this tool once", not "this action".
   Mitigations are OpsPilot's: single in-flight ticket, pending-seen, collision check, hash re-verification. Residual: an approver is trusted to review
   the arguments of the request they approve, and to deny leftovers (below).
2. **Single in-flight approval.** Because pending requests and grants are per requester+tool, OpsPilot sends one ticket at a time; others wait as `queued`.
   Throughput is one approval at a time. A queued ticket's TTL keeps running and it can expire while waiting.
3. **Orphan requests after a denial or expiry.** The documented "next call raises a new request" means OpsPilot's detection call itself creates a
   fresh pending request in TrueFoundry (and notifies approvers). OpsPilot cannot deny it. It records the orphan id and refuses to let a later ticket
   join it, but a **human must deny it in TrueFoundry**. A leftover request that someone approves would create a grant that the next OpsPilot call
   could consume; the pending-seen, collision and hash layers still apply, but a human should not approve requests that do not match an open OpsPilot ticket.
4. **Approver identity is not exposed.** The documented tool response carries no approver. OpsPilot records "TrueFoundry approver (identity not exposed
   to OpsPilot)" and the UI says so. Who approved is visible only in TrueFoundry's own records. **UNVERIFIED** whether any `_meta` field carries it;
   the live test records raw `_meta` to find out. OpsPilot never guesses an identity.
5. **Cancel is local only.** "Cancel request" ends OpsPilot's ticket and stops polling, but the request stays pending in TrueFoundry. OpsPilot has
   no API to withdraw it. Ask an approver to deny it.
6. **No decision API and no push.** OpsPilot learns outcomes only by re-calling. Rejection is *inferred* (a new request id). It is not read from an
   explicit "denied" value. If TrueFoundry returns an explicit non-approved status, that is also treated as a non-approval.
7. **Attestations are trust, not proof.** `TRUEFOUNDRY_ASSERT_ONCE_VALIDITY` and `TRUEFOUNDRY_ASSERT_REQUESTER_NOT_APPROVER` cannot be verified
   through any documented API. The live test checks the first empirically; the second needs a manual role review.
8. **Simulation only.** Execution is simulated. Moving to real infrastructure needs real adapters, and a fresh review of everything above.

## 7. Everything UNVERIFIED, in one list

1. UI navigation and labels for registering a server, creating the policy, granting the role, and finding pending requests.
2. That the gateway accepts OpsPilot's stateless POST-only JSON `/mcp` as a registered server, and the MCP protocol version it negotiates (client offers `2025-06-18`).
3. That the gateway passes `annotations.destructiveHint` through `tools/list`.
4. The exact gateway endpoint URL for the registered server (copied from the UI).
5. That the registered bearer header reaches OpsPilot as `Authorization: Bearer <token>`.
6. Network reachability from the gateway to OpsPilot.
7. That a pending request is reused regardless of arguments (documented as "not argument-bound"; observed by the `pending` live phase).
8. Request-expiry duration and whether it is configurable.
9. Whether a tenant admin or the requester can approve (hence the attestation).
10. Whether `_meta` or the result carries fields beyond `approval_status` and `approval_request_id` (approver, expiry, reason). The OpsPilot logic does not depend on any.
11. Whether an explicit denied/expired `approval_status` value ever appears, instead of a new request.
12. The result shape after approval. OpsPilot does not depend on it: execution authority comes from its own `/mcp` handler, not from the gateway's reply.
13. The permission name needed for the service identity to call the server.
