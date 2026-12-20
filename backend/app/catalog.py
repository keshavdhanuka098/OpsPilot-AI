"""Static estate topology and agent definitions.

Edge direction = direction of impact (provider -> consumer). `max_gain` is the maximum
amount a consumer's stress can exceed the provider's stress (hard dependencies amplify).
"""
from __future__ import annotations

SERVICE_ORDER = ["inventory-sync", "database-pool", "inventory-api", "order-service", "payment-gateway", "checkout"]

SERVICES: dict[str, dict] = {
    "inventory-sync": dict(name="Inventory Sync", kind="Batch worker", owner="Supply Platform", role="worker", weight=0.2,
                           healthy=dict(latencyMs=900, errorRate=0.1, utilization=38)),
    "database-pool": dict(name="Database Pool", kind="Connection pool", owner="Data Platform", role="resource", weight=0.3,
                          healthy=dict(latencyMs=12, errorRate=0.0, utilization=46)),
    "inventory-api": dict(name="Inventory API", kind="HTTP service", owner="Supply Platform", role="service", weight=0.4,
                          healthy=dict(latencyMs=95, errorRate=0.1, utilization=37)),
    "order-service": dict(name="Order Service", kind="HTTP service", owner="Commerce Core", role="service", weight=0.8,
                          healthy=dict(latencyMs=140, errorRate=0.2, utilization=42)),
    "payment-gateway": dict(name="Payment Gateway", kind="External integration", owner="Payments", role="external", weight=0.9,
                            healthy=dict(latencyMs=175, errorRate=0.3, utilization=33)),
    "checkout": dict(name="Checkout", kind="HTTP service", owner="Commerce Core", role="service", weight=1.0,
                     healthy=dict(latencyMs=310, errorRate=0.2, utilization=35)),
}

EDGES = [
    dict(id="e-sync-pool", frm="inventory-sync", to="database-pool", label="holds connections", max_gain=1.25),
    dict(id="e-pool-api", frm="database-pool", to="inventory-api", label="serves queries", max_gain=1.25),
    dict(id="e-pool-order", frm="database-pool", to="order-service", label="serves queries", max_gain=1.5),
    dict(id="e-api-order", frm="inventory-api", to="order-service", label="stock lookups", max_gain=1.0),
    dict(id="e-order-checkout", frm="order-service", to="checkout", label="places orders", max_gain=2.0),
    dict(id="e-pay-checkout", frm="payment-gateway", to="checkout", label="authorises payments", max_gain=1.5),
]

# Business-critical services used as blast-radius targets.
CRITICAL_TARGETS = ["checkout"]

AGENTS = [
    dict(id="sentinel", name="Sentinel Agent", role="Watches telemetry and opens incidents",
         tools=["query_metrics"], writes=False),
    dict(id="dependency", name="Dependency Intelligence Agent", role="Maps blast radius across the service graph",
         tools=["get_service_graph", "query_metrics", "get_traces"], writes=False),
    dict(id="root-cause", name="Root Cause Investigator", role="Builds and tests causal hypotheses",
         tools=["query_logs", "query_metrics", "diff_deploys", "get_traces", "retrieve_similar_incidents"], writes=False),
    dict(id="confidence", name="Confidence Engine", role="Scores hypotheses and abstains when evidence is thin",
         tools=["score_hypotheses"], writes=False),
    dict(id="strategist", name="Recovery Strategist", role="Proposes recovery actions",
         tools=["retrieve_similar_incidents", "policy_check"], writes=False),
    dict(id="simulation", name="Simulation Agent", role="Predicts outcomes before anything changes",
         tools=["run_simulation"], writes=False),
    dict(id="execution", name="Execution Agent", role="Executes approved actions only",
         tools=["verify_approval", "apply_step", "rollback_step", "verify_health", "policy_check"], writes=True),
    dict(id="reporter", name="Intelligence Reporter", role="Writes the post-incident record",
         tools=["write_report"], writes=False),
]
AGENT_BY_ID = {a["id"]: a for a in AGENTS}
