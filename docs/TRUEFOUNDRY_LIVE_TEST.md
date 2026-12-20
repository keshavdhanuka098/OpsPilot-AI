# Live integration test: OpsPilot × TrueFoundry

The unit tests (`backend/tests/test_truefoundry.py`) run against a **mock** gateway written from TrueFoundry's documentation. They prove OpsPilot's
side of the contract and its safety checks. They **cannot** prove that a real tenant behaves the same way. This runbook and
`backend/live/live_check.py` do that. Until it has been run against a real tenant, **the integration is not verified**.

Nothing here invents a TrueFoundry endpoint or payload. The script only makes MCP calls (`initialize`, `tools/list`, `tools/call`) through the gateway
URL you copied from the TrueFoundry UI, using OpsPilot's production gateway client, and drives OpsPilot's own REST API. Humans do the
approving and denying in the TrueFoundry UI.

## Safety rules

* Use a **non-production** TrueFoundry workspace. All OpsPilot execution is simulated, but approvals are real and visible to real approvers.
* Warn your approvers. Probe requests are titled `LIVE CHECK PROBE - NOT A REAL INCIDENT` (ticket `APR-LIVECHECK-…`). Approving one runs nothing:
  OpsPilot refuses it because no such ticket exists. The e2e phases create real (simulated) incidents.
* Grants and pending requests are **per requester + tool**. Run **one phase at a time**, with no other OpsPilot approval in flight. The script refuses to
  probe while `/api/health` reports `inFlightApprovalId`.
* Denial/expiry makes TrueFoundry raise a **new pending request** (documented). The script tells you when to deny these "orphans". Leave none behind.
* The raw record `backend/live/out/live-*.json` can contain request ids and user names. It is git-ignored; do not commit or paste it unredacted.
  Tokens are never written to it.

## Prerequisites

1. TrueFoundry configured per [TRUEFOUNDRY.md](TRUEFOUNDRY.md) §3 (server registered, policy `named` + count-based `1`, approvers = humans only).
2. The OpsPilot backend running in `truefoundry` mode, reachable by the gateway (`curl localhost:8000/api/health` shows `approvalBackend: "truefoundry"`).
3. A shell **with the same server-side environment as the backend** (`TRUEFOUNDRY_MCP_GATEWAY_URL`, `TRUEFOUNDRY_API_TOKEN`, `TRUEFOUNDRY_MCP_TOOL_NAME`,
   `TRUEFOUNDRY_POLL_INTERVAL`, `TRUEFOUNDRY_REQUEST_TIMEOUT`). `OPSPILOT_MCP_SERVER_TOKEN` is not needed by the script.
4. For the `e2e-*` phases only: `TF_LIVE_OPSPILOT_API` (default `http://localhost:8000`) and `TF_LIVE_OPSPILOT_TOKEN`, a token of a user with role `operator` or higher
   from `OPSPILOT_TOKENS`.
5. One human with the **MCP Server Approver** role, logged in to TrueFoundry, who is **not** the OpsPilot service identity.

Optional: `TF_LIVE_WAIT_S` (default 600): how long to wait for each human step. `TF_LIVE_SCENARIO` (default `pool-exhaustion`).

## Running

```bash
cd backend
export TF_LIVE=1                      # without this the script prints SKIPPED and exits 0
python3 live/live_check.py --phase tools pending
python3 live/live_check.py --phase probe-approve
python3 live/live_check.py --phase probe-deny
python3 live/live_check.py --phase probe-expire
python3 live/live_check.py --phase e2e-approve once-validity
python3 live/live_check.py --phase e2e-deny
python3 live/live_check.py --phase e2e-expire
```

`--phase all` runs every phase in order but needs a human to be ready for each step. Exit code: `0` all passed, `1` at least one FAIL, `2` nothing failed but a
phase was INCONCLUSIVE or not run. `pytest live/live_check.py` runs only `tools` + `pending`, and reports **skipped** unless `TF_LIVE=1`.

## What each phase checks, how to run it, and how it passes

