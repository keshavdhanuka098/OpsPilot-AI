import type { MemoryRecord, ServiceId, SimilarIncident } from "../../types";

const DAY = 86_400_000;
const rec = (
  id: string,
  title: string,
  rootCause: string,
  severity: MemoryRecord["severity"],
  affectedServices: ServiceId[],
  recoveryAction: string,
  resolutionMin: number | null,
  outcome: MemoryRecord["outcome"],
  daysAgo: number,
  summary: string,
  lessons: string[],
  tags: string[],
): Omit<MemoryRecord, "occurredAt"> & { daysAgo: number } => ({
  id, title, rootCause, severity, affectedServices, recoveryAction, resolutionMin, outcome, daysAgo, summary, lessons, tags,
});

const HISTORY = [
  rec("INC-1873", "Checkout 5xx from pool exhaustion by batch job", "Inventory Sync batch concurrency exceeded pool capacity", "critical", ["inventory-sync", "database-pool", "order-service", "checkout"], "Throttled Inventory Sync workers and drained shards", 9, "resolved", 34, "A batch job configured with too many workers held most pool connections and starved Order Service.", ["Cap batch concurrency below pool size minus a reserve.", "Alert on connection ownership, not only on total utilisation."], ["pool-exhaustion", "config-change", "batch"]),
  rec("INC-1824", "Order Service latency after cache eviction", "Cold cache after Inventory API restart", "high", ["inventory-api", "order-service"], "Warmed cache and staged restarts", 21, "resolved", 52, "A full restart emptied the cache and Order Service waited on stock lookups.", ["Stage restarts and pre-warm the cache."], ["cache", "restart"]),
  rec("INC-1790", "Payment authorisations timing out", "Provider-side degradation confirmed by provider", "high", ["payment-gateway", "checkout"], "Enabled secondary provider route", 33, "resolved", 61, "Authorisations slowed at the provider; failover to the secondary route restored throughput.", ["Keep the secondary route warm and tested."], ["payment", "provider"]),
  rec("INC-1755", "Intermittent Checkout timeouts", "Undetermined at the time", "medium", ["checkout", "payment-gateway"], "Escalated to on-call after agents abstained", null, "abstained", 74, "Gateway telemetry was missing; agents abstained and a human restored the collector.", ["Treat missing collector heartbeat as its own alert."], ["abstention", "telemetry-gap", "payment"]),
  rec("INC-1702", "Inventory Sync stalls overnight", "Dead-letter queue backlog", "low", ["inventory-sync"], "Replayed dead-letter queue", 17, "resolved", 88, "Poison messages blocked a partition until replayed.", ["Add a poison-message quarantine."], ["queue", "batch"]),
  rec("INC-1688", "Database Pool saturation after failover", "Pool size not scaled after replica promotion", "high", ["database-pool", "order-service", "checkout"], "Scaled pool and restarted dependants", 26, "resolved", 96, "Pool configuration was not carried over after promotion.", ["Make pool size part of the failover runbook."], ["pool-exhaustion", "failover"]),
  rec("INC-1641", "Order Service restart loop", "Bad configuration deploy", "critical", ["order-service", "checkout"], "Failover attempt rolled back; resolved via deploy revert", 47, "rolled_back", 103, "A failover attempt raised replication lag and was rolled back before the deploy revert fixed it.", ["Revert the last change before changing topology."], ["deploy", "rollback"]),
  rec("INC-1597", "Inventory API 5xx burst", "Cache stampede on a hot SKU", "medium", ["inventory-api", "order-service"], "Enabled request coalescing", 12, "resolved", 110, "Many concurrent misses for one SKU overloaded the API.", ["Coalesce identical in-flight lookups."], ["cache"]),
  rec("INC-1550", "Checkout elevated errors", "Edge TLS certificate chain issue", "high", ["checkout"], "Escalated to platform team", 58, "escalated", 124, "Intermediate certificate rotation broke some clients.", ["Monitor certificate chain validity from outside the network."], ["tls", "edge"]),
  rec("INC-1513", "Pool wait times climbing", "Slow query holding connections", "medium", ["database-pool", "order-service"], "Killed long query and added statement timeout", 11, "resolved", 140, "One analytical query held connections for minutes.", ["Enforce statement timeouts on application roles."], ["pool-exhaustion", "query"]),
  rec("INC-1470", "Payment Gateway elevated declines", "Issuer outage outside our control", "low", ["payment-gateway"], "Monitored; no action available", 25, "partial", 155, "Declines were caused by an issuer outage and recovered on their own.", ["Distinguish issuer declines from gateway errors on dashboards."], ["payment", "external"]),
  rec("INC-1432", "Inventory Sync double processing", "Idempotency key regression", "high", ["inventory-sync", "inventory-api"], "Reverted release", 38, "resolved", 171, "A release dropped the idempotency key and re-applied stock adjustments.", ["Contract-test idempotency keys."], ["deploy", "batch"]),
];

export function historyRecords(now: number): MemoryRecord[] {
  return HISTORY.map(({ daysAgo, ...r }) => ({ ...r, occurredAt: now - daysAgo * DAY }));
}

const tokens = (s: string) => new Set(s.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 3));

export function similarTo(
  subject: { title: string; rootCause: string; services: ServiceId[]; tags: string[] },
  pool: MemoryRecord[],
  excludeId?: string,
): SimilarIncident[] {
  const subjWords = new Set([...tokens(subject.title), ...tokens(subject.rootCause)]);
  return pool
    .filter((r) => r.id !== excludeId)
    .map((r) => {
      const svcA = new Set(subject.services);
      const svcB = new Set(r.affectedServices);
      const svcInter = [...svcA].filter((x) => svcB.has(x));
      const svcScore = svcInter.length / Math.max(1, new Set([...svcA, ...svcB]).size);
      const tagInter = subject.tags.filter((t) => r.tags.includes(t));
      const tagScore = tagInter.length / Math.max(1, new Set([...subject.tags, ...r.tags]).size);
      const words = new Set([...tokens(r.title), ...tokens(r.rootCause)]);
      const wordInter = [...subjWords].filter((w) => words.has(w));
      const wordScore = wordInter.length / Math.max(1, new Set([...subjWords, ...words]).size);
      const similarity = Math.min(0.99, 0.5 * svcScore + 0.3 * tagScore + 0.2 * wordScore);
      const reasons: string[] = [];
      if (svcInter.length) reasons.push(`${svcInter.length} shared service${svcInter.length > 1 ? "s" : ""}`);
      if (tagInter.length) reasons.push(`tags: ${tagInter.join(", ")}`);
      if (wordInter.length) reasons.push(`shared terms: ${wordInter.slice(0, 3).join(", ")}`);
      return { record: r, similarity, reasons };
    })
    .filter((x) => x.similarity > 0.05)
    .sort((a, b) => b.similarity - a.similarity)
    .slice(0, 5);
}
