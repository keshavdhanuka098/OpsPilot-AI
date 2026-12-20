"""Translate evidence-DB rows into the existing intelligence engine's input types. Missing data becomes a gap, never a value."""
from __future__ import annotations

import re
import statistics
from datetime import datetime, timezone

from intelligence.graph import DependencyGraph
from intelligence.models import (Change, Contention, Dependency, LogLine, Series, Service, SourceUnavailable, Topology)

from . import DatasetError
from .mapping import DEFAULT_EDGE_HARD, EDGE_RESOLUTIONS, METRIC_MAP, TYPE_TO_ROLE
from .repository import TelemetryRepository

FMT = "%Y-%m-%d %H:%M:%S"


def to_ms(ts: str) -> int:
    """Naive DB timestamp -> epoch ms, read as UTC (documented assumption)."""
    try:
        return int(datetime.strptime(ts, FMT).replace(tzinfo=timezone.utc).timestamp() * 1000)
    except (ValueError, TypeError) as e:
        raise DatasetError(f"Unparseable timestamp {ts!r}; expected 'YYYY-MM-DD HH:MM:SS'.", 422, "dataset_timestamp") from e


def classify_edges(repo: TelemetryRepository) -> list[dict]:
    """Classify every DB dependency edge. DB convention: from_svc -> to_svc means a fault travels from -> to (provider -> consumer)."""
    svc = {s["id"]: s for s in repo.services()}
    seqs: dict[tuple[str, str], list[str]] = {}
    for r in repo.traces():
        seqs.setdefault((r["incident_id"], r["trace_id"]), []).append(r["service_id"])
    out = []
    for d in repo.dependencies():
        a, b = d["from_svc"], d["to_svc"]
        ok = bad = 0
        for seq in seqs.values():
            if a in seq and b in seq:
                if seq.index(b) < seq.index(a):
                    ok += 1
                else:
                    bad += 1
        batch = any(svc.get(x, {}).get("type") == "batch_job" for x in (a, b))
        resolution = EDGE_RESOLUTIONS.get((a, b))
        if resolution:
            status, reason = ("excluded" if resolution == "exclude" else "resolved"), f"maintainer resolution: {resolution}"
        elif bad:
            status, reason = "ambiguous", f"{bad} trace(s) contradict the provider->consumer reading" + (f", {ok} agree" if ok else "")
        elif batch:
            status, reason = "ambiguous", "an endpoint is a batch job: direction cannot be determined from the edge; teammate confirmation pending"
        elif ok:
            status, reason = "confirmed", f"{ok} trace(s) corroborate"
        else:
            status, reason = "convention", "no trace contains both services; DB convention applied"
        out.append(dict(frm=a, to=b, strength=d["strength"], status=status, reason=reason, traceAgree=ok, traceContradict=bad, resolution=resolution))
    return out


def build_topology(repo: TelemetryRepository) -> tuple[Topology, dict]:
    services, unmapped = {}, []
    for s in repo.services():
        role = TYPE_TO_ROLE.get(s["type"])
        if role is None:
            unmapped.append(s["id"])
            continue
        services[s["id"]] = Service(s["id"], s["name"], role, float(s["criticality"]) if s["criticality"] is not None else 0.5)
    if unmapped:
        raise DatasetError(f"Services with an unmapped type (no role mapping): {', '.join(unmapped)}. Extend datasets/mapping.py TYPE_TO_ROLE.", 422, "dataset_unmapped_type")
    edges = classify_edges(repo)
    deps, contentions = [], []
    for e in edges:
        if e["frm"] not in services or e["to"] not in services:
            raise DatasetError(f"Dependency {e['frm']}->{e['to']} references an unknown service.", 422, "dataset_relationship")
        if e["status"] in ("confirmed", "convention"):
            deps.append(Dependency(e["to"], e["frm"], DEFAULT_EDGE_HARD))
        elif e["resolution"] == "contention":
            contentions.append(Contention(e["frm"], e["to"], float(e["strength"])))
    topo = Topology(services, deps, contentions)
    try:
        DependencyGraph.build(topo)
    except ValueError as e:
        raise DatasetError(f"Dependency graph is not usable: {e}", 422, "dataset_graph") from e
    meta = dict(edges=edges, excludedEdges=[e for e in edges if e["status"] in ("ambiguous", "excluded")],
                includedEdges=[e for e in edges if e["status"] in ("confirmed", "convention", "resolved")])
    return topo, meta


