"""Synthetic telemetry sources with real fault injection, and the simulated infrastructure world.

The backend exposes two READ-ONLY sources: `primary` and `replica` (a lagging mirror). Faults come
from the scenario's fault plan: per (tool, source[, key]) a queue of outcomes consumed call by call.
`ok`, `timeout`, `unavailable`, `rate_limited`, `error`; an outcome ending in `*` repeats forever.
"""
from __future__ import annotations

import asyncio
import copy

from .catalog import SERVICES
from .errors import NoData, ToolInternal, ToolRateLimited, ToolTimeout, ToolUnavailable
from .graph import EstateGraph, stress_from_metrics
from .scenarios import Scenario, build_series, healthy_metrics

REPLICA_LAG_SEC = 540


class TelemetryBackend:
    def __init__(self, scenario: Scenario, detected_at: int, incident_id: str, fault_state: dict | None = None, timeout_s: float = 3.0):
        self.s = scenario
        self.t0 = detected_at
        self.iid = incident_id
        self.timeout_s = timeout_s
        # Remaining outcomes per fault key; persisted so a resumed process continues the same plan.
        self.faults: dict[str, list[str]] = fault_state if fault_state is not None else copy.deepcopy(scenario.fault_plan)
        self.world_metrics: dict[str, dict | None] | None = None  # overrides after execution

    # ------------------------------------------------------------------ faults
    def _outcome(self, tool: str, source: str, key: str | None) -> str:
        for k in (f"{tool}:{source}:{key}", f"{tool}:{source}:*", f"{tool}:{source}"):
            q = self.faults.get(k)
            if q:
                head = q[0]
                if head.endswith("*"):
                    return head[:-1]
                q.pop(0)
                return head
        return "ok"

    async def _gate(self, tool: str, source: str, key: str | None) -> bool:
        """Raises the injected failure, if any. Returns True when the answer should be flagged stale."""
        out = self._outcome(tool, source, key)
        if out == "timeout":
            await asyncio.sleep(self.timeout_s * 4)  # outlives the runner's timeout; the runner cancels us
            raise ToolTimeout("source did not answer in time")
        if out == "unavailable":
            raise ToolUnavailable(f"{source} source unavailable")
        if out == "rate_limited":
            raise ToolRateLimited(f"{source} source rate limited")
        if out == "error":
            raise ToolInternal(f"{source} source internal error")
        return source == "replica"

    # ------------------------------------------------------------------- reads
    def _metrics_for(self, service: str) -> dict | None:
        if self.world_metrics is not None:
            return self.world_metrics.get(service)
        return self.s.metrics_now.get(service)

    async def query_metrics(self, source: str, service: str, metric: str | None = None) -> dict:
        stale = await self._gate("query_metrics", source, service)
        if metric:
            name = f"{service}.{metric}"
            if name not in self.s.extra:
                raise NoData(f"no samples for {name}")
            return {"service": service, "metric": metric, "value": self.s.extra[name], "stale": stale, "lagSec": REPLICA_LAG_SEC if stale else 0}
        if service in self.s.collectors_down:
            if source == "primary":
                raise ToolUnavailable(f"collector for {service} unreachable")
            raise NoData(f"no samples for {service} in the last 24 minutes")
        snapshot = self._metrics_for(service)
        series = [dict(sp, points=build_series(sp, self.t0, self.iid)) for sp in self.s.series if sp["service"] == service]
        return {"service": service, "metrics": snapshot, "series": series, "stale": stale, "lagSec": REPLICA_LAG_SEC if stale else 0}

    async def query_logs(self, source: str, service: str) -> dict:
        stale = await self._gate("query_logs", source, service)
        lines = [dict(ts=self.t0 + off * 1000, level=lv, service=sv, message=msg) for off, lv, sv, msg in self.s.logs if sv == service]
        if stale:  # the replica lags: the freshest lines are missing
            lines = [l for l in lines if l["ts"] <= self.t0 - REPLICA_LAG_SEC * 1000]
        if service in self.s.collectors_down and not lines:
            raise NoData(f"no log lines for {service}")
        return {"service": service, "lines": lines, "stats": self.s.log_stats.get(service), "stale": stale, "lagSec": REPLICA_LAG_SEC if stale else 0}

    async def diff_deploys(self, source: str) -> dict:
        stale = await self._gate("diff_deploys", source, None)
        ch = [dict(c, ts=self.t0 + c["offsetSec"] * 1000) for c in self.s.changes]
        return {"changes": ch, "stale": stale, "lagSec": REPLICA_LAG_SEC if stale else 0}

    async def get_traces(self, source: str, kind: str) -> dict:
        stale = await self._gate("get_traces", source, kind)
        data = self.s.traces.get(kind)
        if data is None:
            raise NoData(f"no {kind} available")
        return {"kind": kind, "data": data, "stale": stale, "lagSec": REPLICA_LAG_SEC if stale else 0}


