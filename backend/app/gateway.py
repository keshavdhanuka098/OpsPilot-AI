"""MCP client for the TrueFoundry MCP Gateway.

Only behaviour that TrueFoundry documents (https://www.truefoundry.com/docs/ai-gateway/mcp/mcp-tool-approval) is relied on:

* a gated `tools/call` that needs approval returns a *successful* JSON-RPC result with `isError: false`,
  `_meta.approval_status == "pending"` and `_meta.approval_request_id`; the tool has NOT run;
* once a human approves, re-calling the same server/tool as the same requester runs the tool and the result carries
  `_meta.approval_status == "approved"`;
* repeat calls while pending reuse the same pending request; after a denial or expiry the next call raises a NEW request.

Everything else (session handshake details, the exact URL, SSE vs JSON replies, values other than pending/approved) is handled
defensively and FAILS CLOSED: an unrecognised outcome is never treated as approval.
"""
from __future__ import annotations

import json
import logging
from dataclasses import dataclass, field
from typing import Any

import httpx

log = logging.getLogger("opspilot.gateway")
PROTOCOL_VERSION = "2025-06-18"  # MCP revision this client speaks; the gateway may negotiate another (unverified, see docs)
MAX_TEXT = 600


class GatewayError(Exception):
    """Transport/protocol failure talking to the gateway. `kind`: timeout | unreachable | http | protocol."""

    def __init__(self, kind: str, message: str):
        super().__init__(message)
        self.kind = kind


@dataclass
class GatewayResult:
    kind: str  # pending | approved | denied | tool_error | no_approval_metadata | rpc_error
    approval_status: str | None = None
    request_id: str | None = None
    text: str = ""
    is_error: bool = False
    meta: dict = field(default_factory=dict)
    structured: Any = None


def _safe_meta(meta: Any) -> dict:
    """JSON primitives only, bounded, so an unexpected gateway payload can be logged/audited without surprises."""
    if not isinstance(meta, dict):
        return {}
    out: dict = {}
    for k, v in list(meta.items())[:20]:
        if isinstance(v, (str, int, float, bool)) or v is None:
            out[str(k)[:60]] = v[:200] if isinstance(v, str) else v
    return out


def _parse_body(resp: httpx.Response, want_id: int) -> dict:
    ctype = resp.headers.get("content-type", "")
    text = resp.text
    if "text/event-stream" in ctype:
        found = None
        for line in text.splitlines():
            if line.startswith("data:"):
                try:
                    obj = json.loads(line[5:].strip())
                except json.JSONDecodeError:
                    continue
                if isinstance(obj, dict) and obj.get("id") == want_id and ("result" in obj or "error" in obj):
                    found = obj
        if found is None:
            raise GatewayError("protocol", "The gateway event stream held no JSON-RPC response for this request.")
        return found
    try:
        obj = json.loads(text)
    except json.JSONDecodeError:
        raise GatewayError("protocol", "The gateway returned a non-JSON response.")
    if isinstance(obj, list):  # JSON-RPC batch replies are not expected, take the matching entry
        obj = next((o for o in obj if isinstance(o, dict) and o.get("id") == want_id), None)
    if not isinstance(obj, dict) or not ("result" in obj or "error" in obj):
        raise GatewayError("protocol", "The gateway response is not a JSON-RPC result.")
    return obj


