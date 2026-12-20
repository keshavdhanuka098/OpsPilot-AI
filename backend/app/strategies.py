"""Candidate recovery strategies, generated from the leading hypothesis and the graph (never hard-coded per scenario)."""
from __future__ import annotations

from .catalog import SERVICES
from .graph import EstateGraph
from .util import sha256


def _name(sid: str) -> str:
    return SERVICES[sid]["name"]


def _slug(kind: str, target: str) -> str:
    return f"{kind.replace('_', '-')}-{target}"


def _step(label: str, effect: bool = False, undo: str | None = None) -> dict:
    return {"label": label, "effect": effect, "undo": undo}


def _revert(ctx: dict, g: EstateGraph) -> dict:
    root, ch = ctx["root"], ctx["change"]
    worker = SERVICES[root]["role"] == "worker"
    if ch["kind"] == "config":
        steps = [_step(f"Revert config revision {ch['ref']}", True, f"Re-apply revision {ch['ref']}")]
        if worker:
            steps += [_step("Pause new work assignment", False, "Resume work assignment"), _step("Drain in-flight work gracefully (max 90 s)"),
                      _step("Resume at the previous setting")]
        side = [("Work queued behind the target lags for a while after recovery", 8)]
        name = f"Revert config {ch['ref']} on {_name(root)}"
        summary = "Removes the cause. Pressure releases as in-flight work finishes; any backlog catches up afterwards."
    else:
        steps = [_step(f"Roll back {_name(root)} release {ch['ref']} (canary 10%)", False, f"Re-deploy {ch['ref']}"),
                 _step("Check canary error rate"), _step("Promote the rollback to 100%", True, f"Re-deploy {ch['ref']}"),
                 _step("Verify error rate returns to baseline")]
        side = [(f"Features shipped in {ch['ref']} are unavailable until fixed", 10)]
        name = f"Roll back {_name(root)} release {ch['ref']}"
        summary = "Removes the cause by returning to the previous release. Downstream errors clear as Order handling recovers."
    return dict(kind="revert_change", target=root, params={"change_ref": ch["ref"], "change_kind": ch["kind"]}, name=name,
                action=f"{steps[0]['label']} on {_name(root)}.", summary=summary, steps=steps, side=side, pre=[(f"Previous {ch['kind']} state ({ch['ref']}) is recorded in the change log", True)],
                base_risk=12, est=6, reversibility="full", rollback=True, rollback_note=f"Re-apply {ch['ref']} from the change log.")


