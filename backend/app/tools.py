"""Tool runtime: every agent action goes through here.

* Access control: an agent may only call tools on its allow-list (`catalog.AGENTS`).
* Argument validation before any call.
* Timeout detection (`asyncio.wait_for`) and error classification (`errors.py`).
* Retry with exponential backoff + jitter, for retryable errors on read-only tools only.
* Alternate read-only source (`replica`) when the primary stays down; the result is flagged stale.
* Write tools are never retried automatically (a retry could repeat a side effect).
* Every attempt is recorded for the Agent Control Room and in the database.
"""
from __future__ import annotations

import asyncio
import random
import time
from dataclasses import dataclass, field
from typing import Any, Awaitable, Callable

from .catalog import AGENT_BY_ID
from .config import Settings
from .errors import InvalidArguments, NoData, PermissionDenied, ToolError, ToolTimeout
from .util import now_ms


@dataclass
class ToolSpec:
    name: str
    read_only: bool
    handler: Callable[..., Awaitable[Any]]  # (source: str, **args) -> data
    required: tuple[str, ...] = ()
    sources: tuple[str, ...] = ("local",)
    summarize: Callable[[Any], str] = lambda d: "ok"
    timeout_s: float | None = None


@dataclass
class ToolResult:
    data: Any
    source: str
    attempts: int
    used_fallback: bool
    stale: bool = False
    recovered: bool = False
    summary: str = ""


class ToolFailure(Exception):
    """Raised after retries/fallback are exhausted. Carries the classification for the caller."""

    def __init__(self, tool: str, error_class: str, message: str, attempts: int, evidence_gap: bool):
        super().__init__(f"{tool}: {message}")
        self.tool, self.error_class, self.message, self.attempts, self.evidence_gap = tool, error_class, message, attempts, evidence_gap


def _fmt_args(args: dict) -> str:
    return " ".join(f"{k}={v}" for k, v in args.items() if v is not None)


class ToolRunner:
    def __init__(self, settings: Settings, store, incident_id: str | None, specs: dict[str, ToolSpec], recorder_for: Callable[[str], Any]):
        self.s, self.store, self.iid, self.specs, self.recorder_for = settings, store, incident_id, specs, recorder_for
        self._rnd = random.Random(f"{incident_id}")

    def _backoff(self, attempt: int) -> float:
        base = min(self.s.backoff_cap_s, self.s.backoff_base_s * 2 ** (attempt - 1))
        return base * (0.75 + 0.5 * self._rnd.random())

    async def call(self, agent: str, tool: str, args: dict | None = None, *, key: str | None = None) -> ToolResult:
        args = dict(args or {})
        rec = self.recorder_for(agent)
        spec = self.specs.get(tool)
        shown = _fmt_args(args)
        if spec is None or tool not in AGENT_BY_ID[agent]["tools"]:
            rec.tool(tool, shown, "error", 0, "denied: tool not permitted for this agent")
            rec.error(f"{tool} denied for {agent}: not on this agent's tool allow-list", False)
            self.store.audit(agent, "agent", "tool.denied", self.iid, {"tool": tool})
            raise PermissionDenied(f"agent '{agent}' may not call '{tool}'")
        missing = [r for r in spec.required if args.get(r) in (None, "")]
        if missing:
            rec.tool(tool, shown, "error", 0, f"invalid arguments: missing {', '.join(missing)}")
            raise InvalidArguments(f"{tool}: missing {', '.join(missing)}")

        timeout = spec.timeout_s or self.s.tool_timeout_s
        total_attempts, used_fallback, last_err, first_failed = 0, False, None, False
        t_start = time.perf_counter()
        sources = list(spec.sources) if self.s.fallback_enabled else list(spec.sources)[:1]
        for si, source in enumerate(sources):
            max_attempts = 1 if (not spec.read_only or source == "local") else (1 + self.s.tool_max_retries if si == 0 else 2)
            if spec.sources == ("local",) and spec.read_only:
                max_attempts = 1 + 1  # local pure tools: a single retry for a transient internal error
            attempt = 0
            while attempt < max_attempts:
                attempt += 1
                total_attempts += 1
                t0 = time.perf_counter()
                label = shown + (f" via {source}" if source not in ("local", "primary") else "") + (f" (retry {attempt - 1})" if attempt > 1 else "")
                try:
                    data = await asyncio.wait_for(spec.handler(source, **args), timeout)
                    dur = round((time.perf_counter() - t0) * 1000)
                    summary = spec.summarize(data)
                    stale = bool(isinstance(data, dict) and data.get("stale"))
                    rec.tool(tool, label, "ok", dur, summary + (f" (replica, {data.get('lagSec', 0) // 60} min behind)" if stale else ""))
                    recovered = total_attempts > 1
                    if recovered:
                        rec.error(f"{tool} recovered after {total_attempts - 1} failed attempt{'s' if total_attempts > 2 else ''}" + (" using the replica source" if used_fallback else ""), True)
                    self.store.log_tool_call(self.iid, agent, tool, True, total_attempts, recovered, used_fallback, last_err.error_class if last_err else None, round((time.perf_counter() - t_start) * 1000))
                    return ToolResult(data, source, total_attempts, used_fallback, stale, recovered, summary)
                except asyncio.TimeoutError:
                    err: ToolError = ToolTimeout(f"timed out after {round(timeout * 1000)} ms")
                    dur = round(timeout * 1000)
                except ToolError as e:
                    err, dur = e, round((time.perf_counter() - t0) * 1000)
                except Exception as e:  # unexpected: classify as internal, not retryable here
                    from .errors import ToolInternal
                    err, dur = ToolInternal(f"{type(e).__name__}: {e}"), round((time.perf_counter() - t0) * 1000)
                    err.retryable = False
                last_err = err
                first_failed = True
                will_retry = err.retryable and spec.read_only and attempt < max_attempts
                rec.tool(tool, label, "retrying" if will_retry else "error", dur, f"{err.error_class}: {err}")
                if will_retry:
                    rec.retry()
                    await asyncio.sleep(self._backoff(attempt))
                    continue
                break
            # source exhausted
            if last_err is not None and not last_err.fallback_ok:
                break
            if si + 1 < len(sources):
                used_fallback = True
                rec.trace(f"{tool}: {source} source failed ({last_err.error_class}); trying the alternate read-only source.", "decision")
        assert last_err is not None
        gap = isinstance(last_err, NoData) or last_err.fallback_ok
        if isinstance(last_err, NoData):  # an absence of data is a finding (evidence gap), not an agent error
            rec.trace(f"{tool}: no data available ({last_err}). Recorded as missing evidence.", "info")
        else:
            rec.error(f"{tool} failed after {total_attempts} attempt{'s' if total_attempts != 1 else ''}: {last_err.error_class} — {last_err}", False)
        self.store.log_tool_call(self.iid, agent, tool, False, total_attempts, False, used_fallback, last_err.error_class, round((time.perf_counter() - t_start) * 1000))
        raise ToolFailure(tool, last_err.error_class, str(last_err), total_attempts, gap)
