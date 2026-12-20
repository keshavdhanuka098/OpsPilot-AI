"""Validation of an evidence database: schema, integrity, relationships, missing records, edge ambiguity."""
from __future__ import annotations

from collections import Counter

from . import DatasetError
from .adapter import classify_edges, to_ms
from .config import BUNDLED_DB, manifest_hashes
from .repository import TELEMETRY_TABLES, TelemetryRepository

REQUIRED_COLUMNS = {
    "services": {"id", "name", "type", "criticality", "capacity", "demand"},
    "dependencies": {"id", "from_svc", "to_svc", "strength"},
    "incidents": {"id", "title", "started_at", "ended_at", "first_alert_at", "severity"},
    "incident_demand": {"incident_id", "service_id", "demand"},
    "metrics": {"incident_id", "timestamp", "service_id", "metric_name", "value"},
    "logs": {"incident_id", "timestamp", "service_id", "level", "message"},
    "alerts": {"incident_id", "timestamp", "service_id", "severity", "message"},
    "deployments": {"incident_id", "timestamp", "service_id", "version", "change_summary", "author"},
    "config_changes": {"incident_id", "timestamp", "service_id", "setting", "old_value", "new_value", "changed_by"},
    "traces": {"incident_id", "timestamp", "trace_id", "span_order", "service_id", "operation", "duration_ms", "status"},
}
SERVICE_REF_TABLES = ("incident_demand", "metrics", "logs", "alerts", "deployments", "config_changes", "traces")
INCIDENT_REF_TABLES = SERVICE_REF_TABLES


