"""Run the EXISTING intelligence engine on one evidence-DB incident. No engine code is changed; no ground truth is reachable from here."""
from __future__ import annotations

from intelligence.engine import analyze_incident

from . import __version__ as DATASETS_VERSION
from .adapter import DatasetTelemetrySource, build_topology, derive_alert
from .mapping import ASSUMPTIONS, MAPPING_VERSION
from .repository import TelemetryRepository


def analyze_dataset_incident(repo: TelemetryRepository, iid: str, llm=None) -> dict:
    inc = repo.incident(iid)
    topo, meta = build_topology(repo)
    src = DatasetTelemetrySource(repo, iid)
    alert = derive_alert(repo, iid, src)
    t0 = src.last_sample_ms()
    rep = analyze_incident(topo, src, alert, t0, llm=llm, seed=0, incident_id=f"DS-{iid}").report
    rep["dataset"] = dict(
        notice="SYNTHETIC evidence database from a teammate. Retrospective analysis over the stored window. Nothing is executed.",
        incident=dict(id=iid, title=inc["title"], startedAt=inc["started_at"], endedAt=inc["ended_at"], severity=inc["severity"]),
        source=dict(file=repo.path.name, sha256=repo.sha256(), datasetsVersion=DATASETS_VERSION, mappingVersion=MAPPING_VERSION),
        derivedAlert=alert,
        excludedEdges=[dict(frm=e["frm"], to=e["to"], reason=e["reason"]) for e in meta["excludedEdges"]],
        includedEdges=len(meta["includedEdges"]),
        missingSeries=src.missing_series(),
        unavailableToEngine=["rps", "probe:resource_holders", "probe:provider_span", "previous deployment version"],
        assumptions=ASSUMPTIONS,
    )
    return rep
