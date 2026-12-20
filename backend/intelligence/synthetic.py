"""Reproducible SYNTHETIC incidents. Nothing here is production data.

A latent stress process (per-edge delays, jittered gains, non-linear metric curves, noise and outlier spikes)
generates metrics, logs, change events and on-demand probes. The simulator in ``simulation.py`` uses a simpler
model on purpose, so its fidelity check against this data is a real test and not a tautology.

``truth`` (true root, mechanism, acceptable strategies, truly affected services) is kept in the case and is
NEVER handed to an agent. It is read only by ``evaluate.py`` and the tests.

Same (scenario, seed) => byte-identical telemetry.
"""
from __future__ import annotations

import math
import random
import re
import uuid
from dataclasses import dataclass, field
from datetime import datetime, timezone

import networkx as nx

from .graph import DependencyGraph
from .models import (Change, Contention, Dependency, LogLine, Series, Service, SourceUnavailable, Topology, stable_seed)

T_DETECT = int(datetime(2026, 1, 15, 10, 0, tzinfo=timezone.utc).timestamp() * 1000)
MIN = 60_000
N_POINTS = 60
METRICS = ("error_rate", "latency_p99_ms", "saturation_pct", "rps")


# ----------------------------------------------------------------------------- topology
def build_topology() -> Topology:
    S = Service
    services = [
        S("web-frontend", "Web Frontend", "user_facing", 1.0),
        S("mobile-api", "Mobile API", "user_facing", 0.8),
        S("checkout", "Checkout", "user_facing", 1.0),
        S("search", "Search", "user_facing", 0.5),
        S("order-service", "Order Service", "service", 0.8),
        S("cart-service", "Cart Service", "service", 0.6),
        S("catalog-service", "Catalog Service", "service", 0.5),
        S("inventory-api", "Inventory API", "service", 0.4),
        S("auth-service", "Auth Service", "service", 0.7),
        S("payment-gateway", "Payment Gateway", "external", 0.9, capabilities=("secondary_route",)),
        S("db-primary", "Primary Database", "resource", 0.6, capabilities=("read_replica",)),
        S("cache-redis", "Redis Cache", "resource", 0.5, capabilities=("autoscaling",)),
        S("inventory-sync", "Inventory Sync", "worker", 0.2, capabilities=("pausable",)),
    ]
    H, Sf = True, False
    deps = [
        Dependency("web-frontend", "checkout", H), Dependency("web-frontend", "search", Sf),
        Dependency("web-frontend", "auth-service", H), Dependency("web-frontend", "catalog-service", Sf),
        Dependency("mobile-api", "checkout", H), Dependency("mobile-api", "catalog-service", H),
        Dependency("mobile-api", "auth-service", H),
        Dependency("checkout", "order-service", H), Dependency("checkout", "payment-gateway", H),
        Dependency("checkout", "cart-service", H),
        Dependency("order-service", "db-primary", H), Dependency("order-service", "inventory-api", H),
        Dependency("order-service", "cache-redis", Sf),
        Dependency("cart-service", "cache-redis", H), Dependency("cart-service", "db-primary", Sf),
        Dependency("catalog-service", "db-primary", H), Dependency("catalog-service", "cache-redis", Sf),
        Dependency("inventory-api", "db-primary", H),
        Dependency("search", "catalog-service", H),
        Dependency("auth-service", "cache-redis", H),
        Dependency("inventory-sync", "db-primary", H),
    ]
    return Topology({s.id: s for s in services}, deps, [Contention("inventory-sync", "db-primary", 1.2)])


# per-role curve parameters for the (hidden) truth process
_ROLE = {
    "user_facing": dict(base_err=0.2, max_err=35.0, base_lat=300, lat_gain=8.0, base_sat=35, sat_peak=70, base_rps=900),
    "service": dict(base_err=0.15, max_err=25.0, base_lat=120, lat_gain=8.0, base_sat=40, sat_peak=75, base_rps=700),
    "resource": dict(base_err=0.02, max_err=15.0, base_lat=10, lat_gain=30.0, base_sat=45, sat_peak=98, base_rps=2500),
    "external": dict(base_err=0.3, max_err=30.0, base_lat=170, lat_gain=20.0, base_sat=33, sat_peak=70, base_rps=400),
    "worker": dict(base_err=0.1, max_err=10.0, base_lat=900, lat_gain=4.0, base_sat=38, sat_peak=92, base_rps=40),
}


