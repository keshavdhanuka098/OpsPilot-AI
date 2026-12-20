"""Dependency graph and stress-propagation model (NetworkX).

Model
-----
Every service has an *observed stress* in [0, 1] derived from telemetry (``stress_from_metrics``).
Stress propagates provider -> consumer:

    stress(n) = min(1, max(own(n), max_j  k(j->n) * stress(j)))

``fit`` calibrates the per-edge gains ``k`` and the unexplained local faults ``own`` so that the model
reproduces the *observed* state exactly (do-nothing prediction == present reality). Counterfactuals
then change sources (``own`` of a service, or the gain into a resource) and re-propagate on an
independent snapshot. Anything the upstream chain cannot explain stays as a local fault, so the
model never claims a recovery it cannot justify.

Services with no telemetry are ``unknown``: they are excluded from fitting and propagation, and
stay unknown in every prediction.
"""
from __future__ import annotations

import itertools
import math
from typing import Iterable

import networkx as nx

from .catalog import EDGES, SERVICES, SERVICE_ORDER
from .util import clamp

CRITICAL = 0.70
DEGRADED = 0.25
EPS = 0.02
SUSPENDED_STRESS = 0.30  # a deliberately suspended service has lost its capability: shown as degraded


def stress_from_metrics(healthy: dict, m: dict | None) -> float | None:
    """Map (latency, error rate, utilisation) to a 0..1 stress. ``None`` when there is no telemetry."""
    if m is None or m.get("latencyMs") is None or m.get("errorRate") is None or m.get("utilization") is None:
        return None
    lat = max(1.0, float(m["latencyMs"]))
    base_lat = max(1.0, float(healthy["latencyMs"]))
    lat_term = clamp(math.log2(max(1.0, lat / base_lat)) / 3.0) * 0.6  # 8x baseline latency => 0.6
    err_term = clamp((float(m["errorRate"]) - float(healthy["errorRate"])) / 12.0)
    util_term = clamp((float(m["utilization"]) - 70.0) / 25.0)
    return round(max(lat_term, err_term, util_term), 4)


def state_of(stress: float | None) -> str:
    if stress is None:
        return "unknown"
    if stress >= CRITICAL:
        return "critical"
    if stress >= DEGRADED:
        return "degraded"
    return "healthy"


def level_of(score: float) -> str:
    return "low" if score < 33 else "medium" if score < 66 else "high"


