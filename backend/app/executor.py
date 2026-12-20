"""Approval wrappers, execution (with verification and rollback) and the dashboard view. Mixed into Platform."""
from __future__ import annotations

import asyncio
import logging

from . import strategies as strat
from .approvals import Principal
from .catalog import SERVICE_ORDER, SERVICES
from .errors import ApprovalError, PolicyViolation
from .graph import state_of, stress_from_metrics
from .safety import evaluate as policy_evaluate
from .tools import ToolFailure
from .util import now_ms, r1

log = logging.getLogger("opspilot")
RANK = {"healthy": 0, "unknown": 1, "degraded": 2, "critical": 3}
NOTICE = "Simulated execution: no real infrastructure was changed."


class ExecMixin:
    # ------------------------------------------------------------ helpers
    def _policy_for(self, d: dict, c: dict):
        return policy_evaluate(dict(kind=c["kind"], target=c["target"], params=c["params"]), graph=self.model_of(d), root=d["ctx"]["root"] if d["ctx"] else None,
                               environment=d["environment"], reversibility=c["reversibility"], incident_status="abstained" if d["incident"]["status"] == "abstained" else None)

    def _cand(self, d: dict, strategy_id: str) -> dict:
        c = next((x for x in d["candidates"] if x["id"] == strategy_id), None)
        if c is None:
            raise PolicyViolation("Strategy not found for this incident.", status=404)
        return c

    def _require_sim(self, environment: str) -> None:
        if environment != "simulation":
            raise PolicyViolation(f"No infrastructure adapter is configured for {environment}. OpsPilot will not pretend to change {environment}; only the simulated environment can execute actions.", status=501)

    # ------------------------------------------------------------ approvals
    async def request_approval(self, iid: str, strategy_id: str, who: Principal, environment: str) -> dict:
        self._require_sim(environment)
        d = self.doc(iid)
        c = self._cand(d, strategy_id)
        if d["incident"]["status"] not in ("awaiting_approval", "escalated"):
            raise PolicyViolation(f"Incident is {d['incident']['status']}; approvals can only be requested while a decision is pending.", status=409)
        dec = self._policy_for(d, c)
        if dec.status == "blocked":
            self.store.audit(who.user, who.auth, "approval.refused_blocked", iid, {"strategyId": strategy_id, "rules": dec.rules})
            raise PolicyViolation(dec.reason, dec.rules, 409)
        ap = self.approvals.request(iid, strategy_id, strat.action_hash(iid, c), who)
        self.mut(iid, lambda dd: dd["approvalIds"].append(ap["id"]) if ap["id"] not in dd["approvalIds"] else None)
        if d["incident"]["status"] == "escalated":
            self.set_status(iid, "awaiting_approval")
        self.pub(iid, {"type": "approval", "approval": self.approvals.public(ap)})
        self.tf.submit(ap, c, d["incident"]["title"])
        return self.approvals.public(ap)

    def decide_approval(self, approval_id: str, decision: str, who: Principal, note: str | None) -> dict:
        a = self.store.get("approvals", approval_id)
        if a is None:
            raise ApprovalError("Approval not found.", 404)
        iid = a["incidentId"]
        d = self.doc(iid)
        if decision == "approve":
            c = self._cand(d, a["strategyId"])
            dec = self._policy_for(d, c)
            if dec.status == "blocked":
                self.store.audit(who.user, who.auth, "approval.refused_blocked", iid, {"approvalId": approval_id, "rules": dec.rules})
                raise PolicyViolation(dec.reason, dec.rules, 409)
        doc = self.approvals.decide(approval_id, decision, who, note)
        tone = "success" if doc["status"] == "approved" else "warning"
        self.activity(iid, tone, f"Approval {approval_id} {doc['status']} by {doc['decidedBy']}", f"{approval_id}-dec")
        if doc["status"] == "rejected":
            self._escalate_if_no_path(iid, "approval rejected")
        self.pub(iid, {"type": "approval", "approval": self.approvals.public(doc)})
        return self.approvals.public(doc)

    def _escalate_if_no_path(self, iid: str, reason: str) -> None:
        d = self.doc(iid)
        live = [x for x in self.store.list("approvals", iid) if x["status"] in ("queued", "pending", "approved") and not x.get("consumedAt")]
        if not live and not d["executionId"] and d["incident"]["status"] == "awaiting_approval":
            self.set_status(iid, "escalated")
            self.store.audit("opspilot-agent", "system", "incident.escalated", iid, {"reason": reason})

    def after_approval_ended(self, doc: dict) -> None:
        """A TrueFoundry approval reached a terminal non-approved state (rejected, expired, cancelled, failed): tell the human and hand the incident over."""
        iid, st = doc["incidentId"], doc["status"]
        self.activity(iid, "warning" if st in ("rejected", "cancelled") else "error", f"{iid}: TrueFoundry approval {doc['id']} {st} - {doc.get('failureReason') or ''}".strip(" -"), f"{doc['id']}-end")
        self._escalate_if_no_path(iid, f"approval {st}")
        self.pub(iid, {"type": "approval", "approval": self.approvals.public(doc)})

    def cancel_approval(self, approval_id: str, who: Principal) -> dict:
        doc = self.approvals.cancel(approval_id, who)
        self.after_approval_ended(doc)
        self.tf.kick()
        return self.approvals.public(doc)

    # ------------------------------------------------------------ execution
    async def request_execution(self, iid: str, strategy_id: str, approval_id: str, who: Principal, environment: str, *, via_gateway: bool = False) -> dict:
        self._require_sim(environment)
        if not who.at_least("operator"):
            raise ApprovalError("Your role is not permitted to execute recovery actions.", 403)
        d = self.doc(iid)
        c = self._cand(d, strategy_id)
        dec = self._policy_for(d, c)
        if dec.status == "blocked":
            self.store.audit(who.user, who.auth, "execution.blocked", iid, {"strategyId": strategy_id, "rules": dec.rules})
            raise PolicyViolation(dec.reason, dec.rules, 409)
        if d["executionId"]:
            raise PolicyViolation("A recovery is already running or completed for this incident.", status=409)
        if d["incident"]["status"] not in ("awaiting_approval", "escalated"):
            raise PolicyViolation(f"Incident is {d['incident']['status']}; nothing can be executed.", status=409)
        self.approvals.consume(approval_id, iid, strategy_id, strat.action_hash(iid, c), who, via_gateway=via_gateway)
        exid = self.store.next_id("execution", 0, "EXE", 3)
        ex = dict(id=exid, incidentId=iid, strategyId=strategy_id, approvalId=approval_id, startedAt=now_ms(), status="executing", completedAt=None, mode="simulated", notice=NOTICE,
                  steps=[dict(label=s["label"], status="pending", durationMs=None, error=None, undo=s["undo"]) for s in c["steps"]], verification=None, rollback=None, failureReason=None, executedBy=who.user)
        self.store.put("executions", exid, ex, iid, ex["startedAt"])
        self.mut(iid, lambda dd: dd.__setitem__("executionId", exid))
        self.store.audit(who.user, who.auth, "execution.started", iid, {"executionId": exid, "strategyId": strategy_id, "approvalId": approval_id, "mode": "simulated"})
        self.set_status(iid, "executing")
        self.activity(iid, "info", f"{iid}: recovery execution started (simulated environment)", exid)
        self.tasks[f"{iid}:exec"] = asyncio.get_event_loop().create_task(self._execute(iid, exid))
        return ex

    def _ex(self, exid: str, fn) -> dict:
        ex = self.store.update("executions", exid, fn)
        self.pub(ex["incidentId"], {"type": "execution", "execution": ex})
        return ex

    def _sync_current(self, iid: str) -> None:
        d = self.doc(iid)
        w = self._world(d)
        st, mt = w.stress(), w.metrics()

        def f(dd):
            dd["current"]["stress"], dd["current"]["metrics"] = st, mt

        self.mut(iid, f)
        be = self.backend(iid)
        be.world_metrics = mt
        self.touch(iid)

    async def _execute(self, iid: str, exid: str) -> None:
        rec, run = self._rec(iid, "execution"), self.runner(iid)
        try:
            d = self.doc(iid)
            ex = self.store.get("executions", exid)
            c = self._cand(d, ex["strategyId"])
            strategy = next(s for s in d["strategies"] if s["id"] == c["id"])
            action = dict(kind=c["kind"], target=c["target"], params=c["params"])
            baseline = dict(d["current"]["stress"])
            rec.start(f"Execute “{c['name']}”", '{"approvalId":"%s","strategyId":"%s"}' % (ex["approvalId"], c["id"]))
            rec.trace(f"Executing with approval {ex['approvalId']} (simulated environment).", "decision")
            failed_at, err = None, None
            for i, step in enumerate(c["steps"]):
                await self.pace()
                t0 = now_ms()
                self._ex(exid, lambda x, i=i: x["steps"][i].update(status="running"))
                try:
                    await run.call("execution", "apply_step", {"incidentId": iid, "label": step["label"], "effect": step["effect"], "action": action})
                except ToolFailure as e:
                    failed_at, err = i, e
                    self._ex(exid, lambda x, i=i, e=e: x["steps"][i].update(status="failed", error=f"{e.error_class}: {e.message}", durationMs=now_ms() - t0))
                    break
                self._ex(exid, lambda x, i=i, t0=t0: x["steps"][i].update(status="ok", durationMs=now_ms() - t0))
                if step["effect"]:
                    self._sync_current(iid)
            if failed_at is not None:
                await self._fail_and_rollback(iid, exid, c, baseline, f"Step {failed_at + 1} “{c['steps'][failed_at]['label']}” failed ({err.error_class}).", rec, run)
                return
            # ---- verify against what is actually observed, not against the prediction
            self._ex(exid, lambda x: x.update(status="verifying"))
            await self.pace()
            v = self._verify(iid, strategy, baseline)
            self._ex(exid, lambda x: x.update(verification=v))
            rec.trace(("Verification passed: " if v["passed"] else "Verification FAILED: ") + v["summary"], "decision")
            if not v["passed"]:
                await self._fail_and_rollback(iid, exid, c, baseline, "Post-change verification failed: " + v["summary"], rec, run)
                return
            self._ex(exid, lambda x: x.update(status="completed", completedAt=now_ms()))
            self.store.audit("opspilot-agent", "system", "execution.completed", iid, {"executionId": exid, "verification": v})
            rec.finish("completed", f"Applied {len(c['steps'])} steps in the simulated environment and verified recovery. No real infrastructure was changed.")
            self.set_status(iid, "resolved")
            self.activity(iid, "success", f"{iid} resolved (verified in the simulated environment)", f"{iid}-res")
            await self._reporter(iid, "resolved")
        except asyncio.CancelledError:
            raise
        except Exception as e:
            log.exception("execution error")
            self._ex(exid, lambda x: x.update(status="failed", completedAt=now_ms(), failureReason=f"Unexpected error: {e}"))
            rec.finish("failed", f"Execution failed unexpectedly: {e}")
            self.set_status(iid, "failed")
            self.store.audit("opspilot-agent", "system", "execution.failed", iid, {"executionId": exid, "error": str(e)})

    def _verify(self, iid: str, strategy: dict, baseline: dict) -> dict:
        d = self.doc(iid)
        w = self._world(d)
        metrics = w.metrics()
        after_st = {s: stress_from_metrics(SERVICES[s]["healthy"], metrics.get(s)) for s in SERVICE_ORDER}
        states = {s: state_of(v) for s, v in after_st.items()}
        before_states = {s: state_of(v) for s, v in baseline.items()}
        alert = d["alert"]["service"]
        wts = {s: SERVICES[s]["weight"] for s in SERVICE_ORDER}
        imp = lambda st: sum(wts[s] * (st.get(s) or 0) for s in SERVICE_ORDER)
        before_imp, after_imp = imp(baseline), imp(after_st)
        residual = round(100 * after_imp / before_imp) if before_imp else 0
        worse = [s for s in SERVICE_ORDER if RANK[states[s]] > RANK[before_states[s]] and before_states[s] != "unknown"]
        reasons = []
        if states[alert] != "healthy":
            reasons.append(f"{SERVICES[alert]['name']} is still {states[alert]}")
        if worse:
            reasons.append("regressed: " + ", ".join(SERVICES[s]["name"] for s in worse))
        if residual > strategy["remainingBlastPct"] + 25:
            reasons.append(f"residual impact {residual}% is far above the predicted {strategy['remainingBlastPct']}%")
        passed = not reasons
        summary = (f"{SERVICES[alert]['name']} is {states[alert]}; residual impact {residual}% (predicted {strategy['remainingBlastPct']}%)." if passed else "; ".join(reasons).capitalize() + f". Residual impact {residual}% (predicted {strategy['remainingBlastPct']}%).")
        return dict(checkedAt=now_ms(), passed=passed, source="post-change telemetry read from the simulated environment", before=before_states, after=states, predicted=strategy["afterStates"],
                    residualImpactPct=residual, predictedResidualPct=strategy["remainingBlastPct"], summary=summary)

    async def _fail_and_rollback(self, iid: str, exid: str, c: dict, baseline: dict, reason: str, rec, run) -> None:
        rb = dict(attempted=False, verified=None, steps=[], reason=reason)
        status = "failed"
        if c["rollback"]:
            rb["attempted"] = True
            done = [s for s in (self.store.get("executions", exid)["steps"]) if s["status"] == "ok" and s.get("undo")]
            rb["steps"] = [dict(label=s["undo"], status="ok") for s in reversed(done)]
            try:
                await self.pace()
                await run.call("execution", "rollback_step", {"incidentId": iid})
                self._sync_current(iid)
                now = self.doc(iid)["current"]["stress"]
                rb["verified"] = all(abs((now.get(s) or 0) - (baseline.get(s) or 0)) < 0.02 for s in SERVICE_ORDER)
                status = "rolled_back" if rb["verified"] else "failed"
            except ToolFailure as e:
                rb["verified"], rb["error"] = False, f"{e.error_class}: {e.message}"
        else:
            rb["note"] = "This strategy has no rollback. Manual restoration is required."
        self._ex(exid, lambda x: x.update(status=status, completedAt=now_ms(), failureReason=reason, rollback=rb))
        self.store.audit("opspilot-agent", "system", f"execution.{status}", iid, {"executionId": exid, "reason": reason, "rollback": rb})
        msg = {"rolled_back": "Rolled back to the pre-change state; a human must decide next steps.", "failed": "Rollback unavailable or unverified; manual intervention required."}[status]
        rec.finish("failed", f"{reason} {msg}")
        self.set_status(iid, "failed")
        self.activity(iid, "critical", f"{iid}: recovery {status.replace('_', ' ')} — {reason}", f"{iid}-{status}")
        await self._reporter(iid, status)

    # ------------------------------------------------------------ dashboard
    def dashboard(self) -> dict:
        from .graph import DEGRADED  # noqa
        now = now_ms()
        docs = self.store.list("incidents", order="ts DESC")
        incidents = [d["incident"] for d in docs]
        open_ = [i for i in incidents if i["status"] not in ("resolved", "abstained", "failed", "escalated") or i["status"] in ("escalated", "failed", "abstained")]
        open_ = [i for i in incidents if i["status"] != "resolved"]
        graph = self.estate_graph()
        health = sum(1 if s["state"] == "healthy" else 0.5 if s["state"] in ("degraded", "unknown") else 0 for s in graph["services"])
        mem = self.store.list("memory", order="ts DESC")
        mttrs = [m["resolutionMin"] for m in mem if m["outcome"] == "resolved" and m.get("resolutionMin") is not None]
        focus = next((d for d in docs if d["incident"]["status"] != "resolved"), None)
        runs = [focus["runs"][a] for a in focus["runs"]] if focus else []
        recent = [dict(id=i["id"], title=i["title"], severity=i["severity"], status=i["status"], occurredAt=i["detectedAt"], resolutionMin=round((i["resolvedAt"] - i["detectedAt"]) / 60000) if i["resolvedAt"] else None, href=f"/incidents/{i['id']}") for i in incidents]
        seen = {r["id"] for r in recent}
        recent += [dict(id=m["id"], title=m["title"], severity=m["severity"], status="historical", occurredAt=m["occurredAt"], resolutionMin=m.get("resolutionMin"), href=f"/memory?record={m['id']}") for m in mem if m["id"] not in seen][:4]
        recent.sort(key=lambda x: -x["occurredAt"])
        act = self.store.activity(60)
        notes = [dict(id="n-synth", ts=now, tone="info", title="Synthetic environment", body="Telemetry and infrastructure are simulated. Nothing real is monitored or changed.", href="/settings")]
        for i in open_:
            if i["status"] == "awaiting_approval":
                notes.append(dict(id=f"n-{i['id']}-appr", ts=i["detectedAt"], tone="warning", title=f"{i['id']}: approval needed", body="Recovery strategies are ready for a human decision.", href="/recovery"))
            if i["status"] == "abstained":
                notes.append(dict(id=f"n-{i['id']}-abs", ts=i["detectedAt"], tone="warning", title=f"{i['id']}: AI abstained", body="Evidence is insufficient to recommend a recovery.", href=f"/incidents/{i['id']}"))
            if i["status"] in ("failed", "escalated"):
                notes.append(dict(id=f"n-{i['id']}-{i['status']}", ts=i["detectedAt"], tone="critical", title=f"{i['id']}: {i['status']}", body="A human needs to take over.", href=f"/incidents/{i['id']}"))
            if i["severity"] == "critical" and i["status"] in ("investigating", "awaiting_approval", "executing"):
                notes.append(dict(id=f"n-{i['id']}-crit", ts=i["detectedAt"], tone="critical", title=f"{i['id']}: critical incident", body=i["title"], href=f"/incidents/{i['id']}"))
        for d in docs:
            for r in d["runs"].values():
                if r["status"] == "failed" and d["incident"]["status"] != "resolved":
                    notes.append(dict(id=f"n-{d['id']}-{r['agentId']}-fail", ts=r["completedAt"] or now, tone="warning", title=f"{d['id']}: {r['name']} failed", body=r["output"][:120], href="/agents"))
        perf = self._performance(focus or (docs[0] if docs else None))
        return dict(
            metrics=dict(activeIncidents=len(open_), criticalIncidents=sum(1 for i in open_ if i["severity"] == "critical"), infrastructureHealthPct=round(100 * health / len(SERVICE_ORDER)),
                         servicesMonitored=len(SERVICE_ORDER), agentsActive=sum(1 for r in runs if r["status"] in ("running", "awaiting_approval")), agentsTotal=8, mttrMin=round(sum(mttrs) / len(mttrs)) if mttrs else None),
            incidents=incidents, recent=recent[:7], activity=act[:10],
            agentActivity=[dict(agentId=r["agentId"], name=r["name"], status=r["status"], task=r["task"], incidentId=focus["id"]) for r in runs] if focus else [],
            services=graph["services"], graph=graph, performance=perf,
            recoveryAnalytics=[dict(label=m["id"], minutes=m["resolutionMin"]) for m in reversed([m for m in mem if m.get("resolutionMin") is not None][:8])],
            timeline=act[:20], notifications=sorted(notes, key=lambda n: -n["ts"]))

    def _performance(self, d: dict | None) -> list[dict]:
        if not d:
            return []
        alert = d["alert"]["service"]
        err = next((s for s in d["evidence"]["metrics"] if s["service"] == alert and "error" in s["label"].lower()), None)
        lat = next((s for s in d["evidence"]["metrics"] if "latency" in s["label"].lower()), None)
        if not err:
            return []
        return [dict(t=f"-{30 - i}m", errorRate=p["v"], latencyMs=round(lat["points"][i]["v"]) if lat else 0) for i, p in enumerate(err["points"])]