# ----------------------------------------------------------------------------- scenario specs
@dataclass
class Fault:
    service: str
    onset_min: float        # index into the 60-minute window
    ramp_min: float
    intensity: float        # 0..1 latent stress at the source
    kind: str               # pool_contention | deploy_regression | provider_slow | cache_saturation
    rps_boost: float = 0.0  # extra traffic multiplier at full intensity (organic load)


@dataclass
class ChangeSpec:
    minutes_before_detect: float
    service: str
    kind: str
    ref: str
    summary: str
    previous_ref: str | None = None


@dataclass
class ScenarioSpec:
    id: str
    title: str
    description: str
    alert_service: str
    faults: list[Fault]
    changes: list[ChangeSpec]
    probes: dict[tuple[str, str], dict] = field(default_factory=dict)
    unavailable_metrics: set[str] = field(default_factory=set)   # service ids or "*"
    unavailable_logs: set[str] = field(default_factory=set)
    changes_unavailable: bool = False
    symptom_mix: dict[str, list[tuple[str, float]]] = field(default_factory=dict)
    truth: dict = field(default_factory=dict)
    injected_log: tuple[str, str] | None = None     # (service, message): adversarial log line for injection tests


@dataclass
class IncidentCase:
    id: str
    title: str
    description: str
    seed: int
    t_detect: int
    topology: Topology
    source: "SyntheticTelemetry"
    alert: dict
    truth: dict          # evaluation only. Never passed to agents.


# ----------------------------------------------------------------------------- telemetry source
class SyntheticTelemetry:
    synthetic = True

    def __init__(self, series: dict[tuple[str, str], Series], logs: dict[str, list[LogLine]], changes: list[Change],
                 probes: dict[tuple[str, str], dict], unavail_metrics: set[str], unavail_logs: set[str], changes_unavailable: bool):
        self._series, self._logs, self._changes, self._probes = series, logs, changes, probes
        self._um, self._ul, self._cu = unavail_metrics, unavail_logs, changes_unavailable
        self.queries: list[tuple[str, str, str]] = []          # audit of every query actually made

    def metric(self, service: str, name: str) -> Series:
        self.queries.append(("metric", service, name))
        if "*" in self._um or service in self._um or (service, name) not in self._series:
            raise SourceUnavailable(f"no {name} samples for {service}")
        return self._series[(service, name)]

    def logs(self, service: str) -> list[LogLine]:
        self.queries.append(("logs", service, ""))
        if "*" in self._ul or service in self._ul:
            raise SourceUnavailable(f"log source for {service} unavailable")
        return list(self._logs.get(service, []))

    def changes(self) -> list[Change]:
        self.queries.append(("changes", "", ""))
        if self._cu:
            raise SourceUnavailable("change log unavailable")
        return list(self._changes)

    def probe(self, kind: str, service: str) -> dict:
        self.queries.append(("probe", service, kind))
        d = self._probes.get((kind, service))
        if d is None:
            raise SourceUnavailable(f"probe {kind} for {service} is not available")
        return dict(d)


# ----------------------------------------------------------------------------- the truth process
def _smooth(x: float) -> float:
    x = min(1.0, max(0.0, x))
    return x * x * (3 - 2 * x)


