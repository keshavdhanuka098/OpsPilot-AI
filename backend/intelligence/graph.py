"""Dependency analysis with NetworkX.

Two graphs are built from the topology:

* ``dep``    caller -> callee. "A depends on B". Used for structure: criticality, single points of failure.
* ``impact`` the direction a fault travels: callee -> caller, plus contention edges from a heavy consumer
             to a shared resource it can exhaust. Edge ``strength`` is the fraction of the source's stress
             that is passed on (hard dependency 0.85, soft dependency with a fallback 0.30).

Blast radius is computed on ``impact``. ``potential`` is what a fault at a root COULD reach (strongest path,
Dijkstra on -log(strength)); ``observed overlap`` compares that prediction with what telemetry actually shows.
Services without telemetry are reported as ``unverified``, never counted as healthy or as affected.
"""
from __future__ import annotations

import math
from dataclasses import dataclass

import networkx as nx

from .models import Topology

HARD, SOFT = 0.85, 0.30
REACH_MIN = 0.12      # a service is "reached" if the strongest-path transmission is at least this
USER_REACH_MIN = 0.20


def _w(a, b, d) -> float:
    """Dijkstra weight: -log(transmission). Amplifying edges (strength > 1) are capped at 1.0 here because a path
    transmission is a reachability measure; the simulator keeps the amplification and clips the resulting stress."""
    return -math.log(min(1.0, max(1e-6, d["strength"]))) + 1e-9


@dataclass
class DependencyGraph:
    topo: Topology
    dep: nx.DiGraph
    impact: nx.DiGraph

    # ---------------------------------------------------------------- build
    @classmethod
    def build(cls, topo: Topology) -> "DependencyGraph":
        dep, impact = nx.DiGraph(), nx.DiGraph()
        for sid, s in topo.services.items():
            for g in (dep, impact):
                g.add_node(sid, role=s.role, weight=s.weight, name=s.name)
        for d in topo.deps:
            if d.caller not in topo.services or d.callee not in topo.services:
                raise ValueError(f"dependency references unknown service: {d}")
            dep.add_edge(d.caller, d.callee, hard=d.hard)
            impact.add_edge(d.callee, d.caller, strength=HARD if d.hard else SOFT, kind="calls")
        for c in topo.contentions:
            if c.consumer not in topo.services or c.resource not in topo.services:
                raise ValueError(f"contention references unknown service: {c}")
            # contention adds an impact edge consumer -> resource; it never replaces a call edge
            if not impact.has_edge(c.consumer, c.resource):
                impact.add_edge(c.consumer, c.resource, strength=c.strength, kind="contention")
        if not nx.is_directed_acyclic_graph(dep):
            raise ValueError("service dependency graph contains a cycle")
        return cls(topo, dep, impact)

    def snapshot_impact(self) -> nx.DiGraph:
        """Independent copy of the impact graph (simulation never mutates the original)."""
        return self.impact.copy()

    # ---------------------------------------------------------------- structure
    def role(self, n: str) -> str:
        return self.topo.services[n].role

    def upstream_deps(self, n: str) -> list[str]:
        """Everything ``n`` transitively depends on (its providers)."""
        return sorted(nx.descendants(self.dep, n))

    def direct_deps(self, n: str) -> list[str]:
        return sorted(self.dep.successors(n))

    def dependents(self, n: str) -> list[str]:
        return sorted(nx.ancestors(self.dep, n))

    def criticality(self) -> dict[str, dict]:
        """Structural importance of each service.

        pagerank   : on the reversed dependency graph, so a service that many important services rely on scores high
        fan_in     : number of direct dependents
        reach      : fraction of the estate that transitively depends on it
        spof       : articulation point of the (undirected) dependency graph
        """
        pr = nx.pagerank(self.dep.reverse(copy=True), alpha=0.85)
        arts = set(nx.articulation_points(self.dep.to_undirected()))
        n = max(1, len(self.dep) - 1)
        out = {}
        for s in sorted(self.dep):
            out[s] = dict(pagerank=round(pr[s], 4), fan_in=self.dep.in_degree(s),
                          reach=round(len(nx.ancestors(self.dep, s)) / n, 3), spof=s in arts)
        return out

    def shared_resources(self) -> dict[str, list[str]]:
        """Resources and the services that depend on them or can exhaust them."""
        out: dict[str, list[str]] = {}
        for r in sorted(self.dep):
            if self.role(r) == "resource":
                users = set(self.dep.predecessors(r)) | {c.consumer for c in self.topo.contentions if c.resource == r}
                out[r] = sorted(users)
        return out

    # ---------------------------------------------------------------- blast radius
    def transmission(self, root: str) -> dict[str, float]:
        """Strongest-path transmission from ``root`` to every reachable service (root = 1.0)."""
        g = self.impact
        dist = nx.single_source_dijkstra_path_length(g, root, weight=_w)
        return {n: round(math.exp(-d), 4) for n, d in sorted(dist.items())}

    def reaches(self, a: str, b: str) -> bool:
        return a == b or nx.has_path(self.impact, a, b)

    def path(self, root: str, target: str) -> list[str]:
        if root == target:
            return [root]
        if not nx.has_path(self.impact, root, target):
            return []
        return nx.dijkstra_path(self.impact, root, target, weight=_w)

    def blast_radius(self, root: str, observed: set[str] | None = None, unknown: set[str] | None = None) -> dict:
        """Potential blast radius of a fault at ``root`` and, when telemetry is given, how well it matches reality.

        observed : services whose telemetry shows an anomaly
        unknown  : services with no usable telemetry (excluded from precision/recall, reported separately)
        """
        unknown = unknown or set()
        tx = self.transmission(root)
        reached = {n: p for n, p in tx.items() if p >= REACH_MIN}
        depth = nx.single_source_shortest_path_length(self.impact, root)
        total_w = sum(s.weight for s in self.topo.services.values()) or 1.0
        impact_score = sum(self.topo.services[n].weight * p for n, p in reached.items())
        users = sorted(n for n, p in reached.items() if self.role(n) == "user_facing" and p >= USER_REACH_MIN)
        out = dict(
            root=root,
            potential={n: round(p, 3) for n, p in sorted(reached.items())},
            direct=sorted(n for n in reached if depth.get(n) == 1),
            transitive=sorted(n for n in reached if (depth.get(n) or 0) >= 2),
            depth=int(max(depth.values())) if depth else 0,
            user_facing_impacted=users,
            business_impact=round(100.0 * impact_score / total_w, 1),
            unverified=sorted(n for n in reached if n in unknown),
        )
        if observed is not None:
            pred = set(reached) - unknown
            obs = set(observed) - unknown
            tp = len(pred & obs)
            prec = tp / len(pred) if pred else 0.0
            rec = tp / len(obs) if obs else 1.0
            out["observed"] = dict(precision=round(prec, 3), recall=round(rec, 3),
                                   f1=round(2 * prec * rec / (prec + rec), 3) if prec + rec else 0.0,
                                   missed=sorted(obs - pred), unobserved=sorted(pred - obs))
        return out

    def order_consistency(self, root: str, onsets: dict[str, int], tol_ms: int = 90_000) -> tuple[float, int]:
        """Fraction of impact edges on the root's blast radius whose endpoints both show an onset and in which the
        upstream onset is not later than the downstream one (within a tolerance). Returns (fraction, edges_checked)."""
        reach = set(self.transmission(root))
        ok = n = 0
        for a, b in self.impact.edges:
            if a in reach and b in reach and a in onsets and b in onsets:
                n += 1
                ok += onsets[a] <= onsets[b] + tol_ms
        return (ok / n if n else 0.0), n
