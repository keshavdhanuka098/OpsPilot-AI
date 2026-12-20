"""Explicit, reviewable translation tables between the teammate schema and OpsPilot. Nothing here is learned or guessed at runtime."""
from __future__ import annotations

MAPPING_VERSION = "1.0"


TYPE_TO_ROLE = {"batch_job": "worker", "database": "resource", "cache": "resource", "queue": "resource",
                "external": "external", "api": "service", "service": "service"}


METRIC_MAP = {"error_rate": ("error_rate", 100.0),
              "latency_p99_ms": ("latency_ms", 1.0),
              "saturation_pct": ("utilization", 100.0)}


CATALOGUE_MAP = {"sync_job": "inventory-sync", "db_pool": "database-pool", "inventory_api": "inventory-api",
                 "order_svc": "order-service", "payment_gw": "payment-gateway", "checkout": "checkout"}


EDGE_RESOLUTIONS: dict[tuple[str, str], str] = {}


DEFAULT_EDGE_HARD = True

ASSUMPTIONS = [
    "Timestamps are naive strings; they are read as UTC. (Unconfirmed. Analysis only uses relative times, so results do not depend on it.)",
    "DB dependency edge from->to is read as provider->consumer (fault travels from->to). This is applied only to edges where it is "
    "corroborated by traces, or uncorroborated but with no batch-job endpoint. Edges contradicted by a trace, and edges touching a batch job, "
    "are EXCLUDED as ambiguous and listed with every result.",
    "The DB has no hard/soft flag on edges; all included edges are treated as hard dependencies (documented default, DEFAULT_EDGE_HARD).",
    "latency_ms is mapped to the engine's latency metric without knowing the percentile.",
    "utilization is a demand/capacity ratio (values above 1.0 exist) and is mapped to saturation percent without clamping; only 4 services have it.",
    "requests-per-second is not stored; deployments carry no previous version; there are no connection-holder or provider-span probes. These stay gaps.",
    "The incident is analysed retrospectively with t_detect at the last stored sample, because the engine needs at least 36 points and alerts fire at minute 22-33 of a 45-point window.",
    "The engine's fixed 30-point baseline overlaps early fault onsets in some incidents (onsets at minute 14-30). Not corrected: the engine was not modified.",
    "The alert is the earliest CRITICAL alert (earliest alert if none is CRITICAL); its threshold is parsed from the alert text and its observed value "
    "is the median of the last three error-rate samples. Alerts that cannot be parsed are refused, not guessed.",
]