| Phase | You do | PASS when | FAIL when |
|---|---|---|---|
| **tools** | nothing | `tools/list` through the gateway lists the tool under the configured name with `annotations.destructiveHint == true` | tool missing or renamed by the gateway; `destructiveHint` absent or not `true` (the gateway may not pass annotations through) |
| **pending** | afterwards deny the request it created | a real gated call returns a **successful** result with `_meta.approval_status == "pending"` and a non-empty `approval_request_id`; an identical repeat reuses the same request id. Also records whether a repeat with *different* arguments reuses it | no approval metadata (policy not active, so the call is **not human-gated**: stop and fix the policy); no request id; identical repeat creates a new request |
| **probe-approve** | **approve** the probe request in TrueFoundry | after the approval the gateway releases the call, it reaches OpsPilot `/mcp`, and OpsPilot answers `isError: true`, `OpsPilot refused to execute: no approval ticket…` with `approval_status: "approved"`. This proves the gate released the call **and** OpsPilot's own verification still refused a forged ticket | `isError: false` (**CRITICAL**: a forged ticket was accepted; stop and investigate); a different error text (the released call did not reach `/mcp`: check server URL and bearer header); a new request instead of approval |
| **probe-deny** | **deny** the probe request | the next call raises a **new** request id (documented), or an explicit non-approved status. Never an approval | the call is released after a denial |
| **probe-expire** | **do nothing** and wait for TrueFoundry-side expiry | after expiry the next call raises a new request or an explicit non-approved status | the call is released although nobody approved. INCONCLUSIVE if it does not expire within `TF_LIVE_WAIT_S` |
| **e2e-approve** | **approve** the request for the OpsPilot ticket shown | ticket becomes `approved` and `consumedAt` is set; an execution exists (`mode: simulated`) linked to the ticket; **no execution existed while it was pending**; audit order `gateway.approval_pending` < `approval.approved` < `execution.started`; audit chain verifies | execution before approval; ticket not consumed; wrong audit order; broken chain |
| **e2e-deny** | **deny** the request | ticket ends `rejected` (inferred from the new request id), **no execution**, incident `escalated`; then you deny the orphan | any execution; ticket `approved`; incident not escalated |
| **e2e-expire** | **do nothing** | ticket ends `rejected` (TrueFoundry-side expiry, inferred) **or** `expired` (OpsPilot's own TTL elapsed first); no execution; incident escalated | any execution or approval |
| **once-validity** | run **immediately after e2e-approve**; deny the request it creates | the next call needs a **new** approval (count-based once is really in force) | the call is released without a new approval (the grant is not once-only: do **not** set `TRUEFOUNDRY_ASSERT_ONCE_VALIDITY`; fix the policy) |

To test TrueFoundry-side expiry in `e2e-expire`, OpsPilot's ticket TTL (`OPSPILOT_APPROVAL_TTL`, default 1800 s) must be **longer** than TrueFoundry's request expiry.
To test OpsPilot-side expiry instead, set a short TTL (for example 120). Both outcomes pass; the record says which one occurred.
**UNVERIFIED:** how long TrueFoundry requests live and whether that is configurable.

## Expected output

The block below is **illustrative: written from the script's code, not captured from a real tenant.** A real run will differ in ids, timings and
possibly in the `_meta` keys.

```
OpsPilot x TrueFoundry LIVE check | gateway host: <your-gateway-host> | tool: opspilot_execute_recovery | poll 5.0s | human-step wait 600s

== tools
  -> tools: PASS  tool listed under the configured name with destructiveHint true.

== pending
     request id <id>; repeat with same args reuses it: True; repeat with DIFFERENT args reuses it: True
  >>> ACTION NEEDED (human, in the TrueFoundry UI): a pending request <id> now exists for the OpsPilot probe. Deny it ...
  -> pending: PASS  pending result with a request id; repeats reuse the request regardless of arguments (confirms the documented not-argument-bound behaviour).

================ SUMMARY ================
PASS          tools
PASS          pending

_meta keys beyond the two documented ones: none observed
result keys beyond content/isError/_meta/structuredContent: none observed
raw record: backend/live/out/live-<timestamp>.json   (may contain request ids and user names: do not commit it)
```

An `e2e-approve` pass ends with: `-> e2e-approve: PASS  human approval in TrueFoundry started execution EXE-001 (status completed, simulated). Approver identity exposed to OpsPilot: no.`
(`no` is the expected value; see below.)

## Discovering undocumented fields

Every raw JSON-RPC response is saved under `events[].rawResponse` in `backend/live/out/live-*.json`, plus non-secret HTTP facts (status, content type, whether a
session id was sent, header names). The summary lists `_meta` keys beyond `approval_status` and `approval_request_id`, and result keys beyond
`content` / `isError` / `_meta` / `structuredContent`. For e2e phases the record also holds the `_meta` that OpsPilot's backend saw when the gateway first reported pending
(`rawMetaSeenByBackend`, primitives only; the backend's `_safe_meta` drops nested values, so the script's raw capture is the complete one).

Please look specifically for: an approver identity or email, a request expiry time, a reason, an explicit denied/expired status, and the result shape after approval.
Anything found stays **UNVERIFIED until you confirm it in more than one run**. Do not make OpsPilot depend on an undocumented field without an explicit decision.
If an approver identity does appear, OpsPilot's `approverIdentity` field exists but is intentionally never populated from guesses.

## Recording a result

After the run, copy the SUMMARY block, the "undocumented keys" lines and the TrueFoundry/OpsPilot versions into your change record, and update
[TRUEFOUNDRY.md](TRUEFOUNDRY.md) §7 (strike UNVERIFIED items you have now observed, noting date and tenant type). A phase that is INCONCLUSIVE or not run is **not** a pass.

**The integration may be called verified only when:** `tools`, `pending`, `probe-approve`, `probe-deny`, `probe-expire`, `e2e-approve`, `e2e-deny`, `e2e-expire` and
`once-validity` all PASS in the same tenant, with leftovers denied and no phase INCONCLUSIVE.
