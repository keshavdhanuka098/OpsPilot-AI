"""Incident memory: persistence of past incidents and similarity retrieval.

Historical outcomes are CONTEXT, never proof. `similar()` returns a caveat with every match, and nothing in
this module influences policy or approval. Seed records are synthetic sample history and are labelled so.
"""
from __future__ import annotations

import re

from .db import Store

DAY = 86_400_000


def _rec(id, title, root, sev, svcs, action, mins, outcome, days, summary, lessons, tags):
    return dict(id=id, title=title, rootCause=root, severity=sev, affectedServices=svcs, recoveryAction=action, resolutionMin=mins,
                outcome=outcome, daysAgo=days, summary=summary, lessons=lessons, tags=tags, source="seed")


SEED = [
    _rec("INC-1873", "Checkout 5xx from pool exhaustion by batch job", "Inventory Sync batch concurrency exceeded pool capacity", "critical", ["inventory-sync", "database-pool", "order-service", "checkout"], "Throttled Inventory Sync workers and drained shards", 9, "resolved", 34, "A batch job configured with too many workers held most pool connections and starved Order Service.", ["Cap batch concurrency below pool size minus a reserve.", "Alert on connection ownership, not only on total utilisation."], ["pool-exhaustion", "config-change", "batch"]),
    _rec("INC-1824", "Order Service latency after cache eviction", "Cold cache after Inventory API restart", "high", ["inventory-api", "order-service"], "Warmed cache and staged restarts", 21, "resolved", 52, "A full restart emptied the cache and Order Service waited on stock lookups.", ["Stage restarts and pre-warm the cache."], ["cache", "restart"]),
    _rec("INC-1790", "Payment authorisations timing out", "Provider-side degradation confirmed by provider", "high", ["payment-gateway", "checkout"], "Enabled secondary provider route", 33, "resolved", 61, "Authorisations slowed at the provider; failover to the secondary route restored throughput.", ["Keep the secondary route warm and tested."], ["payment", "provider"]),
    _rec("INC-1755", "Intermittent Checkout timeouts", "Undetermined at the time", "medium", ["checkout", "payment-gateway"], "Escalated to on-call after agents abstained", None, "abstained", 74, "Gateway telemetry was missing; agents abstained and a human restored the collector.", ["Treat missing collector heartbeat as its own alert."], ["abstention", "telemetry-gap", "payment"]),
    _rec("INC-1702", "Inventory Sync stalls overnight", "Dead-letter queue backlog", "low", ["inventory-sync"], "Replayed dead-letter queue", 17, "resolved", 88, "Poison messages blocked a partition until replayed.", ["Add a poison-message quarantine."], ["queue", "batch"]),
    _rec("INC-1688", "Database Pool saturation after failover", "Pool size not scaled after replica promotion", "high", ["database-pool", "order-service", "checkout"], "Scaled pool and restarted dependants", 26, "resolved", 96, "Pool configuration was not carried over after promotion.", ["Make pool size part of the failover runbook."], ["pool-exhaustion", "failover"]),
    _rec("INC-1641", "Order Service restart loop", "Bad configuration deploy", "critical", ["order-service", "checkout"], "Failover attempt rolled back; resolved via deploy revert", 47, "rolled_back", 103, "A failover attempt raised replication lag and was rolled back before the deploy revert fixed it.", ["Revert the last change before changing topology."], ["deploy", "rollback"]),
    _rec("INC-1597", "Inventory API 5xx burst", "Cache stampede on a hot SKU", "medium", ["inventory-api", "order-service"], "Enabled request coalescing", 12, "resolved", 110, "Many concurrent misses for one SKU overloaded the API.", ["Coalesce identical in-flight lookups."], ["cache"]),
    _rec("INC-1550", "Checkout elevated errors", "Edge TLS certificate chain issue", "high", ["checkout"], "Escalated to platform team", 58, "escalated", 124, "Intermediate certificate rotation broke some clients.", ["Monitor certificate chain validity from outside the network."], ["tls", "edge"]),
    _rec("INC-1513", "Pool wait times climbing", "Slow query holding connections", "medium", ["database-pool", "order-service"], "Killed long query and added statement timeout", 11, "resolved", 140, "One analytical query held connections for minutes.", ["Enforce statement timeouts on application roles."], ["pool-exhaustion", "query"]),
    _rec("INC-1470", "Payment Gateway elevated declines", "Issuer outage outside our control", "low", ["payment-gateway"], "Monitored; no action available", 25, "partial", 155, "Declines were caused by an issuer outage and recovered on their own.", ["Distinguish issuer declines from gateway errors on dashboards."], ["payment", "external"]),
    _rec("INC-1432", "Inventory Sync double processing", "Idempotency key regression", "high", ["inventory-sync", "inventory-api"], "Reverted release", 38, "resolved", 171, "A release dropped the idempotency key and re-applied stock adjustments.", ["Contract-test idempotency keys."], ["deploy", "batch"]),
]

CAVEAT = "Historical outcome. It is context for the investigation, not evidence that the same action is safe or effective here."


def seed(store: Store, now: int) -> None:
    if store.count("memory"):
        return
    for r in SEED:
        doc = {k: v for k, v in r.items() if k != "daysAgo"}
        doc["occurredAt"] = now - r["daysAgo"] * DAY
        store.put("memory", doc["id"], doc, None, doc["occurredAt"])


def _tokens(s: str) -> set[str]:
    return {w for w in re.split(r"[^a-z0-9]+", s.lower()) if len(w) > 3}


def similar(pool: list[dict], *, title: str, root_cause: str, services: list[str], tags: list[str], exclude: str | None = None, limit: int = 5) -> list[dict]:
    subj_words = _tokens(title) | _tokens(root_cause)
    out = []
    for r in pool:
        if r["id"] == exclude:
            continue
        sa, sb = set(services), set(r["affectedServices"])
        svc = len(sa & sb) / max(1, len(sa | sb))
        ta, tb = set(tags), set(r["tags"])
        tag = len(ta & tb) / max(1, len(ta | tb))
        wa = _tokens(r["title"]) | _tokens(r["rootCause"])
        word = len(subj_words & wa) / max(1, len(subj_words | wa))
        sim = min(0.99, 0.5 * svc + 0.3 * tag + 0.2 * word)
        if sim <= 0.05:
            continue
        reasons = []
        if sa & sb:
            reasons.append(f"{len(sa & sb)} shared service{'s' if len(sa & sb) > 1 else ''}")
        if ta & tb:
            reasons.append("tags: " + ", ".join(sorted(ta & tb)))
        if subj_words & wa:
            reasons.append("shared terms: " + ", ".join(sorted(subj_words & wa)[:3]))
        out.append(dict(record=r, similarity=round(sim, 3), reasons=reasons, caveat=CAVEAT))
    return sorted(out, key=lambda x: -x["similarity"])[:limit]
