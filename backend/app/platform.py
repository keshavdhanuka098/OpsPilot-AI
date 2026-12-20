"""The OpsPilot service layer: incident lifecycle, multi-agent orchestration, views for the API.

Pipeline (each step is a real agent run with its own tool allow-list, recorded retries and errors):
  create -> sentinel -> dependency -> root-cause -> confidence --(abstain)--> reporter
                                                       |--(proceed)--> strategist -> simulation -> approval requested
  human approves -> POST execute -> execution (steps, verify, rollback) -> reporter (+ memory)
"""
from __future__ import annotations

import asyncio
import logging
import time
import traceback
from typing import Any

from . import investigation as inv
from . import memory as mem
from . import strategies as strat
from .approvals import SYSTEM, ApprovalGateway, Principal
from .tfapproval import TFCoordinator
from .catalog import AGENTS, AGENT_BY_ID, CRITICAL_TARGETS, EDGES, SERVICE_ORDER, SERVICES
from .config import Settings
from .db import Store
from .effects import apply_effect
from .errors import ApprovalError, PermissionDenied, PolicyViolation, ToolTimeout
from .events import Hub
from .executor import ExecMixin
from .graph import DEGRADED, EstateGraph, state_of, stress_from_metrics
from .safety import evaluate as policy_evaluate
from .scenarios import SCENARIOS, Scenario
from .simulation import rank, simulate_strategy
from .telemetry import SimWorld, TelemetryBackend
from .tools import ToolFailure, ToolRunner, ToolSpec
from .util import now_ms, r1

log = logging.getLogger("opspilot")
TERMINAL = {"resolved", "abstained", "failed", "escalated"}
RANK = {"healthy": 0, "unknown": 1, "degraded": 2, "critical": 3}


def _pending_conf(threshold: float) -> dict:
    return dict(overall=0, threshold=threshold, decision="abstain", explanation="Confidence Engine has not scored the hypotheses yet.", factors=[])


class NotFound(Exception):
    pass


class Recorder:
    """Writes one agent's run state (status, tools, retries, errors, trace) to the incident doc and the WebSocket."""

    def __init__(self, plat: "Platform", iid: str, agent_id: str):
        self.p, self.iid, self.aid = plat, iid, agent_id
        self.run: dict = plat.doc(iid)["runs"][agent_id]

    def _save(self) -> None:
        self.p.mut(self.iid, lambda d: d["runs"].__setitem__(self.aid, self.run))
        self.p.pub(self.iid, {"type": "agent", "run": self.run})

    def start(self, task: str, input_: str) -> None:
        self.run.update(status="running", task=task, startedAt=now_ms(), completedAt=None, input=input_, output="In progress…")
        self._save()

    def tool(self, name: str, args: str, status: str, duration: int, result: str) -> None:
        self.run["toolsCalled"].append(dict(id=f"{self.iid}-{self.aid}-t{len(self.run['toolsCalled'])}", name=name, args=args, status=status, durationMs=duration, at=now_ms(), result=result))
        self._save()

    def error(self, message: str, recovered: bool) -> None:
        self.run["errors"].append(dict(at=now_ms(), message=message, recovered=recovered))
        self._save()

    def retry(self) -> None:
        self.run["retryCount"] += 1

    def trace(self, message: str, kind: str = "info") -> None:
        self.run["trace"].append(dict(at=now_ms(), message=message, kind=kind))
        self._save()

    def finish(self, status: str, output: str) -> None:
        self.run.update(status=status, output=output, completedAt=now_ms())
        self._save()

    def idle(self, status: str, task: str, note: str) -> None:
        self.run.update(status=status, task=task, output=note)
        self._save()


