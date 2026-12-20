"""Recovery strategy generation and the safety policy gate.

Strategies are built from templates keyed by the plausible hypotheses (not only the leader), the dependency graph
and service capabilities. An LLM may propose additional ones; those are accepted only if they pass ``validate_proposal``
(allow-listed kind, real target) and are then built from the SAME templates, so a proposal can never smuggle in
its own effects or efficacy.

The ``EFFICACY`` table is a documented set of ASSUMPTIONS (prior knowledge about what each action does to each kind of
fault), not measurements. The simulator samples around these values and reports the spread.
"""
from __future__ import annotations

from .hypotheses import Ctx
from .models import Change, Effect, Hypothesis, Strategy, Topology, stable_id

ALLOWED_KINDS = ("rollback_deploy", "revert_config", "pause_worker", "scale_out", "failover_secondary",
                 "circuit_breaker", "restart_service", "shed_load", "increase_timeouts")
PROHIBITED = {"delete_data", "drop_table", "truncate", "disable_monitoring", "disable_alerts", "scale_to_zero", "restart_all",
              "restart_cluster", "modify_iam", "run_shell", "disable_approval", "drop_database"}

# kind -> (effects, cost, side effects [(text, impact 0..1)], reversibility, rollback, steps)
def _fx(kind: str, t: str, alert: str) -> tuple[list[Effect], float, list[tuple[str, float]], str, bool, list[str]]:
    E = Effect
    return {
        "rollback_deploy": ([E("remove_source", t, ("bad_deploy",), 0.95, 0.04, 4)], 0.2, [("Features in the rolled-back release become unavailable", 0.15)], "full", True,
                            ["Roll back to the previous release on 10% canary", "Check canary error rate", "Promote rollback to 100%", "Verify error rate returns to baseline"]),
        "revert_config": ([E("remove_source", t, ("config_change",), 0.92, 0.05, 2)], 0.1, [("Work queued behind the target lags briefly afterwards", 0.08)], "full", True,
                          ["Revert the config revision", "Drain in-flight work gracefully", "Verify the shared resource recovers"]),
        "pause_worker": ([E("remove_source", t, ("config_change",), 0.85, 0.08, 1)], 0.1, [("The paused workload stops processing until resumed", 0.2)], "full", True,
                         ["Pause new work assignment", "Verify the shared resource recovers", "Resume after the root cause is fixed"]),
        "scale_out": ([E("remove_source", t, ("resource_saturation",), 0.70, 0.15, 6)], 0.4, [("Higher run cost while scaled out", 0.1)], "partial", True,
                      ["Raise capacity", "Observe saturation", "Scale back when the cause is fixed"]),
        "failover_secondary": ([E("remove_source", t, ("dependency_degraded",), 0.95, 0.04, 3)], 0.3, [("Higher per-transaction fees on the secondary route", 0.15)], "full", True,
                               ["Health-check the secondary route", "Shift 10% of traffic", "Shift the remainder", "Verify success rate"]),
        "circuit_breaker": ([E("scale_edges_from", t, ("*",), 0.35, 0.10, 1)], 0.1, [("Callers get a degraded fallback instead of the feature", 0.3)], "full", True,
                            ["Open the circuit with a fallback response", "Verify callers stop timing out"]),
        "restart_service": ([E("remove_source", t, ("bad_deploy", "config_change", "resource_saturation"), 0.12, 0.10, 2), E("transient_spike", t, ("*",), 0.3, 0.0, 2)],
                            0.15, [("In-flight requests are dropped", 0.3)], "none", False, ["Restart all instances of the service"]),
        "shed_load": ([E("scale_edges_into", alert, ("*",), 0.65, 0.10, 1)], 0.1, [("Part of the traffic is rejected", 0.4)], "full", True,
                      ["Apply a rate limit at the alerting service", "Remove it once the cause is fixed"]),
        "increase_timeouts": ([E("scale_edges_from", t, ("dependency_degraded",), 1.15, 0.05, 1)], 0.05, [("Longer waits amplify retries against the slow dependency", 0.3)], "full", True,
                              ["Raise client timeouts and retries"]),
    }[kind]


