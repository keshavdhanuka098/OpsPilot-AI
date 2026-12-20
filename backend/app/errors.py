"""Tool/agent error taxonomy. `retryable` decides whether the runner retries; `fallback_ok` whether an
alternate read-only source is worth trying; `evidence_gap` whether the failure becomes 'missing evidence'."""
from __future__ import annotations


class ToolError(Exception):
    error_class = "internal"
    retryable = False
    fallback_ok = False

    def __init__(self, message: str = ""):
        super().__init__(message or self.error_class)


class ToolTimeout(ToolError):
    error_class, retryable, fallback_ok = "timeout", True, True


class ToolUnavailable(ToolError):
    error_class, retryable, fallback_ok = "unavailable", True, True


class ToolRateLimited(ToolError):
    error_class, retryable, fallback_ok = "rate_limited", True, True


class NoData(ToolError):
    """The source answered but has nothing: a real evidence gap, not an outage. Never retried."""
    error_class, retryable, fallback_ok = "no_data", False, False


class InvalidArguments(ToolError):
    error_class = "invalid_arguments"


class PermissionDenied(ToolError):
    error_class = "permission_denied"


class ToolInternal(ToolError):
    error_class, retryable, fallback_ok = "internal", True, False


class PolicyViolation(Exception):
    def __init__(self, message: str, rules: list[str] | None = None, status: int = 409):
        super().__init__(message)
        self.rules = rules or []
        self.status = status


class ApprovalError(Exception):
    def __init__(self, message: str, status: int = 403):
        super().__init__(message)
        self.status = status