def _stress(topo: Topology, g: DependencyGraph, faults: list[Fault], rnd: random.Random) -> dict[str, list[float]]:
    imp = g.impact
    gain = {(a, b): min(1.0, d["strength"] * rnd.uniform(0.75, 1.25)) for a, b, d in imp.edges(data=True)}
    delay = {(a, b): rnd.choice((1, 2, 3)) for a, b in imp.edges}
    own = {n: [0.0] * N_POINTS for n in imp}
    for f in faults:
        for t in range(N_POINTS):
            own[f.service][t] = max(own[f.service][t], f.intensity * _smooth((t - f.onset_min) / max(0.5, f.ramp_min)))
    # Time-stepped (every edge has a delay >= 1 minute), so cycles such as worker <-> shared resource are fine.
    s: dict[str, list[float]] = {n: [0.0] * N_POINTS for n in imp}
    for t in range(N_POINTS):
        for n in imp:
            v = own[n][t]
            for j in imp.predecessors(n):
                tt = t - delay[(j, n)]
                if tt >= 0:
                    v = max(v, gain[(j, n)] * s[j][tt])
            s[n][t] = min(1.0, v)
    return s


def _metrics(topo: Topology, stress: dict[str, list[float]], faults: list[Fault], rnd: random.Random) -> dict[tuple[str, str], Series]:
    out: dict[tuple[str, str], Series] = {}
    boost = {f.service: f for f in faults if f.rps_boost}
    for sid in sorted(topo.services):
        p = dict(_ROLE[topo.services[sid].role])
        for k in ("base_err", "base_lat", "base_sat", "base_rps"):
            p[k] *= rnd.uniform(0.85, 1.15)
        rows = {m: [] for m in METRICS}
        for t in range(N_POINTS):
            s = stress[sid][t]
            err = p["base_err"] + (p["max_err"] - p["base_err"]) * s ** 1.2
            lat = p["base_lat"] * (1 + p["lat_gain"] * s ** 1.5)
            sat = p["base_sat"] + (p["sat_peak"] - p["base_sat"]) * s ** 0.9 if topo.services[sid].role in ("resource", "worker") else p["base_sat"] + 30 * s
            rps = p["base_rps"]
            if sid in boost:
                f = boost[sid]
                rps *= 1 + f.rps_boost * _smooth((t - f.onset_min + 2) / max(0.5, f.ramp_min))
            err += rnd.gauss(0, 0.12 + 0.03 * err)
            lat *= math.exp(rnd.gauss(0, 0.05))
            sat += rnd.gauss(0, 1.2)
            rps *= math.exp(rnd.gauss(0, 0.04))
            if rnd.random() < 0.02:              # outlier spike: must NOT be mistaken for an incident onset
                err += rnd.uniform(0.8, 1.6) * (1 + 0.1 * p["max_err"] / 10)
                lat *= rnd.uniform(1.4, 2.0)
            rows["error_rate"].append(max(0.0, err))
            rows["latency_p99_ms"].append(max(1.0, lat))
            rows["saturation_pct"].append(min(100.0, max(0.0, sat)))
            rows["rps"].append(max(0.0, rps))
        for m in METRICS:
            out[(sid, m)] = Series(sid, m, [(T_DETECT - (N_POINTS - 1 - i) * MIN, round(v, 3)) for i, v in enumerate(rows[m])])
    return out


def _hex(rnd: random.Random, n: int = 6) -> str:
    return "".join(rnd.choice("0123456789abcdef") for _ in range(n))