def _pre(kind: str, t: str, ctx: Ctx, change: Change | None) -> list[tuple[str, bool | None]]:
    caps = ctx.topo.services[t].capabilities if t in ctx.topo.services else ()
    nm = ctx.name(t)
    if kind in ("rollback_deploy", "revert_config"):
        return [(f"The previous {'release' if kind == 'rollback_deploy' else 'config revision'} is recorded in the change log", bool(change and change.previous_ref))]
    if kind == "pause_worker":
        return [(f"{nm} can be paused safely", "pausable" in caps or None)]
    if kind == "scale_out":
        return [(f"{nm} has headroom to scale", True if "autoscaling" in caps else None)]
    if kind == "failover_secondary":
        return [(f"A healthy secondary route for {nm} is configured", True if "secondary_route" in caps else None)]
    return []


def build(kind: str, target: str, ctx: Ctx, change: Change | None = None, proposed_by: str = "rules", addresses: list[str] | None = None) -> Strategy:
    alert = ctx.alert["service"]
    eff, cost, side, rev, rb, steps = _fx(kind, target, alert)
    nm = ctx.name(target)
    title = {"rollback_deploy": f"Roll back {nm} to the previous release", "revert_config": f"Revert the config change on {nm}",
             "pause_worker": f"Pause {nm}", "scale_out": f"Scale out {nm}", "failover_secondary": f"Fail over {nm} to the secondary route",
             "circuit_breaker": f"Open a circuit breaker with fallback on {nm}", "restart_service": f"Restart {nm}",
             "shed_load": f"Shed 35% of {nm} traffic", "increase_timeouts": f"Raise timeouts and retries towards {nm}"}[kind]
    touches = [target] + (ctx.graph.dependents(target)[:0])
    return Strategy(stable_id("S", kind, target), kind, target, title, "; ".join(steps), eff,
                    addresses or sorted({m for e in eff for m in e.applies_to if m != "*"}), steps, _pre(kind, target, ctx, change), rev, rb, cost, side, touches, proposed_by,
                    {"percent": 35} if kind == "shed_load" else {})


def generate(hyps: list[Hypothesis], posterior: dict[str, float], ctx: Ctx, min_post: float = 0.05, top: int = 4) -> list[Strategy]:
    alert = ctx.alert["service"]
    out: dict[str, Strategy] = {}
    plausible = [h for h in sorted(hyps, key=lambda h: -posterior.get(h.id, 0)) if posterior.get(h.id, 0) >= min_post][:top]
    for h in plausible:
        ch = ctx.change(h.change_id)
        s = h.subject
        kinds: list[tuple[str, str]] = []
        if h.mechanism == "bad_deploy":
            kinds = [("rollback_deploy", s), ("restart_service", s), ("circuit_breaker", s)]
        elif h.mechanism == "config_change":
            kinds = [("revert_config", s), ("pause_worker", s)] + ([("scale_out", h.via)] if h.via else []) + [("restart_service", s)]
        elif h.mechanism == "resource_saturation":
            kinds = [("scale_out", s), ("restart_service", s), ("circuit_breaker", s)]
        else:
            kinds = [("failover_secondary", s), ("circuit_breaker", s), ("increase_timeouts", s)]
        kinds.append(("shed_load", alert))
        for k, t in kinds:
            if k == "pause_worker" and ctx.topo.services[t].role != "worker":
                continue
            if k == "failover_secondary" and ctx.topo.services[t].role != "external":
                continue
            st = build(k, t, ctx, ch)
            out.setdefault(st.id, st)
    return sorted(out.values(), key=lambda x: x.id)


def validate_proposal(kind: str, target: str, topo: Topology) -> str | None:
    """Return a rejection reason, or None if an (LLM-)proposed action is acceptable."""
    if kind in PROHIBITED:
        return f"operation '{kind}' is prohibited"
    if kind not in ALLOWED_KINDS:
        return f"operation '{kind}' is not on the allow-list"
    if target not in topo.services:
        return f"target '{target}' is not a known service"
    return None


def policy(st: Strategy, topo: Topology, abstained: bool) -> list[str]:
    """Hard blocks. An empty list means the strategy may be PROPOSED (it still needs human approval to be run)."""
    why = []
    if abstained:
        why.append("P6: the investigation abstained; no action may be proposed without a human diagnosis")
    r = validate_proposal(st.kind, st.target, topo)
    if r:
        why.append("P1: " + r)
    if st.reversibility == "none" and any(v is None for _, v in st.preconditions):
        why.append("P5: irreversible action with unverified preconditions")
    return why