class DatasetTelemetrySource:
    """Implements the engine's ``TelemetrySource`` protocol over one incident. Reads are in-memory after construction."""
    synthetic = True

    def __init__(self, repo: TelemetryRepository, iid: str):
        self.iid = iid
        self._m: dict[tuple[str, str], list[tuple[int, float]]] = {}
        for r in repo.metrics(iid):
            self._m.setdefault((r["service_id"], r["metric_name"]), []).append((to_ms(r["timestamp"]), float(r["value"])))
        self._l: dict[str, list[LogLine]] = {}
        for r in repo.logs(iid):
            self._l.setdefault(r["service_id"], []).append(LogLine(to_ms(r["timestamp"]), r["level"], r["service_id"], r["message"]))
        self._c: list[Change] = []
        for r in repo.deployments(iid):
            self._c.append(Change(f"dep-{r['id']}", to_ms(r["timestamp"]), r["service_id"], "deploy", r["version"], r["change_summary"] or "", None))
        for r in repo.config_changes(iid):
            prev = f"{r['setting']}={r['old_value']}" if r["old_value"] is not None else None
            self._c.append(Change(f"cfg-{r['id']}", to_ms(r["timestamp"]), r["service_id"], "config", r["setting"],
                                  f"{r['setting']} {r['old_value']} -> {r['new_value']}", prev))
        self.queries: list[tuple[str, str, str]] = []

    def last_sample_ms(self) -> int:
        ts = [p[-1][0] for p in self._m.values() if p]
        if not ts:
            raise DatasetError(f"Incident {self.iid} has no metrics.", 422, "dataset_no_metrics")
        return max(ts)

    def raw(self, service: str, db_metric: str) -> list[tuple[int, float]]:
        return self._m.get((service, db_metric), [])

    def missing_series(self) -> list[dict]:
        full = max((len(v) for v in self._m.values()), default=0)
        out = [dict(service=s, metric=m, points=len(v), expected=full) for (s, m), v in sorted(self._m.items()) if len(v) < full]
        return out

    def metric(self, service: str, name: str) -> Series:
        self.queries.append(("metric", service, name))
        if name not in METRIC_MAP:
            raise SourceUnavailable(f"{name} is not stored in the evidence database")
        db_name, k = METRIC_MAP[name]
        pts = self._m.get((service, db_name))
        if not pts:
            raise SourceUnavailable(f"no {db_name} samples for {service}")
        return Series(service, name, [(t, v * k) for t, v in pts])

    def logs(self, service: str) -> list[LogLine]:
        self.queries.append(("logs", service, ""))
        return list(self._l.get(service, []))

    def changes(self) -> list[Change]:
        self.queries.append(("changes", "", ""))
        return list(self._c)

    def probe(self, kind: str, service: str) -> dict:
        self.queries.append(("probe", service, kind))
        raise SourceUnavailable(f"probe {kind} is not available in the evidence database")


_ALERT = re.compile(r"(?:failure|error) rate (?:is )?above (\d+(?:\.\d+)?)\s*%", re.I)


def derive_alert(repo: TelemetryRepository, iid: str, src: DatasetTelemetrySource) -> dict:
    alerts = repo.alerts(iid)
    if not alerts:
        raise DatasetError(f"Incident {iid} has no alerts, so there is nothing to investigate.", 422, "dataset_no_alerts")
    crit = [a for a in alerts if (a["severity"] or "").upper() == "CRITICAL"]
    a = (crit or alerts)[0]
    m = _ALERT.search(a["message"] or "")
    if not m:
        raise DatasetError(f"The alert for {iid} is not an error-rate alert the engine can represent ({a['message']!r}). Refusing to guess a threshold.", 422, "dataset_alert_unparseable")
    pts = src.raw(a["service_id"], "error_rate")
    if len(pts) < 3:
        raise DatasetError(f"No error-rate samples for alerting service {a['service_id']} in {iid}.", 422, "dataset_alert_no_metric")
    observed = round(statistics.median(v for _, v in pts[-3:]) * 100, 1)
    return dict(service=a["service_id"], metric="error_rate", observed=observed, threshold=float(m.group(1)),
                alertedAt=a["timestamp"], alertMessage=a["message"], severity=a["severity"])