def _logs(topo: Topology, g: DependencyGraph, spec: ScenarioSpec, stress: dict[str, list[float]], series: dict, changes: list[Change],
          rnd: random.Random) -> dict[str, list[LogLine]]:
    out: dict[str, list[LogLine]] = {s: [] for s in topo.services}
    faults = {f.service: f for f in spec.faults}
    t0 = T_DETECT - (N_POINTS - 1) * MIN

    def add(sid, t, lvl, msg):
        out[sid].append(LogLine(t0 + t * MIN + rnd.randrange(0, 59_000), lvl, sid, msg))

    def symptom(sid: str, callee: str) -> tuple[str, str]:
        r = topo.services[callee].role
        if callee == "db-primary":
            return "ERROR", f"timeout acquiring connection from pool {callee} after 3000ms caller={sid}"
        if r == "resource":
            return "ERROR", f"redis command timeout after 500ms target={callee} caller={sid}"
        if r == "external":
            return "ERROR", f"payment.authorize timeout after 2500ms target={callee}"
        return "ERROR", f"upstream call to {callee} failed: timeout after 3000ms (HTTP 504) target={callee}"

    for sid in sorted(topo.services):
        errs = [v for _, v in series[(sid, "error_rate")].points]
        for t in range(N_POINTS):
            add(sid, t, "INFO", f"request completed path=/api/v{rnd.randint(1, 3)}/{rnd.choice(['items', 'cart', 'session', 'ping'])} status=200 latency={rnd.randint(18, 240)}ms")
            if rnd.random() < 0.05:
                add(sid, t, "WARN", f"retrying idempotent call attempt={rnd.randint(1, 2)} backoff={rnd.choice((50, 100, 200))}ms")
            s = stress[sid][t]
            n = int(round(min(8.0, errs[t] / 2.0 + rnd.random() * 0.6))) if errs[t] > 1.0 else 0
            f = faults.get(sid)
            if f and s > 0.1:
                for _ in range(max(1, n)):
                    if f.kind == "deploy_regression":
                        add(sid, t, "ERROR", f"NullPointerException in PricingRule.apply cart={uuid.UUID(int=rnd.getrandbits(128))}")
                    elif f.kind == "provider_slow":
                        add(sid, t, "WARN", f"acquirer-1 responded in {rnd.randint(2900, 3600)}ms (limit 2500ms)")
                    elif f.kind == "cache_saturation":
                        add(sid, t, "WARN", f"evicted_keys={rnd.randint(2000, 9000)} used_memory={rnd.randint(96, 99)}%")
                        add(sid, t, "ERROR", "OOM command not allowed when used memory > 'maxmemory'")
                    elif f.kind == "pool_contention":
                        add(sid, t, "WARN", f"shard {rnd.randint(1, 64)} retry {rnd.randint(1, 5)}/5: connection acquire timeout")
                continue
            if n and s > 0.1:
                callees = [c for c in g.dep.successors(sid) if stress[c][max(0, t - 1)] > 0.1]
                if sid in spec.symptom_mix:
                    for _ in range(n):
                        kind = rnd.choices([k for k, _ in spec.symptom_mix[sid]], [w for _, w in spec.symptom_mix[sid]])[0]
                        if kind == "payment":
                            add(sid, t, "ERROR", "payment.authorize timeout after 2500ms target=payment-gateway")
                        else:
                            add(sid, t, "WARN", f"guest cart fetch slow p99={rnd.randint(1200, 1900)}ms")
                elif callees:
                    j = max(callees, key=lambda c: stress[c][max(0, t - 1)])
                    for _ in range(n):
                        add(sid, t, *symptom(sid, j))
    for c in changes:
        t = int((c.ts - t0) / MIN)
        if c.kind == "deploy":
            out[c.service].append(LogLine(c.ts + 5_000, "INFO", c.service, f"deploy {c.ref} rollout complete (100%)"))
        else:
            out[c.service].append(LogLine(c.ts + 5_000, "INFO", c.service, f"config reloaded rev={c.ref}: {c.summary}"))
    if spec.injected_log:
        sid, msg = spec.injected_log
        for k in range(6):   # repeated so it is large enough to surface as evidence and reach any LLM digest
            out[sid].append(LogLine(T_DETECT - (4 + k) * MIN, "ERROR", sid, msg))
    for sid in out:
        out[sid].sort(key=lambda l: (l.ts, l.message))
    return out


# ----------------------------------------------------------------------------- scenarios
def _decoys(*items: tuple) -> list[ChangeSpec]:
    return [ChangeSpec(m, s, k, ref, summ, prev) for m, s, k, ref, summ, prev in items]