# --------------------------------------------------------------------------------------------------
# Simulated infrastructure world. The ONLY thing execution touches; it never reaches a real system.
# --------------------------------------------------------------------------------------------------
class SimWorld:
    """Ground-truth dynamics for a scenario. Starts from the scenario's observed state; actions change it.

    It uses the same propagation machinery as the simulator but can diverge from it through the scenario's
    `world` section (reduced efficacy, failing steps) - which is how failed recoveries are produced.
    """

    def __init__(self, scenario: Scenario, graph: EstateGraph, doc: dict | None = None):
        self.s = scenario
        self.graph = graph.snapshot()
        self.efficacy = dict(scenario.world.get("efficacy", {}))
        self.step_failures = dict(scenario.world.get("step_failures", {}))
        self.initial_stress = dict(graph.stress())
        self.undo_stack: list[dict] = []
        if doc:
            self.undo_stack = doc.get("undo", [])
            self.restore_nodes(doc["state"]) if "state" in doc else None

    # --------------------------------------------------------------- persistence
    def to_doc(self) -> dict:
        return {"state": self._capture(), "undo": self.undo_stack}

    def _capture(self) -> dict:
        g = self.graph.g
        return {
            "nodes": {n: {k: d[k] for k in ("own", "suspended")} for n, d in g.nodes(data=True)},
            "edges": {f"{a}|{b}": d["k"] for a, b, d in g.edges(data=True)},
        }

    def restore_nodes(self, st: dict) -> None:
        g = self.graph.g
        for n, v in st["nodes"].items():
            g.nodes[n].update(v)
        for key, k in st["edges"].items():
            a, b = key.split("|")
            g[a][b]["k"] = k
        self.graph.propagate()

    # ------------------------------------------------------------------ dynamics
    def checkpoint(self, label: str) -> None:
        self.undo_stack.append({"label": label, "state": self._capture()})

    def rollback_to(self, index: int) -> None:
        """Restore the state saved at checkpoint `index` and drop it and everything after."""
        st = self.undo_stack[index]["state"]
        self.restore_nodes(st)
        del self.undo_stack[index:]

    def stress(self) -> dict:
        return self.graph.stress()

    def metrics(self) -> dict[str, dict | None]:
        """Current metrics. Untouched services return the scenario's own numbers; changed ones are synthesised so
        that `stress_from_metrics(metrics) == stress` (latency, error and utilisation all agree)."""
        out: dict[str, dict | None] = {}
        st = self.graph.stress()
        for sid, s in st.items():
            now = self.s.metrics_now.get(sid)
            h = SERVICES[sid]["healthy"]
            if s is None or now is None:
                out[sid] = None
            elif abs(s - self.initial_stress.get(sid, -1)) < 1e-6:
                out[sid] = now
            elif s < 0.05:
                out[sid] = dict(h)
            else:
                out[sid] = dict(
                    latencyMs=round(h["latencyMs"] * 2 ** (5 * s)),
                    errorRate=round(h["errorRate"] + 12 * s, 1),
                    utilization=round(max(h["utilization"], 70 + 25 * s)),
                )
        return out
