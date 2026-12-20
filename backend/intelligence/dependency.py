"""Dependency analysis step: turns graph structure + observed anomalies into evidence about *where a fault could be*.

For every candidate service (anomalous, lacking telemetry, or recently changed) it computes the blast radius a fault
there would have and compares it with what telemetry actually shows (precision / recall, onset-order consistency).
This is how service dependencies become evidence rather than decoration.
"""
from __future__ import annotations

from .collectors import RELIABILITY, Collection
from .graph import DependencyGraph
from .models import Evidence, Topology, stable_id
from .stress import HEALTHY_BELOW, stress_from


def observed_stress(col: Collection) -> dict[str, float]:
    return {s: stress_from(c) for s, c in col.current.items() if c}


def analyze(graph: DependencyGraph, col: Collection, topo: Topology, alert: dict) -> dict:
    unknown = set(col.no_metrics)
    observed = {s for s, st in observed_stress(col).items() if st >= HEALTHY_BELOW} | set(col.anomalies)
    onsets = {s: a["onset_ts"] for s, a in col.anomalies.items()}
    changed = {c.service for c in col.changes}
    pool = sorted(observed | unknown | changed | {c.consumer for c in topo.contentions})
    crit = graph.criticality()
    ev: list[Evidence] = []
    per: dict[str, dict] = {}
    for s in pool:
        br = graph.blast_radius(s, observed, unknown)
        order, n_edges = graph.order_consistency(s, onsets)
        o = br["observed"]
        per[s] = dict(blast=br, order_consistency=round(order, 3), edges_checked=n_edges)
        name = topo.services[s].name
        ev.append(Evidence(
            stable_id("E", "topology.blast_consistency", s), "topology", "topology.blast_consistency", s, None,
            f"A fault at {name} would reach {len(br['potential'])} services; its blast radius covers {round(o['recall'] * 100)}% of the "
            f"{len(observed - unknown)} services that show anomalies (precision {round(o['precision'] * 100)}%), onset order consistent on "
            f"{round(order * 100)}% of {n_edges} edges",
            dict(precision=o["precision"], recall=o["recall"], order_consistency=round(order, 3), edges_checked=n_edges,
                 reached=sorted(br["potential"]), missed=o["missed"], business_impact=br["business_impact"]),
            "dependency-graph", RELIABILITY["topology"]))
    return dict(evidence=ev, per_service=per, observed=sorted(observed), unknown=sorted(unknown), criticality=crit,
                shared_resources=graph.shared_resources(), onsets={k: v for k, v in sorted(onsets.items())})
