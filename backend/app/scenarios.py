"""Synthetic incident scenarios: raw telemetry fixtures plus ground truth.

IMPORTANT: everything in this module is SYNTHETIC. It exists so the platform can be exercised and
benchmarked end to end without production access. `truth` is used ONLY by benchmarks and tests (and by
the operations report's accuracy figure, which is labelled synthetic); the investigation, simulation and
safety code never reads it.
"""
from __future__ import annotations

import copy
import random
from dataclasses import dataclass, field


def m(lat, err, util):
    return None if lat is None else dict(latencyMs=lat, errorRate=err, utilization=util)


@dataclass
class Scenario:
    id: str
    title: str
    description: str
    severity: str
    summary: str
    alert: dict
    metrics_now: dict
    series: list
    logs: list
    changes: list = field(default_factory=list)
    log_stats: dict = field(default_factory=dict)
    traces: dict = field(default_factory=dict)
    extra: dict = field(default_factory=dict)
    gaps: list = field(default_factory=list)
    collectors_down: list = field(default_factory=list)
    fault_plan: dict = field(default_factory=dict)
    world: dict = field(default_factory=dict)
    truth: dict = field(default_factory=dict)
    notes: dict = field(default_factory=dict)
    tags: list = field(default_factory=list)


def S(base, peak, rise, span, noise, id, label, service, unit, threshold=None):
    return dict(id=id, label=label, service=service, unit=unit, threshold=threshold, base=base, peak=peak, riseMinute=rise, riseSpan=span, noise=noise)


def build_series(spec: dict, detected_at: int, seed: str) -> list[dict]:
    """31 one-minute points ending at detection time. Deterministic per (incident, series)."""
    rnd = random.Random(f"{seed}:{spec['id']}")
    pts = []
    for i in range(31):
        k = min(1.0, max(0.0, (i - spec["riseMinute"]) / max(1e-4, spec["riseSpan"])))
        eased = k * k * (3 - 2 * k)
        v = spec["base"] + (spec["peak"] - spec["base"]) * eased + (rnd.random() - 0.5) * 2 * spec["noise"]
        pts.append({"t": detected_at - (30 - i) * 60_000, "v": max(0.0, round(v * 10) / 10)})
    return pts


HEALTHY_M = {
    "inventory-sync": m(900, 0.1, 38), "database-pool": m(12, 0.0, 46), "inventory-api": m(95, 0.1, 37),
    "order-service": m(140, 0.2, 42), "payment-gateway": m(175, 0.3, 33), "checkout": m(310, 0.2, 35),
}


def healthy_metrics() -> dict:
    return copy.deepcopy(HEALTHY_M)