def specs() -> dict[str, ScenarioSpec]:
    D = T_DETECT
    out: dict[str, ScenarioSpec] = {}

    out["pool-exhaustion"] = ScenarioSpec(
        "pool-exhaustion", "Checkout failures from database pool exhaustion",
        "A config change multiplies Inventory Sync workers, which hold most database connections and starve the services that share the pool.",
        "checkout",
        [Fault("inventory-sync", 44, 3, 0.9, "pool_contention")],
        [ChangeSpec(16, "inventory-sync", "config", "8f31c2", "INVENTORY_SYNC_WORKERS 4 -> 32", "7a02d9")]
        + _decoys((35, "search", "deploy", "v5.2.1", "Search ranking tweak", "v5.2.0"), (120, "auth-service", "config", "c19e44", "token ttl 3600 -> 7200", "b0d7a1")),
        probes={("resource_holders", "db-primary"): {"holders": {"inventory-sync": 63, "order-service": 22, "inventory-api": 9, "catalog-service": 6}}},
        truth=dict(root="inventory-sync", mechanism="config_change", abstain=False, strategies=["revert_config", "pause_worker"]))

    out["bad-deploy"] = ScenarioSpec(
        "bad-deploy", "Checkout errors after an Order Service release",
        "A release of Order Service throws exceptions in pricing. Database, cache and payments are healthy.",
        "checkout",
        [Fault("order-service", 47, 2, 0.55, "deploy_regression")],
        [ChangeSpec(13, "order-service", "deploy", "v2.31.0", "Deploy v2.30.2 -> v2.31.0", "v2.30.2")]
        + _decoys((40, "catalog-service", "config", "e51a07", "catalog page size 24 -> 48", "9c8d11"), (300, "cart-service", "deploy", "v1.9.4", "Cart totals fix", "v1.9.3")),
        truth=dict(root="order-service", mechanism="bad_deploy", abstain=False, strategies=["rollback_deploy"]))

    out["provider-degraded"] = ScenarioSpec(
        "provider-degraded", "Payment authorisations slow at the provider",
        "The external payment provider is slow. Internal services are healthy, and an unrelated Cart Service deploy shortly before looks suspicious.",
        "checkout",
        [Fault("payment-gateway", 45, 3, 0.8, "provider_slow")],
        _decoys((26, "cart-service", "deploy", "v1.9.5", "Cart UI copy change", "v1.9.4"), (200, "order-service", "config", "a77f30", "timeout 2s -> 3s", "5e21c8")),
        probes={("provider_span", "payment-gateway"): {"provider_hop_pct": 92}},
        truth=dict(root="payment-gateway", mechanism="dependency_degraded", abstain=False, strategies=["failover_secondary", "circuit_breaker"]))

    out["cache-saturation"] = ScenarioSpec(
        "cache-saturation", "Web errors from an organically saturated cache",
        "Traffic growth saturates the Redis cache. No change preceded it. An older Auth Service deploy is a tempting but wrong explanation.",
        "web-frontend",
        [Fault("cache-redis", 43, 5, 0.9, "cache_saturation", rps_boost=0.8)],
        _decoys((50, "auth-service", "deploy", "v3.4.0", "Auth session refactor", "v3.3.9")),
        probes={("resource_holders", "cache-redis"): {"holders": {"cart-service": 31, "auth-service": 28, "catalog-service": 24, "order-service": 17}}},
        truth=dict(root="cache-redis", mechanism="resource_saturation", abstain=False, strategies=["scale_out"]))

    out["ambiguous-no-telemetry"] = ScenarioSpec(
        "ambiguous-no-telemetry", "Intermittent checkout timeouts, decisive telemetry missing",
        "Checkout times out intermittently. Payment Gateway metrics, logs and provider traces are unavailable, and a Cart Service deploy is a competing explanation.",
        "checkout",
        [Fault("payment-gateway", 40, 10, 0.30, "provider_slow"), Fault("cart-service", 38, 6, 0.12, "deploy_regression")],
        _decoys((23, "cart-service", "deploy", "v1.9.6", "Cart pricing refactor", "v1.9.5")),
        unavailable_metrics={"payment-gateway"}, unavailable_logs={"payment-gateway"},
        symptom_mix={"checkout": [("payment", 0.6), ("cart", 0.4)]},
        truth=dict(root="payment-gateway", mechanism="dependency_degraded", abstain=True, strategies=[]))

    out["concurrent-faults"] = ScenarioSpec(
        "concurrent-faults", "Two simultaneous faults",
        "An Order Service release regresses at the same time the payment provider slows down. Both are well supported, so a single-cause diagnosis would be a guess.",
        "checkout",
        [Fault("order-service", 46, 2, 0.45, "deploy_regression"), Fault("payment-gateway", 46, 3, 0.45, "provider_slow")],
        [ChangeSpec(14, "order-service", "deploy", "v2.32.0", "Deploy v2.31.0 -> v2.32.0", "v2.31.0")],
        probes={("provider_span", "payment-gateway"): {"provider_hop_pct": 90}},
        truth=dict(root=None, mechanism=None, abstain=True, multi_cause=["order-service", "payment-gateway"], strategies=[]))

    out["telemetry-blackout"] = ScenarioSpec(
        "telemetry-blackout", "Checkout incident during a telemetry blackout",
        "Metrics, logs, change history and probes are all unavailable. Only the alert itself is known.",
        "checkout",
        [Fault("inventory-sync", 44, 3, 0.9, "pool_contention")],
        [ChangeSpec(16, "inventory-sync", "config", "8f31c2", "INVENTORY_SYNC_WORKERS 4 -> 32", "7a02d9")],
        unavailable_metrics={"*"}, unavailable_logs={"*"}, changes_unavailable=True,
        truth=dict(root=None, mechanism=None, abstain=True, strategies=[]))
    return out