def validate(repo: TelemetryRepository) -> dict:
    issues: list[dict] = []

    def add(sev: str, code: str, msg: str, **ctx):
        issues.append(dict(severity=sev, code=code, message=msg, **ctx))


    sha = repo.sha256()
    bundled = manifest_hashes().get("teammate_incidents.db")
    if repo.path == BUNDLED_DB.resolve():
        if bundled and bundled != sha:
            add("error", "CHECKSUM_MISMATCH", "The bundled evidence database differs from MANIFEST.sha256: it has been modified.", expected=bundled, actual=sha)
    elif bundled and bundled != sha:
        add("warning", "CHECKSUM_DIFFERS_FROM_BUNDLED", "This database is not the bundled teammate original (different SHA-256).")


    have = repo.table_names()
    missing_tables = [t for t in TELEMETRY_TABLES if t not in have]
    for t in missing_tables:
        add("error", "SCHEMA_TABLE_MISSING", f"Required table '{t}' is missing.", table=t)
    for t, req in REQUIRED_COLUMNS.items():
        if t in missing_tables:
            continue
        cols = repo.columns(t)
        if req - cols:
            add("error", "SCHEMA_COLUMN_MISSING", f"Table '{t}' lacks required column(s): {', '.join(sorted(req - cols))}.", table=t, columns=sorted(req - cols))
    if any(i["severity"] == "error" for i in issues):
        return _result(repo, sha, issues, {})


    ic = repo.integrity()
    if ic != ["ok"]:
        add("error", "INTEGRITY_CHECK_FAILED", f"PRAGMA integrity_check: {ic[:3]}")
    for v in repo.foreign_key_violations():
        add("error", "FOREIGN_KEY_VIOLATION", f"Foreign key violation in {v.get('table')} row {v.get('rowid')}.", **{k: v[k] for k in ("table", "rowid")})


    sids = {s["id"] for s in repo.services()}
    iids = {i["id"] for i in repo.incidents()}
    for d in repo.dependencies():
        for end in (d["from_svc"], d["to_svc"]):
            if end not in sids:
                add("error", "DEPENDENCY_UNKNOWN_SERVICE", f"Dependency {d['from_svc']}->{d['to_svc']} references unknown service '{end}'.")
        if d["from_svc"] == d["to_svc"]:
            add("error", "DEPENDENCY_SELF_LOOP", f"Dependency {d['from_svc']} depends on itself.")
    for t in SERVICE_REF_TABLES:
        bad = repo._q(f"SELECT DISTINCT service_id FROM {t} WHERE service_id NOT IN (SELECT id FROM services)")
        for r in bad:
            add("error", "UNKNOWN_SERVICE_REFERENCE", f"{t} references unknown service '{r['service_id']}'.", table=t)
    for t in INCIDENT_REF_TABLES:
        bad = repo._q(f"SELECT DISTINCT incident_id FROM {t} WHERE incident_id NOT IN (SELECT id FROM incidents)")
        for r in bad:
            add("error", "UNKNOWN_INCIDENT_REFERENCE", f"{t} references unknown incident '{r['incident_id']}'.", table=t)


    per_incident = {}
    for inc in repo.incidents():
        iid = inc["id"]
        try:
            lo, hi = to_ms(inc["started_at"]), to_ms(inc["ended_at"])
        except DatasetError as e:
            add("error", "BAD_TIMESTAMP", str(e), incident=iid)
            continue
        if hi <= lo:
            add("error", "INCIDENT_WINDOW_INVALID", f"{iid}: ended_at is not after started_at.", incident=iid)
        n = {t: repo.count(t, iid) for t in ("metrics", "logs", "alerts", "deployments", "config_changes", "traces")}
        if n["metrics"] == 0:
            add("error", "NO_METRICS", f"{iid} has no metrics.", incident=iid)
        if n["alerts"] == 0:
            add("error", "NO_ALERTS", f"{iid} has no alerts.", incident=iid)
        if n["logs"] == 0:
            add("warning", "NO_LOGS", f"{iid} has no logs.", incident=iid)
        series = Counter()
        for r in repo.metrics(iid):
            series[(r["service_id"], r["metric_name"])] += 1
        full = max(series.values(), default=0)
        short = sorted((s, m, c) for (s, m), c in series.items() if c < full)
        covered = {s for s, _ in series}
        absent = sorted(sids - covered)
        for s, m, c in short:
            add("info", "SERIES_INCOMPLETE", f"{iid}: {s}.{m} has {c} of {full} samples.", incident=iid, service=s, metric=m, points=c, expected=full)
        for s in absent:
            add("info", "SERVICE_NO_METRICS", f"{iid}: no metrics at all for {s}.", incident=iid, service=s)
        outside = 0
        for t in ("logs", "alerts"):
            for r in getattr(repo, t)(iid):
                ms = to_ms(r["timestamp"])
                outside += not (lo <= ms <= hi)
        if outside:
            add("warning", "RECORDS_OUTSIDE_WINDOW", f"{iid}: {outside} log/alert record(s) fall outside the incident window.", incident=iid)
        per_incident[iid] = dict(counts=n, metricSeries=len(series), incompleteSeries=len(short), servicesWithoutMetrics=absent)


    edges = classify_edges(repo)
    for e in edges:
        if e["status"] == "ambiguous":
            add("warning", "EDGE_DIRECTION_AMBIGUOUS", f"Edge {e['frm']}->{e['to']}: {e['reason']}. Excluded from analysis.", frm=e["frm"], to=e["to"])
    ucount = repo._q("SELECT COUNT(*) c FROM metrics WHERE metric_name='utilization' AND value>1")[0]["c"]
    if ucount:
        add("info", "UTILIZATION_ABOVE_ONE", f"{ucount} utilization sample(s) exceed 1.0: utilization is a demand/capacity ratio, not a clamped percentage.")

    return _result(repo, sha, issues, dict(incidents=per_incident, edges=dict(Counter(e["status"] for e in edges))))


def _result(repo, sha, issues, detail) -> dict:
    c = Counter(i["severity"] for i in issues)
    return dict(ok=c["error"] == 0, file=repo.path.name, sha256=sha, errors=c["error"], warnings=c["warning"], info=c["info"], issues=issues, **detail)