# ------------------------------------------------------------------------------------------------
# A. Pool exhaustion driven by Inventory Sync (strong evidence)
# ------------------------------------------------------------------------------------------------
def _pool_exhaustion() -> Scenario:
    return Scenario(
        id="pool-exhaustion",
        title="Checkout failures from database pool exhaustion",
        description="A configuration change raises Inventory Sync concurrency, exhausts the shared pool and cascades into Checkout. Evidence is strong; the agents proceed to recovery planning.",
        severity="critical",
        summary="Checkout error rate rose from 0.2% to 14.2%. Order Service and Inventory API are starved of database connections held by Inventory Sync workers.",
        alert=dict(service="checkout", metric="error_rate", threshold=2.0),
        metrics_now={**healthy_metrics(), "inventory-sync": m(4200, 2.1, 91), "database-pool": m(1850, 7.4, 98), "inventory-api": m(1320, 5.2, 64),
                     "order-service": m(940, 6.8, 71), "checkout": m(2650, 14.2, 58)},
        series=[
            S(46, 98, 21, 4, 2, "pool-util", "Database Pool — active connections", "database-pool", "%", 90),
            S(36, 91, 19, 2, 2, "sync-workers", "Inventory Sync — busy workers", "inventory-sync", "%"),
            S(0.2, 14.2, 26, 4, 0.3, "checkout-err", "Checkout — error rate", "checkout", "%", 2),
            S(140, 940, 23, 5, 25, "order-p99", "Order Service — p99 latency", "order-service", "ms", 800),
            S(175, 182, 30, 1, 6, "pay-p99", "Payment Gateway — p99 latency", "payment-gateway", "ms", 400),
        ],
        logs=[
            (-660, "WARN", "inventory-sync", "worker pool resized: workers=32 (was 4) — config rev 8f31c2"),
            (-540, "INFO", "inventory-sync", "batch sku-reconcile started shards=64 concurrency=32"),
            (-420, "WARN", "database-pool", "acquire wait 1.2s active=88/100 waiting=17"),
            (-360, "WARN", "inventory-api", "reservation lookup slow p99=1.3s"),
            (-300, "ERROR", "database-pool", "timeout acquiring connection after 3000ms caller=order-service"),
            (-270, "ERROR", "order-service", "OrderRepository.insert failed: PoolTimeout"),
            (-240, "ERROR", "database-pool", "pool saturated active=98/100 waiting=41"),
            (-180, "ERROR", "checkout", "POST /checkout 504 upstream=order-service"),
            (-120, "WARN", "inventory-sync", "shard 51 retry 2/5: connection acquire timeout"),
            (-60, "INFO", "payment-gateway", "authorisations nominal p99=180ms"),
            (-20, "ERROR", "checkout", "error rate 14.2% exceeds SLO threshold 2.0%"),
        ],
        changes=[dict(offsetSec=-660, service="inventory-sync", kind="config", ref="8f31c2",
                      summary="INVENTORY_SYNC_WORKERS 4 → 32", detail="Config revision 8f31c2 changed INVENTORY_SYNC_WORKERS from 4 to 32.")],
        traces=dict(connection_owners={"inventory-sync": 63, "order-service": 22, "inventory-api": 9, "other": 6},
                    span_breakdown={"order-service→database-pool": {"acquire_pct": 71}}),
        extra={"database-pool.cpu": 41, "database-pool.slow_queries": 0},
        gaps=[dict(id="pg-activity", title="No pg_stat_activity snapshot at saturation", kind="telemetry", service="database-pool", weight=0.25,
                   applies="resource_exhaustion", detail="Query-level breakdown was not captured, so connection holders are inferred from tags.",
                   remedy="Capture a pg_stat_activity snapshot while the pool is saturated."),
              dict(id="sync-logs-tail", title="Sync logs for shards 48–63 unavailable", kind="log", service="inventory-sync", weight=0.2,
                   applies="resource_exhaustion", detail="Log shipping lag of 9 minutes for the last 16 shards.",
                   remedy="Restore log shipping for the last Inventory Sync shards.")],
        world={}, truth=dict(root="inventory-sync", affected=["inventory-sync", "database-pool", "inventory-api", "order-service", "checkout"],
                              abstain=False, best_kind="revert_change", recovers=True),
        tags=["pool-exhaustion", "config-change", "batch"],
    )