class EstateGraph:
    """Directed provider -> consumer graph. ``snapshot()`` returns an independent copy."""

    def __init__(self, g: nx.DiGraph):
        self.g = g
        self.attributed_root: str | None = None

    # ---------------------------------------------------------------- build
    @classmethod
    def from_catalog(cls) -> "EstateGraph":
        g = nx.DiGraph()
        for sid in SERVICE_ORDER:
            s = SERVICES[sid]
            g.add_node(sid, name=s["name"], kind=s["kind"], role=s["role"], weight=s["weight"], healthy=s["healthy"],
                       observed=None, known=False, own=0.0, fault_kind="unknown", suspended=False)
        for e in EDGES:
            g.add_edge(e["frm"], e["to"], id=e["id"], label=e["label"], max_gain=e["max_gain"], k=e["max_gain"])
        return cls(g)

    @classmethod
    def synthetic(cls, nodes: int, fanout: int = 3, seed: int = 7) -> "EstateGraph":
        """Large layered DAG used by scale tests."""
        import random

        rnd = random.Random(seed)
        g = nx.DiGraph()
        for i in range(nodes):
            g.add_node(f"n{i}", name=f"Service {i}", kind="HTTP service", role="service", weight=round(rnd.uniform(0.1, 1.0), 2),
                       healthy=dict(latencyMs=100, errorRate=0.1, utilization=40), observed=None, known=False, own=0.0,
                       fault_kind="unknown", suspended=False)
        for i in range(1, nodes):
            for p in rnd.sample(range(max(0, i - 40), i), min(i, rnd.randint(1, fanout), 40)):
                g.add_edge(f"n{p}", f"n{i}", id=f"e{p}-{i}", label="calls", max_gain=1.5, k=1.5)
        return cls(g)

    def snapshot(self) -> "EstateGraph":
        """Independent copy: mutating it never touches the original."""
        c = EstateGraph(self.g.copy())
        c.attributed_root = self.attributed_root
        return c

    # ------------------------------------------------------------ structure
    def nodes(self) -> list[str]:
        return list(self.g.nodes)

    def direct_dependencies(self, n: str) -> list[str]:
        """What ``n`` directly depends on (its providers)."""
        return sorted(self.g.predecessors(n))

    def direct_dependents(self, n: str) -> list[str]:
        return sorted(self.g.successors(n))

    def downstream(self, n: str) -> list[str]:
        return sorted(nx.descendants(self.g, n))

    def upstream(self, n: str) -> list[str]:
        return sorted(nx.ancestors(self.g, n))

    # ------------------------------------------------------------------ fit
    def fit(self, observed: dict[str, float | None]) -> None:
        """Calibrate edge gains and local faults to reproduce the observation exactly."""
        g = self.g
        for n in g.nodes:
            o = observed.get(n)
            g.nodes[n].update(observed=o, known=o is not None, own=0.0)
        for n in nx.topological_sort(g):
            nd = g.nodes[n]
            if not nd["known"]:
                continue
            o = nd["observed"]
            providers = [(j, g.nodes[j]["observed"]) for j in g.predecessors(n) if g.nodes[j]["known"]]
            reach = 0.0
            for j, sj in providers:
                mg = g[j][n]["max_gain"]
                if sj > EPS:
                    k = min(mg, o / sj)
                    reach = max(reach, sj * mg)
                else:
                    k = mg * 0.5
                g[j][n]["k"] = k
            for j in g.predecessors(n):
                if not g.nodes[j]["known"]:
                    g[j][n]["k"] = g[j][n]["max_gain"] * 0.5
            nd["own"] = 0.0 if (providers and o <= reach + 1e-9) else o
            nd["suspended"] = False
        self.propagate()

    def attribute(self, root: str | None, fault_kind: str) -> None:
        """Record which service is the leading hypothesis's source fault and what kind of fault it is."""
        self.attributed_root = root
        if root and root in self.g:
            self.g.nodes[root]["fault_kind"] = fault_kind
            nd = self.g.nodes[root]
            if nd["known"] and nd["own"] < nd["observed"]:
                # The hypothesis says this node is the source: treat what upstream does not explain as its own fault.
                nd["own"] = nd["observed"]

    # ------------------------------------------------------------ propagate
    def propagate(self) -> dict[str, float | None]:
        g = self.g
        out: dict[str, float | None] = {}
        for n in nx.topological_sort(g):
            nd = g.nodes[n]
            if not nd["known"]:
                out[n] = None
                continue
            cands = [nd["own"]]
            for j in g.predecessors(n):
                sj = out.get(j)
                if sj is None or g.nodes[j]["suspended"]:
                    continue
                cands.append(g[j][n]["k"] * sj)
            s = clamp(max(cands))
            if nd["suspended"]:
                s = SUSPENDED_STRESS
            out[n] = round(s, 4)
        for n, s in out.items():
            g.nodes[n]["stress"] = s
        return out

    def stress(self) -> dict[str, float | None]:
        return {n: self.g.nodes[n].get("stress") for n in self.g.nodes}

    def states(self) -> dict[str, str]:
        return {n: state_of(s) for n, s in self.stress().items()}

    # ---------------------------------------------------------- actions
    def scale_own(self, n: str, factor: float) -> None:
        self.g.nodes[n]["own"] *= factor

    def scale_gain_into(self, n: str, factor: float) -> None:
        for j in self.g.predecessors(n):
            self.g[j][n]["k"] *= factor

    def scale_gain_from(self, n: str, factor: float) -> None:
        for c in self.g.successors(n):
            self.g[n][c]["k"] *= factor

    def suspend(self, n: str) -> None:
        self.g.nodes[n]["suspended"] = True

    # --------------------------------------------------------- measurements
    def impact(self) -> float:
        """Business-weighted stress: sum(weight * stress) over services with telemetry."""
        return sum(self.g.nodes[n]["weight"] * (s or 0.0) for n, s in self.stress().items())

    def business_impact(self) -> dict:
        st = self.stress()
        total_w = sum(self.g.nodes[n]["weight"] for n in self.g.nodes) or 1.0
        score = 100.0 * sum(self.g.nodes[n]["weight"] * (s or 0.0) for n, s in st.items()) / total_w
        hit = sorted(
            (n for n, s in st.items() if s is not None and s >= DEGRADED and self.g.nodes[n]["weight"] >= 0.7),
            key=lambda n: -self.g.nodes[n]["weight"],
        )
        return {"score": round(score, 1), "level": level_of(score * 2), "businessCriticalAffected": hit}

    def blast(self, root: str | None = None) -> dict:
        st = self.states()
        affected = [n for n, s in st.items() if s in ("degraded", "critical")]
        out = {
            "affected": sorted(affected),
            "unknown": sorted(n for n, s in st.items() if s == "unknown"),
            "pct": round(100.0 * len(affected) / max(1, len(st)), 1),
        }
        if root and root in self.g:
            out.update(
                root=root,
                directDependencies=self.direct_dependencies(root),
                directDependents=self.direct_dependents(root),
                downstream=self.downstream(root),
                potential=sorted(set(self.downstream(root)) | {root}),
            )
        return out

    def critical_paths(self, root: str, targets: Iterable[str], limit: int = 3) -> list[dict]:
        """Highest-transmission paths from ``root`` to each target. Bounded so huge graphs stay fast."""
        g = self.g
        paths: list[dict] = []
        for t in targets:
            if t == root or t not in g or root not in g or not nx.has_path(g, root, t):
                continue

            def gain(path: list[str]) -> float:
                return float(math.prod(g[a][b]["k"] for a, b in zip(path, path[1:])))

            cand = list(itertools.islice(nx.all_simple_paths(g, root, t, cutoff=10), 200))
            best = self.best_path(root, t)  # always a candidate, however deep the graph is
            if best and best not in cand:
                cand.append(best)
            cand.sort(key=lambda p: (-gain(p), len(p)))
            for p in cand[:limit]:
                paths.append({"target": t, "path": p, "transmission": round(gain(p), 3), "hops": len(p) - 1})
        return sorted(paths, key=lambda x: -x["transmission"])[: limit * max(1, len(list(targets)))]

    def best_path(self, root: str, target: str) -> list[str]:
        """Single strongest path via Dijkstra on -log(gain); safe on very large graphs."""
        g = self.g
        if root == target:
            return [root]
        if not nx.has_path(g, root, target):
            return []
        return nx.dijkstra_path(g, root, target, weight=lambda a, b, d: -math.log(max(1e-6, d["k"])) + 1e-6)

    def depth_from(self, root: str) -> dict[str, int]:
        return dict(nx.single_source_shortest_path_length(self.g, root))

    def propagation_frames(self, root: str) -> list[dict]:
        """Sequence of states showing how the fault travels outwards from the root."""
        depth = self.depth_from(root)
        st = self.states()
        healthy = {n: "healthy" for n in self.g.nodes}
        frames = [{"atSec": 0, "label": "Baseline: all services nominal", "states": dict(healthy)}]
        by_depth: dict[int, list[str]] = {}
        for n, d in depth.items():
            by_depth.setdefault(d, []).append(n)
        for i, d in enumerate(sorted(by_depth), start=1):
            ns = [n for n in by_depth[d] if st[n] != "healthy"]
            if not ns:
                continue
            names = ", ".join(self.g.nodes[n]["name"] for n in ns)
            label = f"{names} fault begins" if d == 0 else f"Pressure reaches {names}"
            frames.append({"atSec": i, "label": label, "states": {n: st[n] for n in ns}})
        return frames

    def to_json(self) -> dict:
        return {
            "nodes": {n: {k: v for k, v in d.items() if k in ("observed", "known", "own", "fault_kind", "suspended")} for n, d in self.g.nodes(data=True)},
            "edges": {f"{a}->{b}": d["k"] for a, b, d in self.g.edges(data=True)},
            "root": self.attributed_root,
        }