class Platform(ExecMixin):
    def __init__(self, settings: Settings, store: Store | None = None, gateway_transport=None):
        self.s = settings
        self.store = store or Store(settings.db_path)
        self.hub = Hub()
        self.approvals = ApprovalGateway(self.store, settings)
        self.tf = TFCoordinator(self, settings, gateway_transport)
        self.tasks: dict[str, asyncio.Task] = {}
        self._facts: dict[str, inv.Facts] = {}
        self._backends: dict[str, TelemetryBackend] = {}
        self._hyps: dict[str, list] = {}
        mem.seed(self.store, now_ms())

    # ================================================================= plumbing
    def doc(self, iid: str) -> dict:
        d = self.store.get("incidents", iid)
        if d is None:
            raise NotFound(f"Incident {iid} not found")
        return d

    def mut(self, iid: str, fn) -> dict:
        return self.store.update("incidents", iid, fn)

    def pub(self, iid: str, msg: dict) -> None:
        self.hub.publish(iid, msg)

    async def pace(self) -> None:
        if self.s.step_delay_s > 0:
            await asyncio.sleep(self.s.step_delay_s)

    def activity(self, iid: str | None, tone: str, message: str, key: str | None = None) -> None:
        ts = now_ms()
        item = self.store.add_activity(key or f"act-{ts}-{abs(hash(message)) % 10**6}", ts, iid, tone, message)
        if iid:
            self.pub(iid, {"type": "activity", "item": item})

    def touch(self, iid: str) -> None:
        d = self.doc(iid)
        self.pub(iid, {"type": "incident", "incident": d["incident"]})
        self.pub(iid, {"type": "graph", "graph": self.graph_view(d)})

    def set_status(self, iid: str, status: str, **extra) -> None:
        def f(d):
            d["incident"]["status"] = status
            d["incident"].update(extra)
            if status in ("resolved",):
                d["incident"]["resolvedAt"] = now_ms()

        self.mut(iid, f)
        self.touch(iid)

    def backend(self, iid: str) -> TelemetryBackend:
        if iid not in self._backends:
            d = self.doc(iid)
            sc = SCENARIOS[d["scenarioId"]]
            be = TelemetryBackend(sc, d["createdAt"], iid, fault_state=d.get("faults"), timeout_s=self.s.tool_timeout_s)
            self._backends[iid] = be
        return self._backends[iid]

    def runner(self, iid: str) -> ToolRunner:
        be = self.backend(iid)
        S = ToolSpec
        gaps = SCENARIOS[self.doc(iid)["scenarioId"]].gaps

        async def h_graph(src, seed="", depth=3, **_):
            return {"nodes": SERVICE_ORDER, "edges": [e["id"] for e in EDGES], "coverage_gaps": gaps}

        specs: dict[str, ToolSpec] = {
            "query_metrics": S("query_metrics", True, lambda src, service, metric=None: be.query_metrics(src, service, metric), ("service",), ("primary", "replica"),
                               lambda d: (f"{d['metric']}={d['value']}" if "value" in d else ("no snapshot" if d["metrics"] is None else f"{d['metrics']['latencyMs']} ms, {d['metrics']['errorRate']}% err, {d['metrics']['utilization']}% util"))),
            "query_logs": S("query_logs", True, lambda src, service, window="30m": be.query_logs(src, service), ("service",), ("primary", "replica"), lambda d: f"{len(d['lines'])} lines" + (f", {sum(d['stats']['by_class'].values())} failures sampled" if d.get("stats") else "")),
            "diff_deploys": S("diff_deploys", True, lambda src, window="24h": be.diff_deploys(src), (), ("primary", "replica"), lambda d: (", ".join(f"{c['kind']} {c['ref']} on {c['service']}" for c in d["changes"]) or "no changes in window")),
            "get_traces": S("get_traces", True, lambda src, kind: be.get_traces(src, kind), ("kind",), ("primary", "replica"), lambda d: f"{d['kind']} available"),
            "get_service_graph": S("get_service_graph", True, h_graph, (), ("local",), lambda d: f"{len(d['nodes'])} nodes, {len(d['edges'])} edges"),
            "retrieve_similar_incidents": S("retrieve_similar_incidents", True, self._h_similar, (), ("local",), lambda d: f"{len(d)} similar record(s); context only, not evidence of safety"),
            "policy_check": S("policy_check", True, self._h_policy, ("incidentId",), ("local",), lambda d: f"{sum(1 for x in d if x['status'] == 'blocked')} blocked, {sum(1 for x in d if x['status'] != 'blocked')} need approval"),
            "score_hypotheses": S("score_hypotheses", True, self._h_score, (), ("local",), lambda d: "decision=" + d["confidence"]["decision"] + f" overall={d['confidence']['overall']}"),
            "run_simulation": S("run_simulation", True, self._h_sim, ("incidentId", "strategyId"), ("local",), lambda d: f"residual {d['residualBlastPct']}%, recovers={d['recovers']}"),
            "verify_approval": S("verify_approval", True, self._h_verify_approval, ("approvalId",), ("local",), lambda d: "approval valid and consumed"),
            "apply_step": S("apply_step", False, self._h_apply_step, ("incidentId", "label"), ("local",), lambda d: d["result"]),
            "rollback_step": S("rollback_step", False, self._h_rollback, ("incidentId",), ("local",), lambda d: d["result"]),
            "verify_health": S("verify_health", True, self._h_verify, ("incidentId",), ("local",), lambda d: "healthy" if d["passed"] else "verification failed"),
            "write_report": S("write_report", False, self._h_report, ("incidentId",), ("local",), lambda d: "report stored in Incident Memory"),
        }
        return ToolRunner(self.s, self.store, iid, specs, lambda a: self._rec(iid, a))

    def _rec(self, iid: str, agent: str) -> Recorder:
        key = (iid, agent)
        cache = self.__dict__.setdefault("_recs", {})
        if key not in cache:
            cache[key] = Recorder(self, iid, agent)
        return cache[key]

    # ================================================================ creation
    def _new_runs(self) -> dict:
        runs = {}
        for a in AGENTS:
            runs[a["id"]] = dict(agentId=a["id"], name=a["name"], role=a["role"], status="queued" if a["id"] in ("sentinel",) else "idle", task="Queued", startedAt=None, completedAt=None,
                                 toolsCalled=[], input="—", output="Waiting for upstream agents.", retryCount=0, errors=[], trace=[])
        return runs

    def create_incident(self, scenario_id: str, environment: str, actor: Principal) -> dict:
        sc = SCENARIOS.get(scenario_id)
        if sc is None:
            raise PolicyViolation(f"Unknown scenario “{scenario_id}”", status=400)
        iid = self.store.next_id("incident", 2041, "INC")
        now = now_ms()
        a = sc.metrics_now[sc.alert["service"]]
        alert = dict(service=sc.alert["service"], threshold=sc.alert["threshold"], errorRate=a["errorRate"], latencyMs=a["latencyMs"], utilization=a["utilization"])
        stress = stress_from_metrics(SERVICES[alert["service"]]["healthy"], a)
        sev = "critical" if stress >= 0.7 else "high" if stress >= 0.45 else "medium"
        name = SERVICES[alert["service"]]["name"]
        incident = dict(id=iid, title=f"{name} error rate {alert['errorRate']}% breaches SLO {alert['threshold']}%", severity=sev, status="investigating",
                        summary=f"{name} error rate is {alert['errorRate']}% (SLO {alert['threshold']}%). Investigation has started; no cause has been identified yet.",
                        scenarioId=sc.id, affectedServices=[alert["service"]], rootCauseId=None, detectedAt=now, resolvedAt=None, abstained=False)
        doc = dict(id=iid, scenarioId=sc.id, environment=environment, createdAt=now, incident=incident, alert=alert, runs=self._new_runs(),
                   current=dict(stress={s: None for s in SERVICE_ORDER}, metrics={s: None for s in SERVICE_ORDER}),
                   analysis=None, frames=[], ctx=None, evidence=dict(logs=[], metrics=[], evidence=[], hypotheses=[], confidence=_pending_conf(self.s.confidence_threshold)),
                   candidates=[], strategies=[], recommendation=None, simulations=[], approvalIds=[], executionId=None, faults=None, world=None,
                   model=None, notes={}, scenarioTruth=None)
        doc["current"]["stress"][alert["service"]] = stress
        doc["current"]["metrics"][alert["service"]] = a
        self.store.put("incidents", iid, doc, iid, now)
        self.store.audit(actor.user, actor.auth, "incident.created", iid, {"scenario": sc.id, "environment": environment, "synthetic": True})
        self.activity(iid, "critical" if sev == "critical" else "warning", f"{iid} detected: {incident['title']}", f"{iid}-det")
        self.tasks[iid] = asyncio.get_event_loop().create_task(self._pipeline(iid))
        return incident

    # ================================================================ pipeline
    async def _pipeline(self, iid: str) -> None:
        try:
            await self._sentinel(iid)
            await self._dependency(iid)
            await self._root_cause(iid)
            proceed = await self._confidence(iid)
            if not proceed:
                await self._reporter(iid, "abstained")
                return
            await self._strategist(iid)
            await self._simulation(iid)
            await self._request_approval(iid)
        except asyncio.CancelledError:
            raise
        except Exception as e:  # unexpected defect: fail closed and ask for a human
            log.error("pipeline error %s\n%s", e, traceback.format_exc())
            for aid, r in self.doc(iid)["runs"].items():
                if r["status"] == "running":
                    self._rec(iid, aid).error(f"Agent crashed: {type(e).__name__}: {e}", False)
                    self._rec(iid, aid).finish("failed", f"Agent failed with an unexpected error: {e}")
            self.set_status(iid, "escalated")
            self.store.audit("opspilot-agent", "system", "incident.escalated", iid, {"reason": "pipeline error", "error": str(e)})
            self.activity(iid, "critical", f"{iid}: pipeline error, escalated to a human ({type(e).__name__})")

    # ---- 1. Sentinel
    async def _sentinel(self, iid: str) -> None:
        d = self.doc(iid)
        rec, run = self._rec(iid, "sentinel"), self.runner(iid)
        a = d["alert"]
        rec.start("Detect anomaly in " + SERVICES[a["service"]]["name"] + " error rate", f'{{"signal":"{a["service"]}.error_rate","threshold_pct":{a["threshold"]},"window":"5m"}}')
        rec.trace(f"SLO breach observed on {SERVICES[a['service']]['name']} error rate: {a['errorRate']}% (threshold {a['threshold']}%).")
        await self.pace()
        try:
            r = await run.call("sentinel", "query_metrics", {"service": a["service"]})
            m = r.data["metrics"]
            confirmed = m is not None and m["errorRate"] > a["threshold"]
            rec.trace("Re-queried the metric: breach " + ("confirmed." if confirmed else "NOT confirmed; keeping the incident open on the alert payload."), "decision")
        except ToolFailure:
            rec.trace("Metric re-query failed; proceeding on the alert payload alone.", "decision")
        rec.finish("completed", f"Incident opened. {SERVICES[a['service']]['name']} error rate {a['errorRate']}% vs SLO {a['threshold']}%.")
        self.touch(iid)
        self._rec(iid, "dependency").idle("queued", "Map blast radius", "Waiting for the Sentinel.")

    # ---- 2. Dependency intelligence
    async def _dependency(self, iid: str) -> None:
        d = self.doc(iid)
        rec, run = self._rec(iid, "dependency"), self.runner(iid)
        a = d["alert"]
        facts = inv.Facts(t0=d["createdAt"], alert=dict(service=a["service"], errorRate=a["errorRate"], threshold=a["threshold"]))
        self._facts[iid] = facts
        rec.start(f"Map blast radius from {SERVICES[a['service']]['name']} alerts", f'{{"seed":"{a["service"]}","depth":3}}')
        await self.pace()
        failed: list[str] = []
        try:
            g = await run.call("dependency", "get_service_graph", {"seed": a["service"], "depth": 3})
            facts.gaps = g.data["coverage_gaps"]
        except ToolFailure:
            failed.append("service graph")
        for sid in SERVICE_ORDER:
            await self.pace()
            try:
                r = await run.call("dependency", "query_metrics", {"service": sid})
                facts.metrics[sid] = r.data["metrics"]
                facts.fallback_tools.update(["query_metrics"] if r.used_fallback else [])
                for s in r.data["series"]:
                    facts.series[s["id"]] = s
            except ToolFailure as e:
                facts.metrics[sid] = None
                facts.metrics_failed.add(sid)
                failed.append(SERVICES[sid]["name"])
        # The alert payload is delivered by monitoring, independent of the metrics tools.
        if facts.metrics.get(a["service"]) is None:
            facts.metrics[a["service"]] = dict(latencyMs=a["latencyMs"], errorRate=a["errorRate"], utilization=a["utilization"])
            rec.trace(f"Using the alert payload for {SERVICES[a['service']]['name']} because its metrics could not be queried.", "decision")
        model = EstateGraph.from_catalog()
        obs = {s: stress_from_metrics(SERVICES[s]["healthy"], facts.metrics.get(s)) for s in SERVICE_ORDER}
        model.fit(obs)
        unknown = [s for s, v in obs.items() if v is None]
        self._model_update(iid, model, obs, facts)
        rec.trace(f"Graph fitted from observations: {sum(1 for v in obs.values() if v is not None)} of {len(obs)} services have telemetry.", "info")
        self.touch(iid)
        if failed:
            rec.finish("failed", "Partial graph only. Could not collect: " + ", ".join(failed) + ". Marked unknown and escalated to the Root Cause Investigator as missing evidence.")
        else:
            an = self.doc(iid)["analysis"]
            rec.finish("completed", f"Blast radius: {len(an['blast']['affected'])} of {len(SERVICE_ORDER)} services affected: " + ", ".join(SERVICES[s]['name'] for s in an["blast"]["affected"]) + ".")
        self._rec(iid, "root-cause").idle("queued", "Test causal hypotheses", "Waiting for Dependency Intelligence.")

    def _preliminary_root(self, model: EstateGraph, alert: str) -> str | None:
        st = model.stress()
        cands = [n for n in model.upstream(alert) + [alert] if (st.get(n) or 0) >= DEGRADED]
        if not cands:
            return None
        order = list(__import__("networkx").topological_sort(model.g))
        return min(cands, key=order.index)

    def _model_update(self, iid: str, model: EstateGraph, obs: dict, facts: inv.Facts, root: str | None = None, fault_kind: str = "unknown") -> None:
        alert = facts.alert["service"]
        root_for_view = root or self._preliminary_root(model, alert)
        if root:
            model.attribute(root, fault_kind)
        blast = model.blast(root_for_view)
        paths = model.critical_paths(root_for_view, CRITICAL_TARGETS) if root_for_view else []
        frames = model.propagation_frames(root_for_view) if root_for_view else []
        analysis = dict(blast=blast, businessImpact=model.business_impact(), criticalPaths=paths, candidateRoot=root_for_view, attributedRoot=root)
        affected = blast["affected"]

        def f(d):
            d["analysis"], d["frames"] = analysis, frames
            d["model"] = dict(observed=obs, root=root, faultKind=fault_kind)
            d["current"]["stress"] = {s: obs.get(s) for s in SERVICE_ORDER}
            d["current"]["metrics"] = {s: facts.metrics.get(s) for s in SERVICE_ORDER}
            d["incident"]["affectedServices"] = affected or d["incident"]["affectedServices"]
            d["faults"] = self.backend(iid).faults

        self.mut(iid, f)

    def model_of(self, d: dict) -> EstateGraph:
        m = EstateGraph.from_catalog()
        m.fit(d["model"]["observed"])
        if d["model"].get("root"):
            m.attribute(d["model"]["root"], d["model"]["faultKind"])
        return m

    # ---- 3. Root cause investigator
    async def _root_cause(self, iid: str) -> None:
        d = self.doc(iid)
        rec, run, facts = self._rec(iid, "root-cause"), self.runner(iid), self._facts[iid]
        model = self.model_of(d)
        rec.start("Test causal hypotheses against logs, traces and changes", '{"evidence":["logs","traces","deploys","metrics"],"known_gaps":' + str(sorted(facts.metrics_failed)).replace("'", '"') + "}")
        failed: list[str] = []
        await self.pace()
        try:
            r = await run.call("root-cause", "diff_deploys", {"window": "24h"})
            facts.changes = r.data["changes"]
            facts.fallback_tools.update(["diff_deploys"] if r.used_fallback else [])
        except ToolFailure:
            facts.changes = None
            failed.append("change history")
        for sid in SERVICE_ORDER:
            await self.pace()
            try:
                r = await run.call("root-cause", "query_logs", {"service": sid, "window": "30m"})
                facts.logs[sid] = r.data
                facts.fallback_tools.update(["query_logs"] if r.used_fallback else [])
            except ToolFailure:
                facts.logs_failed.add(sid)
                failed.append(f"logs:{sid}")
        for kind in ("connection_owners", "span_breakdown", "provider_traces"):
            await self.pace()
            try:
                r = await run.call("root-cause", "get_traces", {"kind": kind})
                facts.traces[kind] = r.data
                facts.fallback_tools.update(["get_traces"] if r.used_fallback else [])
            except ToolFailure as e:
                facts.traces[kind] = None
                if e.error_class != "no_data":
                    failed.append(f"traces:{kind}")
        for name in ("database-pool.cpu", "database-pool.slow_queries"):
            sid, metric = name.split(".")
            try:
                r = await run.call("root-cause", "query_metrics", {"service": sid, "metric": metric})
                facts.extra[name] = r.data["value"]
            except ToolFailure:
                facts.extra[name] = None
        self.mut(iid, lambda dd: dd.__setitem__("faults", self.backend(iid).faults))
        hyps = inv.build(facts, model)
        self._hyps[iid] = hyps
        rec.trace(f"Built {len(hyps)} hypotheses and {sum(len(h.items) for h in hyps)} evidence items from the collected telemetry.", "decision")
        # evidence bundle (pre-scoring): logs and series are real telemetry
        logs = []
        n = 0
        for sid, v in facts.logs.items():
            for l in v["lines"]:
                n += 1
                logs.append(dict(id=f"{iid}-l{n}", ts=l["ts"], level=l["level"], service=l["service"], message=l["message"]))
        logs.sort(key=lambda x: x["ts"])
        self.mut(iid, lambda dd: dd["evidence"].update(logs=logs))
        if failed:
            rec.finish("completed", f"{len(hyps)} hypotheses built with evidence gaps: " + ", ".join(failed[:6]) + ("…" if len(failed) > 6 else "") + ".")
        else:
            rec.finish("completed", f"{len(hyps)} hypotheses built and tested against logs, traces, changes and metrics.")
        self._rec(iid, "confidence").idle("queued", "Score hypotheses", "Waiting for the Root Cause Investigator.")

    # ---- 4. Confidence engine
    async def _confidence(self, iid: str) -> bool:
        d = self.doc(iid)
        rec, run, facts = self._rec(iid, "confidence"), self.runner(iid), self._facts[iid]
        model = self.model_of(d)
        rec.start("Score hypotheses and decide whether to proceed", f'{{"hypotheses":{len(self._hyps[iid])},"threshold":{self.s.confidence_threshold:.2f}}}')
        await self.pace()
        res = (await run.call("confidence", "score_hypotheses", {"incidentId": iid})).data
        conf, root_ctx = res["confidence"], res["ctx"]
        series = self._series_view(facts, res, root_ctx)
        title_root = None
        if root_ctx:
            title_root = root_ctx["root"]
            self._model_update(iid, model, d["model"]["observed"], facts, root=title_root, fault_kind=root_ctx["fault_kind"])
        lead = next((h for h in res["hypotheses"] if h["status"] == "leading"), None)
        decision = conf["decision"]

        def f(dd):
            dd["evidence"].update(metrics=series, evidence=[{k: v for k, v in i.items() if k not in ("critical", "remedy")} for i in res["items"]], hypotheses=res["hypotheses"], confidence=conf)
            dd["ctx"] = root_ctx
            dd["incident"]["rootCauseId"] = title_root
            dd["incident"]["abstained"] = decision == "abstain"
            if decision == "proceed" and lead:
                dd["incident"]["summary"] = f"{dd['incident']['summary'].split(' Investigation')[0]} Leading hypothesis ({round(conf['overall'] * 100)}% confidence): {lead['title']}."
            elif decision == "abstain":
                dd["incident"]["summary"] = f"{dd['incident']['summary'].split(' Investigation')[0]} The agents abstained: evidence is insufficient to name a cause."

        self.mut(iid, f)
        rec.trace(f"Decision: {decision}. Overall confidence {conf['overall']:.2f} vs threshold {conf['threshold']:.2f}" + (f"; abstention rules {', '.join(res['abstainRules'])}." if res["abstainRules"] else "."), "decision")
        if decision == "abstain":
            rec.finish("completed", f"Confidence {conf['overall']:.2f} below {conf['threshold']:.2f}. Decision: ABSTAIN. " + (f"Requested {len(conf.get('requiredEvidence', []))} evidence item(s)." if conf.get("requiredEvidence") else ""))
            self.set_status(iid, "abstained")
            self.store.audit("opspilot-agent", "system", "incident.abstained", iid, {"confidence": conf["overall"], "rules": res["abstainRules"], "requiredEvidence": conf.get("requiredEvidence")})
            self.activity(iid, "warning", f"{iid}: AI abstained — evidence insufficient; human intervention requested", f"{iid}-abs")
            for aid, note in (("strategist", "Withheld: Confidence Engine abstained."), ("simulation", "Nothing to simulate: no strategies were proposed."), ("execution", "No action proposed, nothing to execute.")):
                self._rec(iid, aid).idle("idle", AGENT_BY_ID[aid]["role"], note)
            return False
        rec.finish("completed", f"Confidence {conf['overall']:.2f} ≥ {conf['threshold']:.2f} threshold. Decision: proceed to recovery planning.")
        self._rec(iid, "strategist").idle("queued", "Propose recovery strategies", "Waiting for the Confidence Engine.")
        return True

    def _series_view(self, facts: inv.Facts, res: dict, ctx: dict | None) -> list[dict]:
        chain: set[str] = set()
        if ctx:
            model = EstateGraph.from_catalog()
            chain = set(model.best_path(ctx["root"], ctx["alert_service"])) | ({ctx["resource"]} if ctx.get("resource") else set()) | {ctx["root"]}
        out = []
        for s in facts.series.values():
            on = inv.onset_ts(s["points"])
            if on is not None and (not ctx or s["service"] in chain):
                stance = "supporting" if ctx else "neutral"
            elif on is None and ctx and s["service"] not in chain:
                stance = "contradicting"
            else:
                stance = "neutral"
            out.append(dict(id=s["id"], label=s["label"], service=s["service"], unit=s["unit"], threshold=s["threshold"], points=s["points"], stance=stance))
        return out

    # ---- 5. Strategist
    async def _strategist(self, iid: str) -> None:
        d = self.doc(iid)
        rec, run = self._rec(iid, "strategist"), self.runner(iid)
        ctx = d["ctx"]
        model = self.model_of(d)
        rec.start("Propose recovery strategies", '{"root_cause":"%s","constraints":["no data loss","approval required"]}' % ctx["root"])
        await self.pace()
        cands = strat.generate(model, ctx)
        self.mut(iid, lambda dd: dd.__setitem__("candidates", cands))
        try:
            sim = (await run.call("strategist", "retrieve_similar_incidents", {"incidentId": iid, "tags": ctx and ["pool-exhaustion" if ctx["mechanism"] == "resource_exhaustion" else "deploy" if ctx["mechanism"] == "regression" else "payment"]})).data
        except ToolFailure:
            sim = []
        await self.pace()
        pol = (await run.call("strategist", "policy_check", {"incidentId": iid, "strategyIds": [c["id"] for c in cands]})).data
        by_id = {p["id"]: p for p in pol}
        for c in cands:
            p = by_id[c["id"]]
            c["policy"] = p
            c["history"] = [f"{s['record']['id']} ({s['record']['outcome']}): {s['record']['recoveryAction']}" for s in sim if any(w in s["record"]["recoveryAction"].lower() for w in c["name"].lower().split() if len(w) > 5)][:2]
        blocked = [c for c in cands if c["policy"]["status"] == "blocked"]
        for c in blocked:
            rec.trace(f"Blocked '{c['name']}': {c['policy']['reason']}", "decision")

        def f(dd):
            dd["candidates"] = cands

        self.mut(iid, f)
        rec.finish("completed", f"{len(cands)} strategies proposed. {len(blocked)} blocked by safety policy." if blocked else f"{len(cands)} strategies proposed.")
        self._rec(iid, "simulation").idle("queued", "Predict outcomes of candidate strategies", "Waiting for strategies.")

    # ---- 6. Simulation
    def _sim_meta(self, d: dict) -> dict:
        obs = d["model"]["observed"]
        return dict(unknown_services=[s for s, v in obs.items() if v is None], fallback_sources=getattr(self._facts.get(d["id"]), "fallback_sources", 0),
                    unexplained=any((n["own"] or 0) > DEGRADED and n_id != d["model"].get("root") for n_id, n in self.model_of(d).g.nodes(data=True)),
                    alert_error_rate=d["alert"]["errorRate"])

    async def _simulation(self, iid: str) -> None:
        d = self.doc(iid)
        rec, run = self._rec(iid, "simulation"), self.runner(iid)
        rec.start("Predict outcomes of candidate strategies", '{"strategies":%d}' % len(d["candidates"]))
        results = []
        for c in d["candidates"]:
            await self.pace()
            r = (await run.call("simulation", "run_simulation", {"incidentId": iid, "strategyId": c["id"]})).data
            results.append((c, r))
            rec.trace(f"Simulated {c['id']}: residual {r['residualBlastPct']}%, recovers={r['recovers']}, model confidence {round(r['modelConfidence'] * 100)}%.", "info")
        self._finalise_strategies(iid, results)
        rec.finish("completed", f"{len(results)} simulations completed on independent graph snapshots. Nothing was changed.")
        self._rec(iid, "execution").idle("awaiting_approval", "Awaiting a human approval decision", "Will not act without an approved request from the backend.")

    def _finalise_strategies(self, iid: str, results: list[tuple[dict, dict]]) -> None:
        d = self.doc(iid)
        items = []
        sims = []
        for c, r in results:
            sid = self.store.next_id("simulation", 0, "SIM", 3)
            sims.append(dict(id=sid, incidentId=iid, strategyId=c["id"], ranAt=now_ms(), durationMs=r["durationMs"], modelConfidence=r["modelConfidence"], predictedRecoveryMin=r["predictedRecoveryMin"],
                             residualBlastPct=r["residualBlastPct"], afterStates=r["afterStates"], trajectory=r["trajectory"], risks=r["risks"], assumptions=r["assumptions"], details=r["details"], recovers=r["recovers"]))
            blocked = c["policy"]["status"] == "blocked"
            items.append(dict(id=c["id"], name=c["name"], action=c["action"], summary=c["summary"], steps=[s["label"] for s in c["steps"]], remainingBlastPct=r["residualBlastPct"],
                              remainingBlastServices=r["remainingBlastServices"], businessImpact=r["businessImpact"], operationalRisk=r["operationalRisk"], estRecoveryMin=r["predictedRecoveryMin"],
                              reversibility=c["reversibility"], rollbackAvailable=c["rollback"], rollbackNote=c["rollback_note"], recommended=False,
                              safety={"status": c["policy"]["status"], "reason": c["policy"]["reason"]}, afterStates=r["afterStates"], recovers=r["recovers"],
                              modelConfidence=r["modelConfidence"], blocked=blocked, reversibility_=c["reversibility"], history=c.get("history", []), policyRules=c["policy"]["rules"]))
        ranked, why = rank(items)
        for it in ranked:
            it.pop("blocked"), it.pop("reversibility_")
        top = next((i for i in ranked if i["recommended"]), None)
        if top:
            top["rationale"] = why

        def f(dd):
            dd["strategies"], dd["recommendation"] = ranked, why
            dd["simulations"] = [s for s in dd["simulations"] if s["strategyId"] not in {x["strategyId"] for x in sims}] + sims

        self.mut(iid, f)
        for s in sims:
            self.store.put("simulations", s["id"], s, iid, s["ranAt"])
        self.store.audit("opspilot-agent", "system", "simulation.completed", iid, {"strategies": [s["strategyId"] for s in sims]})

    # ---- 7. Approval requested
    async def _request_approval(self, iid: str) -> None:
        d = self.doc(iid)
        top = next((s for s in d["strategies"] if s["recommended"]), None)
        if not top:
            self.set_status(iid, "escalated")
            self.store.audit("opspilot-agent", "system", "incident.escalated", iid, {"reason": "no safe recovery"})
            self.activity(iid, "warning", f"{iid}: no strategy is predicted to recover safely — escalated to a human", f"{iid}-esc")
            self._rec(iid, "reporter").idle("idle", "Write post-incident record", "Runs after a decision is made.")
            return
        cand = next(c for c in d["candidates"] if c["id"] == top["id"])
        ap = self.approvals.request(iid, top["id"], strat.action_hash(iid, cand), SYSTEM)
        self.mut(iid, lambda dd: dd["approvalIds"].append(ap["id"]) if ap["id"] not in dd["approvalIds"] else None)
        self.set_status(iid, "awaiting_approval")
        self.activity(iid, "warning", f"{iid}: recovery awaiting human approval ({top['name']})", f"{iid}-await")
        self.pub(iid, {"type": "approval", "approval": self.approvals.public(ap)})
        self.tf.submit(ap, cand, d["incident"]["title"])

    # ================================================== local tool handlers
    async def _h_similar(self, src: str, incidentId: str = "", tags: list | None = None, **_):
        d = self.doc(incidentId)
        affected = d["incident"]["affectedServices"]
        pool = self.store.list("memory")
        return mem.similar(pool, title=d["incident"]["title"], root_cause="", services=affected, tags=tags or [])

    async def _h_policy(self, src: str, incidentId: str, strategyIds: list | None = None, **_):
        d = self.doc(incidentId)
        model = self.model_of(d)
        out = []
        for c in d["candidates"]:
            if strategyIds and c["id"] not in strategyIds:
                continue
            dec = policy_evaluate(dict(kind=c["kind"], target=c["target"], params=c["params"]), graph=model, root=d["ctx"]["root"] if d["ctx"] else None, environment=d["environment"],
                                  reversibility=c["reversibility"], incident_status=d["incident"]["status"] if d["incident"]["status"] == "abstained" else None)
            out.append(dict(id=c["id"], **dec.to_json()))
        return out

    async def _h_score(self, src: str, incidentId: str, **_):
        d = self.doc(incidentId)
        facts, model = self._facts[incidentId], self.model_of(d)
        hyps = self._hyps[incidentId]
        pool = self.store.list("memory")
        tags = []
        pre = inv.score(hyps, facts, model, [], self.s.confidence_threshold)
        if pre["ctx"]:
            tags = [inv.MECH_TAG.get(pre["ctx"]["mechanism"], "")]
        similar = mem.similar(pool, title=d["incident"]["title"], root_cause="", services=d["incident"]["affectedServices"], tags=tags)
        return inv.score(hyps, facts, model, similar, self.s.confidence_threshold)

    async def _h_sim(self, src: str, incidentId: str, strategyId: str, **_):
        d = self.doc(incidentId)
        c = next((x for x in d["candidates"] if x["id"] == strategyId), None)
        if not c:
            raise PolicyViolation(f"Unknown strategy “{strategyId}”", status=404)
        model = self.model_of(d)
        return simulate_strategy(model, c, d["ctx"], self._sim_meta(d))

    async def _h_verify_approval(self, src: str, approvalId: str, **kw):
        return {"ok": True}

    def _world(self, d: dict) -> SimWorld:
        sc = SCENARIOS[d["scenarioId"]]
        return SimWorld(sc, self.model_of(d), d.get("world"))

    async def _h_apply_step(self, src: str, incidentId: str, label: str, effect: bool = False, action: dict | None = None, **_):
        d = self.doc(incidentId)
        w = self._world(d)
        for key, kind in w.step_failures.items():
            if key.lower() in label.lower():
                raise ToolTimeout(f"step '{label}' did not complete in time")
        if effect and action:
            w.checkpoint(label)
            apply_effect(w.graph, action, w.efficacy)
        self.mut(incidentId, lambda dd: dd.__setitem__("world", w.to_doc()))
        return {"result": "applied (simulated; no real infrastructure was changed)"}

    async def _h_rollback(self, src: str, incidentId: str, **_):
        d = self.doc(incidentId)
        w = self._world(d)
        if w.undo_stack:
            w.rollback_to(0)
        self.mut(incidentId, lambda dd: dd.__setitem__("world", w.to_doc()))
        return {"result": "restored the pre-change state (simulated)"}

    async def _h_verify(self, src: str, incidentId: str, **_):
        d = self.doc(incidentId)
        w = self._world(d)
        metrics = w.metrics()
        st = {s: stress_from_metrics(SERVICES[s]["healthy"], metrics.get(s)) for s in SERVICE_ORDER}
        return {"metrics": metrics, "stress": st, "states": {s: state_of(v) for s, v in st.items()}, "passed": False}

    async def _h_report(self, src: str, incidentId: str, **_):
        from .reports import build_incident_report

        rep = build_incident_report(self, incidentId)
        self.store.put("reports", incidentId, rep, incidentId, rep["generatedAt"])
        return rep

    # ============================================================== reporter
    async def _reporter(self, iid: str, outcome: str) -> None:
        rec, run = self._rec(iid, "reporter"), self.runner(iid)
        rec.start("Write post-incident record" if outcome != "abstained" else "Write abstention report", '{"incident":"%s","outcome":"%s"}' % (iid, outcome))
        await self.pace()
        try:
            await run.call("reporter", "write_report", {"incidentId": iid})
            self._store_memory(iid, outcome)
            rec.trace("Stored record and lessons in Incident Memory.", "info")
            rec.finish("completed", "Post-incident record written to Incident Memory." if outcome != "abstained" else "Abstention report written: evidence gaps and the requested artefacts.")
        except Exception as e:
            rec.error(f"Report generation failed: {e}", False)
            rec.finish("failed", f"Report could not be generated: {e}")
        self.pub(iid, {"type": "report", "incidentId": iid})

    def _store_memory(self, iid: str, outcome: str) -> None:
        d = self.doc(iid)
        ctx = d["ctx"]
        lead = next((h for h in d["evidence"]["hypotheses"] if h["status"] == "leading"), None)
        ex = self.store.get("executions", d["executionId"]) if d["executionId"] else None
        strat_ = next((s for s in d["strategies"] if ex and s["id"] == ex["strategyId"]), None)
        mapped = {"resolved": "resolved", "abstained": "abstained", "rolled_back": "rolled_back", "failed": "escalated"}.get(outcome, "escalated")
        res = round(((ex["completedAt"] or now_ms()) - d["createdAt"]) / 60000) if ex and ex.get("completedAt") else None
        sc = SCENARIOS[d["scenarioId"]]
        rec = dict(id=iid, title=d["incident"]["title"], rootCause=lead["title"] if lead else "Undetermined", severity=d["incident"]["severity"], affectedServices=d["incident"]["affectedServices"],
                   recoveryAction=strat_["name"] if strat_ else "—", resolutionMin=max(1, res) if res is not None and mapped == "resolved" else None, outcome=mapped, occurredAt=d["createdAt"],
                   summary=d["incident"]["summary"], lessons=self._lessons(d, ex), tags=list(sc.tags), source="recorded", synthetic=True)
        self.store.put("memory", iid, rec, iid, d["createdAt"])

    def _lessons(self, d: dict, ex: dict | None) -> list[str]:
        out = []
        conf = d["evidence"]["confidence"]
        if conf["decision"] == "abstain":
            out += [f"Abstained: {conf.get('abstainReason', '')}"] + [f"Needed: {x}" for x in conf.get("requiredEvidence", [])]
        for r in d["runs"].values():
            rec_ = [e for e in r["errors"] if e["recovered"]]
            if rec_:
                out.append(f"{r['name']}: {len(rec_)} tool failure(s) recovered by retry/fallback; review the reliability of those sources.")
            if r["status"] == "failed":
                out.append(f"{r['name']} could not complete its task: {r['output']}")
        if ex:
            v = ex.get("verification") or {}
            if ex["status"] == "completed":
                out.append("Recovery verified against observed post-change telemetry (simulated environment).")
            elif ex["status"] in ("rolled_back", "failed"):
                out.append(f"Execution {ex['status'].replace('_', ' ')}: {v.get('summary', ex.get('failureReason', ''))} Treat the diagnosis as incomplete.")
        out.append("Historical outcomes are context only; they never establish that an action is safe in a different incident.")
        return out

    # ================================================================ readers
    def incident_detail(self, iid: str) -> dict:
        d = self.doc(iid)
        ex = self.store.get("executions", d["executionId"]) if d["executionId"] else None
        return dict(incident=d["incident"], graph=self.graph_view(d), strategies=d["strategies"], simulations=d["simulations"],
                    approvals=[self.approvals.public(a) for a in self.store.list("approvals", iid)], execution=self.execution_view(ex),
                    recommendationRationale=d["recommendation"], analysis=d["analysis"], environment=d["environment"], synthetic=True)

    def execution_view(self, ex: dict | None) -> dict | None:
        return ex

    def graph_view(self, d: dict) -> dict:
        cur = d["current"]
        sc = SCENARIOS[d["scenarioId"]]
        t0 = d["createdAt"]
        services = []
        root = d["incident"]["rootCauseId"]
        for sid in SERVICE_ORDER:
            s = cur["stress"].get(sid)
            st = state_of(s)
            m = cur["metrics"].get(sid)
            cat = SERVICES[sid]
            note = None
            if st == "unknown" and d["runs"]["dependency"]["status"] in ("completed", "failed"):
                note = "No telemetry received (collector unreachable or empty)."
            if sid == root and d["ctx"] and d["ctx"].get("change"):
                note = f"Source of the fault: {d['ctx']['change']['summary']} ({d['ctx']['change']['ref']})."
            services.append(dict(id=sid, name=cat["name"], kind=cat["kind"], state=st, metrics=m or dict(latencyMs=None, errorRate=None, utilization=None), owner=cat["owner"],
                                 lastTelemetryAt=None if st == "unknown" else now_ms() - 4000, note=note))
        edges = [dict(id=e["id"], **{"from": e["frm"], "to": e["to"]}, label=e["label"]) for e in EDGES]
        an = d.get("analysis") or {}
        g = dict(incidentId=d["id"], services=services, edges=edges, rootCauseId=root, affectedIds=(an.get("blast") or {}).get("affected", []), frames=d["frames"],
                 analysis=dict(directDependencies=(an.get("blast") or {}).get("directDependencies", []), directDependents=(an.get("blast") or {}).get("directDependents", []),
                               downstream=(an.get("blast") or {}).get("downstream", []), criticalPaths=an.get("criticalPaths", []), businessImpact=an.get("businessImpact"),
                               blastPct=(an.get("blast") or {}).get("pct"), unknown=(an.get("blast") or {}).get("unknown", [])))
        if d["executionId"]:
            ex = self.store.get("executions", d["executionId"])
            s_ = next((x for x in d["strategies"] if x["id"] == ex["strategyId"]), None)
            if ex and s_:
                done = ex.get("completedAt") is not None
                g["recovery"] = dict(startedAt=ex["startedAt"], afterStates=(ex.get("verification") or {}).get("after") or s_["afterStates"], compressedSec=max(2, round(((ex.get("completedAt") or now_ms()) - ex["startedAt"]) / 1000)) if done else 10)
        return g

    def estate_graph(self) -> dict:
        open_ = [d for d in self.store.list("incidents") if d["incident"]["status"] not in TERMINAL or d["incident"]["status"] == "failed"]
        open_ = [d for d in open_ if d["incident"]["status"] not in ("resolved",)]
        base = dict(incidentId=None, edges=[dict(id=e["id"], **{"from": e["frm"], "to": e["to"]}, label=e["label"]) for e in EDGES], rootCauseId=None, affectedIds=[], frames=[])
        if not open_:
            svcs = [dict(id=s, name=SERVICES[s]["name"], kind=SERVICES[s]["kind"], state="healthy", metrics=SERVICES[s]["healthy"], owner=SERVICES[s]["owner"], lastTelemetryAt=now_ms() - 4000) for s in SERVICE_ORDER]
            return dict(base, services=svcs)
        graphs = [self.graph_view(d) for d in open_]
        svcs = []
        for i, sid in enumerate(SERVICE_ORDER):
            cands = [g["services"][i] for g in graphs]
            svcs.append(max(cands, key=lambda s: RANK[s["state"]]))
        focus = graphs[-1]
        return dict(base, incidentId=focus["incidentId"], services=svcs, rootCauseId=focus["rootCauseId"], affectedIds=sorted({a for g in graphs for a in g["affectedIds"]}), frames=focus["frames"], recovery=focus.get("recovery"), analysis=focus.get("analysis"))

    def evidence_view(self, iid: str) -> dict:
        d = self.doc(iid)
        ev = d["evidence"]
        tl = []
        for aid, run in d["runs"].items():
            for i, tr in enumerate(run["trace"]):
                tl.append(dict(id=f"{aid}-tr{i}", ts=tr["at"], agentId=aid, kind="warning" if tr["kind"] == "error" else "decision" if tr["kind"] == "decision" else "info", message=tr["message"]))
            for tc in run["toolsCalled"]:
                tl.append(dict(id=tc["id"] + "-tl", ts=tc["at"], agentId=aid, kind="tool" if tc["status"] == "ok" else "warning", message=f"{tc['name']}({tc['args']}) → {tc['result']}"))
        tl.sort(key=lambda x: x["ts"])
        return dict(incidentId=iid, logs=ev["logs"], metrics=ev["metrics"], evidence=ev["evidence"], hypotheses=ev["hypotheses"], confidence=ev["confidence"], timeline=tl)

    def workflow_view(self, iid: str) -> dict:
        d = self.doc(iid)
        return dict(incidentId=iid, runs=[d["runs"][a["id"]] for a in AGENTS], engine="OpsPilot multi-agent orchestrator (live agent execution against synthetic telemetry and a simulated infrastructure; no real systems are touched)")

    # ================================================== predictive recovery intelligence (operator)
    def predictive_recovery(self, iid: str, actor: Principal, strategy_ids: list[str] | None = None, weights: dict | None = None, llm=None) -> dict:
        """Deterministic consequence / cascade / trade-off analysis of the incident's recovery strategies.

        Read-only with respect to the incident: it neither changes strategies nor simulations. The result is a prediction,
        stored in the ``predictions`` table (latest per incident) and audited whenever its content changes.
        ``llm`` may only add a validated narrative; it never touches a number.
        """
        from intelligence import llm as L
        from intelligence import predictive

        d = self.doc(iid)
        if d["incident"].get("abstained") or d["incident"]["status"] == "abstained":
            raise PolicyViolation("The investigation abstained, so no recovery strategies exist to analyse. A human must provide a diagnosis first.", status=409)
        cands = d["candidates"]
        if not cands or not d.get("ctx") or not d.get("model") or any("policy" not in c for c in cands):
            raise PolicyViolation("Recovery strategies are not ready yet. Try again when the Recovery Strategist has finished.", status=409)
        if strategy_ids:
            known = {c["id"] for c in cands}
            missing = [s for s in strategy_ids if s not in known]
            if missing:
                raise PolicyViolation(f"Unknown strategy “{missing[0]}”", status=404)
            cands = [c for c in cands if c["id"] in set(strategy_ids)]
        if len(cands) < 3:
            raise PolicyViolation("At least three strategies are needed for a comparison; this incident has fewer.", status=409)
        try:
            analysis = predictive.analyze(self.model_of(d), cands, d["ctx"], self._sim_meta(d), weights=weights, incident_id=iid)
        except ValueError as e:
            raise PolicyViolation(str(e), status=422)
        analysis["llm"] = dict(status="not_requested", role="An optional language model may only narrate the finished result. It cannot change any number, score or ranking.")
        if llm is not None:
            text, audit = L.explain_comparison(llm, predictive.llm_facts(analysis))
            analysis["llm"] = dict(status=audit.status, model=audit.model, narrative=text, audit=audit.to_json(),
                                   role="Commentary only. Validated against the engine's numbers; it did not influence the ranking.")
        pid = f"PRED-{iid}"
        prev = self.store.get("predictions", pid)
        analysis["generatedAt"] = now_ms()
        self.store.put("predictions", pid, analysis, iid, analysis["generatedAt"])
        if prev is None or prev.get("reproducibilityHash") != analysis["reproducibilityHash"]:
            self.store.audit(actor.user, actor.auth, "prediction.generated", iid, dict(hash=analysis["reproducibilityHash"], strategies=[s["id"] for s in analysis["strategies"]],
                                                                                         recommended=analysis["ranking"]["recommended"], weights=analysis["ranking"]["weights"]))
        return analysis

    def latest_prediction(self, iid: str) -> dict:
        self.doc(iid)
        p = self.store.get("predictions", f"PRED-{iid}")
        if p is None:
            raise NotFound(f"No predictive recovery analysis has been run for {iid} yet.")
        return p

    # ================================================== simulations (operator)
    async def run_simulations(self, iid: str, strategy_ids: list[str]) -> list[dict]:
        d = self.doc(iid)
        if not d["candidates"]:
            raise PolicyViolation("No strategies are available for this incident yet.", status=409)
        unknown = [s for s in strategy_ids if s not in {c["id"] for c in d["candidates"]}]
        if unknown:
            raise PolicyViolation(f"Unknown strategy “{unknown[0]}”", status=404)
        run = self.runner(iid)
        results = []
        for c in d["candidates"]:
            if c["id"] in strategy_ids:
                r = (await run.call("simulation", "run_simulation", {"incidentId": iid, "strategyId": c["id"]})).data
                results.append((c, r))
        # re-rank over all candidates using stored results for the rest
        sims_by = {s["strategyId"]: s for s in d["simulations"]}
        for c in d["candidates"]:
            if c["id"] not in strategy_ids and c["id"] in sims_by:
                results.append((c, simulate_strategy(self.model_of(d), c, d["ctx"], self._sim_meta(d))))
        self._finalise_strategies(iid, results)
        self.pub(iid, {"type": "incident", "incident": self.doc(iid)["incident"]})
        return [s for s in self.doc(iid)["simulations"] if s["strategyId"] in strategy_ids]