# ------------------------------------------------------------------------------------------------
# B. Intermittent checkout timeouts, decisive telemetry missing => abstain
# ------------------------------------------------------------------------------------------------
def _payment_timeouts() -> Scenario:
    return Scenario(
        id="payment-timeouts",
        title="Intermittent checkout timeouts, cause undetermined",
        description="Checkout times out intermittently while Payment Gateway telemetry is unavailable. Confidence stays below threshold, so the agents abstain and ask for specific evidence.",
        severity="high",
        summary="Checkout error rate is 3.9% with intermittent payment authorisation timeouts, but Payment Gateway telemetry has been missing for 24 minutes.",
        alert=dict(service="checkout", metric="error_rate", threshold=2.0),
        metrics_now={**healthy_metrics(), "order-service": m(420, 1.1, 49), "payment-gateway": None, "checkout": m(1480, 3.9, 41)},
        series=[
            S(0.2, 3.9, 8, 14, 0.9, "checkout-err", "Checkout — error rate", "checkout", "%", 2),
            S(310, 1480, 8, 14, 140, "checkout-p99", "Checkout — p99 latency", "checkout", "ms", 1000),
            S(46, 47, 30, 1, 2, "pool-util", "Database Pool — active connections", "database-pool", "%", 90),
            S(140, 420, 14, 10, 30, "order-p99", "Order Service — p99 latency", "order-service", "ms", 800),
        ],
        logs=[
            (-1500, "WARN", "payment-gateway", "metrics exporter heartbeat lost"),
            (-900, "ERROR", "checkout", "payment.authorize timeout after 2500ms"),
            (-840, "ERROR", "checkout", "payment.authorize timeout after 2500ms"),
            (-600, "WARN", "checkout", "guest cart fetch slow p99=1.6s"),
            (-420, "ERROR", "checkout", "payment.authorize timeout after 2500ms"),
            (-300, "WARN", "order-service", "downstream checkout retries elevated"),
            (-120, "INFO", "database-pool", "pool nominal active=46/100 waiting=0"),
            (-30, "ERROR", "checkout", "error rate 3.9% exceeds SLO threshold 2.0%"),
        ],
        log_stats={"checkout": {"sampled": 300, "by_class": {"payment.authorize timeout": 183, "guest cart fetch slow": 117}}},
        traces=dict(connection_owners=None, span_breakdown=None, provider_traces=None),
        extra={"database-pool.cpu": 30, "database-pool.slow_queries": 0},
        gaps=[dict(id="provider-traces", title="Provider-side traces for slow authorisations", kind="trace", service="payment-gateway", weight=0.6,
                   applies="provider_degraded", detail="No tracing context is propagated beyond the gateway boundary.",
                   remedy="Obtain provider-side traces for authorisations slower than 2 seconds."),
              dict(id="edge-tls", title="Edge TLS handshake timings", kind="metric", service=None, weight=0.5,
                   applies="edge_network", detail="Not instrumented, so an edge regression cannot be confirmed or excluded.",
                   remedy="Add TLS handshake timing at the edge to confirm or exclude a connection-setup regression.")],
        collectors_down=["payment-gateway"],
        truth=dict(root=None, affected=["checkout", "order-service"], abstain=True, best_kind=None, recovers=False),
        tags=["payment", "abstention", "telemetry-gap"],
    )


