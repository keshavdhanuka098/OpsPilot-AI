"""Predictive Recovery compatibility, OVERLAP ONLY."""
from __future__ import annotations

import statistics

from app.catalog import EDGES as CAT_EDGES
from app.catalog import SERVICES as CAT_SERVICES

from .adapter import DatasetTelemetrySource, classify_edges
from .mapping import CATALOGUE_MAP
from .repository import TelemetryRepository

NEEDED = (("latencyMs", "latency_ms", 1.0), ("errorRate", "error_rate", 100.0), ("utilization", "utilization", 100.0))
NO_ACTIONS = ("The evidence database contains no recovery actions, efficacy, preconditions or rollback data. Its ground-truth 'correct_fix' labels are "
              "evaluation-only, are deliberately unreachable here, and are not in the engine's action vocabulary. Predictive Recovery needs >= 3 "
              "policy-checked candidate strategies, so none can be produced from this database.")


def overlap_report(repo: TelemetryRepository, iid: str) -> dict:
    repo.incident(iid)
    src = DatasetTelemetrySource(repo, iid)
    db_services = {s["id"]: s for s in repo.services()}
    db_edges = classify_edges(repo)

    services, observation = [], {}
    for db_id, cat_id in sorted(CATALOGUE_MAP.items(), key=lambda kv: kv[1]):
        if db_id not in db_services:
            services.append(dict(dbId=db_id, catalogueId=cat_id, present=False, complete=False, missing=["service absent from the database"]))
            observation[cat_id] = None
            continue
        vals, missing = {}, []
        for key, db_metric, k in NEEDED:
            pts = src.raw(db_id, db_metric)
            if len(pts) >= 3:
                vals[key] = round(statistics.median(v for _, v in pts[-3:]) * k, 3)
            else:
                missing.append(db_metric)
        complete = not missing
        observation[cat_id] = vals if complete else None
        services.append(dict(dbId=db_id, catalogueId=cat_id, name=CAT_SERVICES[cat_id]["name"], present=True, complete=complete,
                             available=sorted(vals), missing=missing))

    rev = {v: k for k, v in CATALOGUE_MAP.items()}
    by_pair = {(e["frm"], e["to"]): e for e in db_edges}
    edges = []
    for ce in CAT_EDGES:
        a, b = rev.get(ce["frm"]), rev.get(ce["to"])
        e = by_pair.get((a, b))
        if e is None:
            edges.append(dict(catalogue=f"{ce['frm']}->{ce['to']}", status="catalogue_only", note="No corresponding edge in the evidence database."))
        else:
            edges.append(dict(catalogue=f"{ce['frm']}->{ce['to']}", db=f"{a}->{b}", status=e["status"], note=e["reason"]))
    cat_pairs = {(rev.get(ce["frm"]), rev.get(ce["to"])) for ce in CAT_EDGES}
    not_representable = [dict(db=f"{e['frm']}->{e['to']}", status=e["status"], note="Both services are in the catalogue but the catalogue has no such edge; not added (catalogue is not modified).")
                         for e in db_edges if e["frm"] in CATALOGUE_MAP and e["to"] in CATALOGUE_MAP and (e["frm"], e["to"]) not in cat_pairs]
    unsupported = sorted(s for s in db_services if s not in CATALOGUE_MAP)

    blockers = []
    incomplete = [s["catalogueId"] for s in services if not s["complete"]]
    if incomplete:
        blockers.append(f"{len(incomplete)} of {len(CATALOGUE_MAP)} overlapping services lack latency, error rate or utilization in the database, so the platform's stress model "
                        f"would treat them as unknown: {', '.join(incomplete)}.")
    blockers.append(NO_ACTIONS)
    amb = [e for e in edges if e["status"] == "ambiguous"]
    if amb:
        blockers.append("Catalogue edge(s) whose direction the database cannot confirm: " + "; ".join(f"{e['catalogue']} ({e['note']})" for e in amb) + ".")
    return dict(
        incidentId=iid, eligible=False, mode="overlap-only",
        summary="Predictive Recovery was NOT run: the database cannot supply the strategies it needs. Usable evidence is listed below.",
        blockers=blockers,
        overlapServices=services, usableObservation=observation, edges=edges, dbEdgesNotInCatalogue=not_representable,
        unsupportedServices=dict(count=len(unsupported), ids=unsupported, reason="Not in the six-service catalogue; Predictive Recovery was not refactored to model them."),
        missingRecoveryActionData=NO_ACTIONS,
    )