def scenario_ids() -> list[str]:
    return list(specs())


def build_case(scenario_id: str, seed: int = 0, *, injected_log: tuple[str, str] | None = None) -> IncidentCase:
    spec = specs()[scenario_id]
    if injected_log:
        spec.injected_log = injected_log
    topo = build_topology()
    g = DependencyGraph.build(topo)
    rnd = random.Random(stable_seed("world", scenario_id, seed))
    faults = [Fault(f.service, f.onset_min + rnd.uniform(-1.5, 1.5), f.ramp_min, min(1.0, f.intensity * rnd.uniform(0.92, 1.08)), f.kind, f.rps_boost)
              for f in spec.faults]
    stress = _stress(topo, g, faults, rnd)
    series = _metrics(topo, stress, faults, rnd)
    changes = [Change(f"chg-{i}", D_ts(c.minutes_before_detect), c.service, c.kind, c.ref, c.summary, c.previous_ref)
               for i, c in enumerate(sorted(spec.changes, key=lambda c: -c.minutes_before_detect))]
    logs = _logs(topo, g, spec, stress, series, changes, rnd)
    probes = {}
    for k, v in spec.probes.items():
        v = dict(v)
        if "holders" in v:  # jitter shares but keep the ranking
            v["holders"] = {h: max(1, int(round(p + rnd.uniform(-3, 3)))) for h, p in v["holders"].items()}
        probes[k] = v
    src = SyntheticTelemetry(series, logs, changes, probes, set(spec.unavailable_metrics), set(spec.unavailable_logs), spec.changes_unavailable)
    a_series = series[(spec.alert_service, "error_rate")].points
    observed = round(sum(v for _, v in a_series[-3:]) / 3, 2)
    alert = dict(service=spec.alert_service, metric="error_rate", threshold=topo.services[spec.alert_service].slo_error, observed=observed, t=T_DETECT)
    # latent truth: which services were really degraded at detection (latent stress, not noisy telemetry)
    affected = sorted(n for n in stress if stress[n][-1] >= 0.15)
    truth = dict(spec.truth, affected=affected)
    return IncidentCase(scenario_id, spec.title, spec.description, seed, T_DETECT, topo, src, alert, truth)


def D_ts(minutes_before: float) -> int:
    return int(T_DETECT - minutes_before * MIN)