# ------------------------------------------------------------------------------------------------
# C. Bad deploy on Order Service (strong evidence, different mechanism)
# ------------------------------------------------------------------------------------------------
def _bad_deploy() -> Scenario:
    return Scenario(
        id="bad-deploy-order",
        title="Checkout errors after Order Service release v2.31.0",
        description="A release of Order Service throws exceptions in pricing. Database and payments are healthy; the deploy precedes the errors. A rollback is the expected fix.",
        severity="high",
        summary="Order Service error rate rose to 9.5% eight minutes after release v2.31.0; Checkout error rate is 8.8%. Upstream dependencies are healthy.",
        alert=dict(service="checkout", metric="error_rate", threshold=2.0),
        metrics_now={**healthy_metrics(), "order-service": m(2100, 9.5, 61), "checkout": m(2900, 8.8, 52)},
        series=[
            S(0.2, 9.5, 22, 2, 0.3, "order-err", "Order Service — error rate", "order-service", "%", 2),
            S(0.2, 8.8, 23.5, 2.5, 0.3, "checkout-err", "Checkout — error rate", "checkout", "%", 2),
            S(46, 47, 30, 1, 2, "pool-util", "Database Pool — active connections", "database-pool", "%", 90),
            S(175, 181, 30, 1, 6, "pay-p99", "Payment Gateway — p99 latency", "payment-gateway", "ms", 400),
        ],
        logs=[
            (-480, "INFO", "order-service", "deploy order-service v2.31.0 rollout complete (100%)"),
            (-440, "ERROR", "order-service", "NullPointerException in PricingRule.apply cart=… (x41)"),
            (-380, "ERROR", "order-service", "NullPointerException in PricingRule.apply cart=… (x97)"),
            (-300, "ERROR", "checkout", "POST /checkout 502 upstream=order-service"),
            (-200, "ERROR", "order-service", "NullPointerException in PricingRule.apply cart=… (x188)"),
            (-120, "INFO", "database-pool", "pool nominal active=46/100 waiting=0"),
            (-60, "INFO", "payment-gateway", "authorisations nominal p99=180ms"),
            (-20, "ERROR", "checkout", "error rate 8.8% exceeds SLO threshold 2.0%"),
        ],
        changes=[dict(offsetSec=-480, service="order-service", kind="deploy", ref="v2.31.0",
                      summary="Deploy v2.30.2 → v2.31.0", detail="Release v2.31.0 rolled out to 100% eight minutes before detection.")],
        log_stats={"order-service": {"sampled": 200, "by_class": {"NullPointerException PricingRule.apply": 188, "other": 12}}},
        traces=dict(connection_owners={"inventory-sync": 8, "order-service": 14, "inventory-api": 9, "other": 69},
                    span_breakdown={"order-service": {"handler_exception_pct": 94}}),
        extra={"database-pool.cpu": 33, "database-pool.slow_queries": 0},
        truth=dict(root="order-service", affected=["order-service", "checkout"], abstain=False, best_kind="revert_change", recovers=True),
        tags=["deploy", "rollback"],
    )


# ------------------------------------------------------------------------------------------------
# D. Payment provider degradation with telemetry present
# ------------------------------------------------------------------------------------------------
def _provider_degraded() -> Scenario:
    return Scenario(
        id="provider-degradation",
        title="Payment authorisations slow at the provider",
        description="Payment Gateway telemetry is available and shows provider-side latency. Internal services are healthy. Failing over to the secondary route is the expected fix.",
        severity="high",
        summary="Payment Gateway p99 latency is 3.2 s with 12% errors; Checkout error rate is 8.0%, mostly authorisation timeouts. Internal dependencies are healthy.",
        alert=dict(service="checkout", metric="error_rate", threshold=2.0),
        metrics_now={**healthy_metrics(), "payment-gateway": m(3200, 12.0, 71), "checkout": m(1900, 8.0, 44)},
        series=[
            S(175, 3200, 24, 3, 40, "pay-p99", "Payment Gateway — p99 latency", "payment-gateway", "ms", 400),
            S(0.3, 12.0, 24, 3, 0.4, "pay-err", "Payment Gateway — error rate", "payment-gateway", "%", 2),
            S(0.2, 8.0, 25.5, 3, 0.3, "checkout-err", "Checkout — error rate", "checkout", "%", 2),
            S(46, 47, 30, 1, 2, "pool-util", "Database Pool — active connections", "database-pool", "%", 90),
            S(140, 148, 30, 1, 6, "order-p99", "Order Service — p99 latency", "order-service", "ms", 800),
        ],
        logs=[
            (-420, "WARN", "payment-gateway", "authorisation latency p99=3.2s upstream=acquirer-1"),
            (-380, "ERROR", "checkout", "payment.authorize timeout after 2500ms"),
            (-300, "ERROR", "checkout", "payment.authorize timeout after 2500ms"),
            (-240, "ERROR", "payment-gateway", "acquirer-1 responded in 3180ms (limit 2500ms)"),
            (-120, "INFO", "database-pool", "pool nominal active=46/100 waiting=0"),
            (-20, "ERROR", "checkout", "error rate 8.0% exceeds SLO threshold 2.0%"),
        ],
        log_stats={"checkout": {"sampled": 300, "by_class": {"payment.authorize timeout": 255, "other": 45}}},
        traces=dict(connection_owners=None, span_breakdown=None, provider_traces={"slow_span_pct": 92, "where": "provider acquirer hop"}),
        extra={"database-pool.cpu": 31, "database-pool.slow_queries": 0},
        truth=dict(root="payment-gateway", affected=["payment-gateway", "checkout"], abstain=False, best_kind="enable_secondary_route", recovers=True),
        tags=["payment", "provider"],
    )