def generate(g: EstateGraph, ctx: dict) -> list[dict]:
    root, alert = ctx.get("root"), ctx["alert_service"]
    out: list[dict] = []
    if root is None:
        return out
    if ctx.get("change"):
        out.append(_revert(ctx, g))
    res = ctx.get("resource")
    if ctx.get("mechanism") == "resource_exhaustion" and res:
        out.append(dict(
            kind="scale_resource", target=res, params={"factor": 2.0}, name=f"Scale {_name(res)} and restart dependants",
            action=f"Double {_name(res)} capacity and roll the restart through its dependants.",
            summary="Adds headroom but leaves the cause in place. Requires rolling restarts of dependants.",
            steps=[_step(f"Raise {_name(res)} capacity 2x", True, "Reduce capacity to the previous size"), _step("Rolling restart of dependants"),
                   _step(f"Restart {_name(root)} workers"), _step("Observe connection ownership")],
            side=[("Rolling restarts add transient latency", 12)], pre=[(f"Headroom exists for 2x {_name(res)} capacity (e.g. database max_connections)", False)],
            base_risk=30, est=12, reversibility="partial", rollback=True, rollback_note="Capacity can be reduced; connection resets cannot be undone."))
        out.append(dict(
            kind="isolate_and_failover", target=root, params={"resource": res}, name=f"Isolate {_name(root)} and fail over reads to a replica",
            action=f"Suspend {_name(root)} and route reads to the replica.",
            summary="Contains the blast radius quickly but introduces replication-lag risk and cannot be rolled back cleanly.",
            steps=[_step(f"Suspend {_name(root)}", True, f"Resume {_name(root)}"), _step("Promote read routing to the replica"), _step("Validate replication lag"), _step("Re-enable writes")],
            side=[("Stale reads raise oversell risk for low-stock items", 25), (f"{_name(root)} stops processing while suspended", 10)],
            pre=[("Replication lag is measured and under 5 s", False)], base_risk=45, est=18, reversibility="partial", rollback=False,
            rollback_note="Failing back requires a maintenance window."))
    if ctx.get("fault_kind") == "external":
        out.append(dict(
            kind="enable_secondary_route", target=root, params={}, name=f"Route {_name(root)} traffic to the secondary provider",
            action=f"Enable the secondary route for {_name(root)}.", summary="Moves authorisations to a healthy provider route; reversible by switching routing back.",
            steps=[_step("Health-check the secondary route"), _step("Shift 10% of traffic", True, "Shift traffic back to the primary route"), _step("Shift remaining traffic"), _step("Verify authorisation success rate")],
            side=[("Higher per-transaction fees on the secondary provider", 5)], pre=[("Secondary provider route is configured and healthy", False)],
            base_risk=15, est=5, reversibility="full", rollback=True, rollback_note="Switch routing back to the primary provider."))
    if ctx.get("mechanism") == "regression":
        out.append(dict(
            kind="restart_service", target=root, params={}, name=f"Restart {_name(root)} pods",
            action=f"Restart all {_name(root)} pods.", summary="Clears transient state. The faulty release stays deployed, so errors return.",
            steps=[_step(f"Restart all {_name(root)} pods", True)], side=[("In-flight requests are dropped", 20)], pre=[],
            base_risk=25, est=4, reversibility="none", rollback=False, rollback_note="Dropped in-flight requests cannot be restored."))
        out.append(dict(
            kind="scale_service", target=root, params={"factor": 2.0}, name=f"Scale out {_name(root)}",
            action=f"Double the replicas of {_name(root)}.", summary="Adds capacity. A code defect is not a capacity problem, so little is expected to change.",
            steps=[_step(f"Scale {_name(root)} to 2x replicas", True, f"Scale {_name(root)} back")], side=[("Higher run cost while scaled out", 3)], pre=[],
            base_risk=15, est=5, reversibility="full", rollback=True, rollback_note="Scale back to the previous replica count."))
    # Symptom treatment on the path between the cause and the alert: the consumer nearest the alert.
    path = g.best_path(root, alert)
    consumers = [n for n in path[1:] if SERVICES[n]["role"] == "service"]
    if consumers:
        victim = consumers[-2] if len(consumers) > 1 and ctx.get("mechanism") == "resource_exhaustion" else consumers[-1]
        out.append(dict(
            kind="restart_service", target=victim, params={}, name=f"Restart {_name(victim)} pods",
            action=f"Restart all {_name(victim)} pods to release connections / clear errors.",
            summary="Treats the symptom. The cause keeps affecting the service within minutes, and in-flight work is dropped.",
            steps=[_step(f"Restart all {_name(victim)} pods", True)], side=[("In-flight requests are dropped", 25)], pre=[],
            base_risk=25, est=4, reversibility="none", rollback=False, rollback_note="Dropped in-flight requests cannot be restored."))
    out.append(dict(
        kind="shed_load", target=alert, params={"percent": 35}, name=f"Shed 35% of {_name(alert)} traffic",
        action=f"Rate-limit {_name(alert)} to reject 35% of requests.", summary="Protects the remaining traffic but does not fix the cause; some customers are turned away.",
        steps=[_step(f"Apply a 35% rate limit to {_name(alert)}", True, "Remove the rate limit")], side=[("Part of checkout traffic is rejected", 30)], pre=[],
        base_risk=20, est=2, reversibility="full", rollback=True, rollback_note="Remove the rate limit."))
    # de-duplicate on (kind, target) and give stable ids
    seen: set[str] = set()
    uniq = []
    for c in out:
        c["id"] = f"{c['kind'].replace('_', '-')}-{c['target']}"
        if c["id"] not in seen:
            seen.add(c["id"])
            uniq.append(c)
    return uniq


def action_spec(c: dict) -> dict:
    """The part of a candidate that is executed: this is what an approval is bound to."""
    return {"id": c["id"], "kind": c["kind"], "target": c["target"], "params": c["params"],
            "steps": [s["label"] for s in c["steps"]], "effectSteps": [i for i, s in enumerate(c["steps"]) if s["effect"]]}


def action_hash(incident_id: str, c: dict) -> str:
    return sha256({"incident": incident_id, "action": action_spec(c), "rollback": c["rollback_note"]})