class McpGatewayClient:
    def __init__(self, url: str, token: str, *, timeout_s: float = 15.0, transport: httpx.AsyncBaseTransport | None = None):
        self.url, self._token, self.timeout_s, self._transport = url, token, timeout_s, transport
        self._session_id: str | None = None
        self._ready = False
        self._rid = 0
        self._http: httpx.AsyncClient | None = None

    # ------------------------------------------------------------------ plumbing
    def _client(self) -> httpx.AsyncClient:
        if self._http is None:
            self._http = httpx.AsyncClient(timeout=self.timeout_s, transport=self._transport, follow_redirects=False)
        return self._http

    async def aclose(self) -> None:
        if self._http is not None:
            await self._http.aclose()
            self._http = None

    def _headers(self) -> dict:
        h = {"Authorization": f"Bearer {self._token}", "Content-Type": "application/json", "Accept": "application/json, text/event-stream"}
        if self._ready:
            h["MCP-Protocol-Version"] = PROTOCOL_VERSION
        if self._session_id:
            h["Mcp-Session-Id"] = self._session_id
        return h

    async def _post(self, payload: dict) -> httpx.Response:
        try:
            r = await self._client().post(self.url, json=payload, headers=self._headers())
        except httpx.TimeoutException:
            raise GatewayError("timeout", "The TrueFoundry gateway did not answer in time.")
        except httpx.HTTPError as e:
            raise GatewayError("unreachable", f"Could not reach the TrueFoundry gateway ({type(e).__name__}).")
        return r

    async def _rpc(self, method: str, params: dict | None = None) -> dict:
        self._rid += 1
        rid = self._rid
        r = await self._post({"jsonrpc": "2.0", "id": rid, "method": method, **({"params": params} if params is not None else {})})
        if r.status_code in (401, 403):
            raise GatewayError("http", f"The TrueFoundry gateway refused the credentials (HTTP {r.status_code}). Check TRUEFOUNDRY_API_TOKEN and the identity's access to the MCP server.")
        if r.status_code == 404 and self._session_id:
            self._ready, self._session_id = False, None  # session expired: caller re-initialises on its next attempt
            raise GatewayError("http", "The gateway MCP session expired (HTTP 404).")
        if r.status_code >= 400:
            raise GatewayError("http", f"The TrueFoundry gateway returned HTTP {r.status_code}.")
        sid = r.headers.get("mcp-session-id")
        if sid:
            self._session_id = sid
        return _parse_body(r, rid)

    async def _ensure_ready(self) -> None:
        if self._ready:
            return
        body = await self._rpc("initialize", {"protocolVersion": PROTOCOL_VERSION, "capabilities": {}, "clientInfo": {"name": "opspilot", "version": "1"}})
        if "error" in body:
            raise GatewayError("protocol", f"The gateway rejected MCP initialize: {str(body['error'].get('message', ''))[:200]}")
        self._ready = True
        r = await self._post({"jsonrpc": "2.0", "method": "notifications/initialized"})
        if r.status_code >= 400 and r.status_code != 404:
            raise GatewayError("http", f"The gateway rejected notifications/initialized (HTTP {r.status_code}).")

    # ------------------------------------------------------------------ API
    async def list_tools(self) -> list[dict]:
        await self._ensure_ready()
        body = await self._rpc("tools/list", {})
        if "error" in body:
            raise GatewayError("protocol", f"tools/list failed: {str(body['error'].get('message', ''))[:200]}")
        return list(body.get("result", {}).get("tools", []))

    async def call_tool(self, name: str, arguments: dict) -> GatewayResult:
        await self._ensure_ready()
        body = await self._rpc("tools/call", {"name": name, "arguments": arguments})
        if "error" in body:
            e = body["error"] if isinstance(body["error"], dict) else {}
            return GatewayResult("rpc_error", text=f"JSON-RPC error {e.get('code')}: {str(e.get('message', ''))[:MAX_TEXT]}", is_error=True)
        res = body.get("result") or {}
        meta = _safe_meta(res.get("_meta"))
        text = " ".join(str(c.get("text", "")) for c in res.get("content", []) if isinstance(c, dict) and c.get("type") == "text")[:MAX_TEXT]
        is_error = bool(res.get("isError"))
        status = meta.get("approval_status")
        rid = meta.get("approval_request_id")
        rid = str(rid)[:120] if rid is not None else None
        base = dict(approval_status=status if isinstance(status, str) else None, request_id=rid, text=text, is_error=is_error, meta=meta, structured=res.get("structuredContent"))
        if status == "pending" and not is_error:
            return GatewayResult("pending", **base)
        if status == "approved":
            return GatewayResult("tool_error" if is_error else "approved", **base)
        if isinstance(status, str):
            return GatewayResult("denied", **base)  # any other documented-or-not terminal status: not an approval
        if is_error:
            return GatewayResult("tool_error", **base)
        return GatewayResult("no_approval_metadata", **base)