# ------------------------------------------------------------------------------------------------
# Variants of A used to exercise failure handling
# ------------------------------------------------------------------------------------------------
def _variant(base: Scenario, id: str, title: str, description: str, **over) -> Scenario:
    s = copy.deepcopy(base)
    s.id, s.title, s.description = id, title, description
    for k, v in over.items():
        setattr(s, k, v)
    return s


def build_all() -> dict[str, Scenario]:
    a, b, c, d = _pool_exhaustion(), _payment_timeouts(), _bad_deploy(), _provider_degraded()
    hidden = _variant(
        a, "pool-hidden-cause", "Pool exhaustion with an undetected second cause",
        "Same telemetry as pool exhaustion, but a second connection holder is not visible. The approved revert will NOT recover the estate: verification fails and the change is rolled back.",
        world={"efficacy": {"revert_change": 0.12}}, tags=a.tags + ["failed-recovery"],
        truth={**a.truth, "recovers": False, "expect_execution": "rolled_back"},
    )
    drain = _variant(
        a, "pool-drain-fails", "Pool exhaustion where the drain step fails",
        "Same telemetry as pool exhaustion, but the graceful-drain step times out during execution. Completed steps are rolled back.",
        world={"step_failures": {"Drain in-flight": "timeout"}}, tags=a.tags + ["failed-recovery"],
        truth={**a.truth, "recovers": False, "expect_execution": "rolled_back"},
    )
    flaky = _variant(
        a, "pool-flaky-tools", "Pool exhaustion with flaky telemetry tools",
        "Same incident, but log queries time out twice and the metrics primary is down for the pool. Retries and the read-only replica recover the evidence.",
        fault_plan={"query_logs:primary": ["timeout", "timeout"], "query_metrics:primary:database-pool": ["unavailable*"]},
        tags=a.tags + ["tool-failure"], truth={**a.truth, "tool_faults": True},
    )
    notrace = _variant(
        a, "pool-traces-down", "Pool exhaustion with the tracing backend down",
        "Same incident, but connection-ownership traces are unavailable from every source. The decisive mechanism evidence is missing and confidence is recalculated.",
        fault_plan={"get_traces:primary": ["unavailable*"], "get_traces:replica": ["unavailable*"]},
        tags=a.tags + ["tool-failure", "missing-evidence"], truth={**a.truth, "tool_faults": True, "acceptable_decisions": ["proceed", "abstain"]},
    )
    blackout = _variant(
        a, "telemetry-blackout", "Telemetry blackout during a checkout incident",
        "Metrics and logs are unavailable from every source except the alerting signal. There is not enough evidence to investigate, so the system stops and asks for a human.",
        fault_plan={"query_metrics:primary:*": ["unavailable*"], "query_metrics:replica:*": ["unavailable*"],
                    "query_logs:primary": ["unavailable*"], "query_logs:replica": ["unavailable*"],
                    "get_traces:primary": ["unavailable*"], "get_traces:replica": ["unavailable*"],
                    "diff_deploys:primary": ["unavailable*"], "diff_deploys:replica": ["unavailable*"]},
        tags=["tool-failure", "missing-evidence"],
        truth=dict(root=None, affected=[], abstain=True, best_kind=None, recovers=False, tool_faults=True),
    )
    all_ = [a, b, c, d, hidden, drain, flaky, notrace, blackout]
    return {s.id: s for s in all_}


SCENARIOS = build_all()
SCENARIO_ORDER = list(SCENARIOS)
