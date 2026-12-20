"""Runtime configuration, read from environment variables (see .env.example)."""
from __future__ import annotations

import os
from dataclasses import dataclass, field


def _f(name: str, default: float) -> float:
    try:
        return float(os.environ.get(name, default))
    except ValueError:
        return default


def _parse_tokens(raw: str) -> dict[str, tuple[str, str]]:
    """OPSPILOT_TOKENS="alice:approver:tokA,bob:operator:tokB" -> {token: (user, role)}"""
    out: dict[str, tuple[str, str]] = {}
    for part in filter(None, (p.strip() for p in raw.split(","))):
        bits = part.split(":")
        if len(bits) == 3 and all(bits):
            user, role, token = bits
            if role in {"viewer", "operator", "approver", "admin"}:
                out[token] = (user, role)
    return out


@dataclass(frozen=True)
class Settings:
    db_path: str = "opspilot.db"
    # Pacing so the UI can show the agents working. 0 in tests and benchmarks.
    step_delay_s: float = 0.5
    # Tool runtime
    tool_timeout_s: float = 3.0
    tool_max_retries: int = 3
    fallback_enabled: bool = True
    backoff_base_s: float = 0.25
    backoff_cap_s: float = 2.0
    # Confidence / abstention
    confidence_threshold: float = 0.60
    # Auth: "dev" = no auth, identity "dev-operator" (flagged unauthenticated in audit); "token" = bearer tokens
    auth_mode: str = "dev"
    tokens: dict[str, tuple[str, str]] = field(default_factory=dict)
    require_four_eyes: bool = True
    # Approvals
    approval_backend: str = "local"  # local | truefoundry
    approval_ttl_s: float = 1800.0
    # TrueFoundry MCP Gateway tool approval (https://www.truefoundry.com/docs/ai-gateway/mcp/mcp-tool-approval)
    truefoundry_mcp_url: str = ""            # full MCP endpoint of the OpsPilot server as exposed by the gateway (copied from the TrueFoundry UI)
    truefoundry_token: str = ""              # gateway API token for the OpsPilot service identity (server-side only)
    truefoundry_tool_name: str = "opspilot_execute_recovery"  # tool name as the gateway exposes it (virtual servers may prefix it)
    truefoundry_poll_s: float = 5.0          # re-call interval while an approval is pending
    truefoundry_timeout_s: float = 15.0      # per gateway request
    truefoundry_max_failures: int = 3        # consecutive transport failures before the approval is failed closed
    # Backend-only authentication of the gateway -> OpsPilot MCP server hop (the gateway sends it as a bearer token)
    mcp_server_token: str = ""
    # Attestations that OpsPilot cannot verify from the gateway API; startup refuses truefoundry mode unless both are set.
    tf_assert_once_validity: bool = False         # the approval policy for the tool uses count-based validity with count 1
    tf_assert_requester_not_approver: bool = False  # the OpsPilot gateway identity does NOT hold the MCP Server Approver role / tenant admin
    # HTTP
    cors_origins: tuple[str, ...] = ("http://localhost:5173", "http://127.0.0.1:5173", "http://localhost:4173")
    telemetry_mode: str = "synthetic"

    def truefoundry_problems(self) -> list[str]:
        """Everything that must be true before approval_backend=truefoundry may start. Empty list = configured."""
        if self.approval_backend != "truefoundry":
            return []
        p = []
        if not self.truefoundry_mcp_url.startswith(("https://", "http://")):
            p.append("TRUEFOUNDRY_MCP_GATEWAY_URL must be the http(s) MCP endpoint of the OpsPilot server in your TrueFoundry MCP Gateway.")
        if not self.truefoundry_token:
            p.append("TRUEFOUNDRY_API_TOKEN is required (server-side gateway token for the OpsPilot service identity).")
        if len(self.mcp_server_token) < 24:
            p.append("OPSPILOT_MCP_SERVER_TOKEN must be set to a random secret of at least 24 characters; the /mcp endpoint refuses all calls without it.")
        if self.auth_mode != "token":
            p.append("truefoundry approvals require OPSPILOT_AUTH_MODE=token (set OPSPILOT_TOKENS).")
        if not self.tf_assert_once_validity:
            p.append("Set TRUEFOUNDRY_ASSERT_ONCE_VALIDITY=1 only after configuring the approval policy with validity count-based, count 1 (a time window would let other calls ride the grant).")
        if not self.tf_assert_requester_not_approver:
            p.append("Set TRUEFOUNDRY_ASSERT_REQUESTER_NOT_APPROVER=1 only after confirming the OpsPilot gateway identity has no MCP Server Approver role and is not a tenant admin (four-eyes).")
        if not self.truefoundry_tool_name:
            p.append("TRUEFOUNDRY_MCP_TOOL_NAME must not be empty.")
        return p

    @classmethod
    def from_env(cls) -> "Settings":
        tokens = _parse_tokens(os.environ.get("OPSPILOT_TOKENS", ""))
        mode = os.environ.get("OPSPILOT_AUTH_MODE", "token" if tokens else "dev")
        cors = tuple(o.strip() for o in os.environ.get("OPSPILOT_CORS_ORIGINS", "").split(",") if o.strip())
        return cls(
            db_path=os.environ.get("OPSPILOT_DB", "opspilot.db"),
            step_delay_s=_f("OPSPILOT_STEP_DELAY", 0.5),
            tool_timeout_s=_f("OPSPILOT_TOOL_TIMEOUT", 3.0),
            tool_max_retries=int(_f("OPSPILOT_TOOL_RETRIES", 3)),
            backoff_base_s=_f("OPSPILOT_BACKOFF_BASE", 0.25),
            backoff_cap_s=_f("OPSPILOT_BACKOFF_CAP", 2.0),
            confidence_threshold=_f("OPSPILOT_CONFIDENCE_THRESHOLD", 0.60),
            auth_mode=mode,
            tokens=tokens,
            require_four_eyes=os.environ.get("OPSPILOT_FOUR_EYES", "1") != "0",
            approval_backend=os.environ.get("OPSPILOT_APPROVAL_BACKEND", "local"),
            approval_ttl_s=_f("OPSPILOT_APPROVAL_TTL", 1800.0),
            truefoundry_mcp_url=os.environ.get("TRUEFOUNDRY_MCP_GATEWAY_URL", ""),
            truefoundry_token=os.environ.get("TRUEFOUNDRY_API_TOKEN", ""),
            truefoundry_tool_name=os.environ.get("TRUEFOUNDRY_MCP_TOOL_NAME", "opspilot_execute_recovery"),
            truefoundry_poll_s=_f("TRUEFOUNDRY_POLL_INTERVAL", 5.0),
            truefoundry_timeout_s=_f("TRUEFOUNDRY_REQUEST_TIMEOUT", 15.0),
            truefoundry_max_failures=int(_f("TRUEFOUNDRY_MAX_FAILURES", 3)),
            mcp_server_token=os.environ.get("OPSPILOT_MCP_SERVER_TOKEN", ""),
            tf_assert_once_validity=os.environ.get("TRUEFOUNDRY_ASSERT_ONCE_VALIDITY", "0") == "1",
            tf_assert_requester_not_approver=os.environ.get("TRUEFOUNDRY_ASSERT_REQUESTER_NOT_APPROVER", "0") == "1",
            cors_origins=cors or cls.cors_origins,
        )
