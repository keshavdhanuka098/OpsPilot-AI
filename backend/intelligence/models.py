"""Plain data types shared by every module. No behaviour beyond tiny helpers."""
from __future__ import annotations

import hashlib
from dataclasses import dataclass, field
from typing import Any, Protocol

MECHANISMS = ("bad_deploy", "config_change", "resource_saturation", "dependency_degraded")
ROLES = ("user_facing", "service", "resource", "external", "worker")


def stable_id(prefix: str, *parts: Any) -> str:
    """Deterministic short id: same inputs, same id, in every process."""
    h = hashlib.sha1("|".join(str(p) for p in parts).encode()).hexdigest()[:8]
    return f"{prefix}-{h}"


def stable_seed(*parts: Any) -> int:
    """Process-independent seed (Python's hash() is salted per process, so it is never used)."""
    return int(hashlib.sha256("|".join(str(p) for p in parts).encode()).hexdigest()[:12], 16)


# --------------------------------------------------------------------------- topology
@dataclass(frozen=True)
class Service:
    id: str
    name: str
    role: str
    weight: float                      # business weight 0..1 (used for blast-radius impact)
    slo_error: float = 2.0             # % error-rate SLO
    capabilities: tuple[str, ...] = ()  # e.g. "secondary_route", "autoscaling", "feature_flag"


@dataclass(frozen=True)
class Dependency:
    caller: str
    callee: str
    hard: bool = True                  # hard: a callee failure fails the caller; soft: a fallback exists


@dataclass(frozen=True)
class Contention:
    consumer: str                      # a heavy consumer (e.g. a batch worker)...
    resource: str                      # ...that can exhaust a shared resource
    strength: float = 1.0


@dataclass
class Topology:
    services: dict[str, Service]
    deps: list[Dependency]
    contentions: list[Contention] = field(default_factory=list)

    def ids(self) -> list[str]:
        return sorted(self.services)


# --------------------------------------------------------------------------- telemetry
@dataclass
class Series:
    service: str
    metric: str                        # error_rate | latency_p99_ms | saturation_pct | rps
    points: list[tuple[int, float]]    # (epoch ms, value)


@dataclass(frozen=True)
class LogLine:
    ts: int
    level: str
    service: str
    message: str


@dataclass(frozen=True)
class Change:
    id: str
    ts: int
    service: str
    kind: str                          # deploy | config
    ref: str
    summary: str
    previous_ref: str | None = None    # recorded previous state => revert is possible


class SourceUnavailable(Exception):
    """The telemetry source cannot answer. This is a GAP in evidence, never evidence of health."""


class TelemetrySource(Protocol):
    def metric(self, service: str, name: str) -> Series: ...
    def logs(self, service: str) -> list[LogLine]: ...
    def changes(self) -> list[Change]: ...
    def probe(self, kind: str, service: str) -> dict: ...


# --------------------------------------------------------------------------- evidence & hypotheses
@dataclass(frozen=True)
class Evidence:
    id: str
    kind: str                          # metric | log | change | probe | topology
    signal: str                        # canonical signal name, e.g. metric.error_onset
    service: str | None
    ts: int | None
    summary: str
    data: dict
    source: str
    reliability: float


@dataclass
class Gap:
    """A question the available telemetry could not answer."""
    id: str
    kind: str
    service: str | None
    description: str
    reason: str                        # unavailable | not_collected
    request: dict | None = None        # how to obtain it, if obtainable on demand


@dataclass
class Link:
    evidence_ids: list[str]            # everything this single expectation rests on (counted ONCE in scoring)
    stance: str                        # supporting | contradicting
    strength: float                    # 0..1 diagnostic strength
    expectation: str
    rationale: str


@dataclass
class Missing:
    id: str
    expectation: str
    description: str
    importance: float
    service: str | None
    kind: str
    request: dict | None = None


@dataclass
class Hypothesis:
    id: str
    mechanism: str
    subject: str
    title: str
    description: str
    change_id: str | None = None
    via: str | None = None             # resource through which a change acts
    proposed_by: list[str] = field(default_factory=lambda: ["rules"])
    llm_rationale: str | None = None
    links: list[Link] = field(default_factory=list)
    missing: list[Missing] = field(default_factory=list)
    resolved_weight: float = 0.0       # importance of expectations that could be evaluated
    total_weight: float = 0.0          # importance of all expectations
    explained: float | None = None     # fraction of the alert's observed severity this cause can account for (None = not assessable)


# --------------------------------------------------------------------------- strategies
@dataclass(frozen=True)
class Effect:
    """One modelled change to the dependency model."""
    type: str                          # remove_source | scale_edges_from | scale_edges_into | transient_spike
    target: str
    applies_to: tuple[str, ...]        # mechanisms this effect addresses ("*" = all)
    mean: float                        # efficacy (fraction) or factor
    sd: float = 0.0
    delay_min: float = 2.0


@dataclass
class Strategy:
    id: str
    kind: str
    target: str
    title: str
    description: str
    effects: list[Effect]
    addresses: list[str]
    steps: list[str]
    preconditions: list[tuple[str, bool | None]]   # (text, verified: True | False | None=unverified)
    reversibility: str                 # full | partial | none
    rollback: bool
    cost: float                        # 0..1
    side_effects: list[tuple[str, float]]
    touches: list[str]
    proposed_by: str = "rules"
    params: dict = field(default_factory=dict)
