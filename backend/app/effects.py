"""Recovery action catalogue: what each action does to the graph model, what it costs, how it is undone.

`apply_effect` is shared by the simulator (on a snapshot) and the simulated world (on the 'real' state).
They differ only by `efficacy` overrides and injected step failures, never by code path.
"""
from __future__ import annotations

from .graph import EstateGraph

DEFAULT_EFFICACY = {"config": 0.92, "deploy": 0.95, "external": 0.80, "leak": 0.80, "load": 0.50}
SHED_FRACTION = 0.35

PROHIBITED_KINDS = {
    "delete_data", "drop_table", "truncate", "disable_monitoring", "disable_alerts", "scale_to_zero",
    "restart_all", "restart_cluster", "modify_iam", "run_shell", "disable_approval", "drop_database",
}
KNOWN_KINDS = {"revert_change", "scale_resource", "isolate_and_failover", "restart_service", "scale_service", "enable_secondary_route", "shed_load"}
SYMPTOM_KINDS = {"restart_service", "scale_service"}


def apply_effect(g: EstateGraph, action: dict, efficacy: dict | None = None) -> list[str]:
    """Mutate graph `g` (a snapshot!) with the steady-state effect of `action`. Returns human-readable notes."""
    eff = dict(DEFAULT_EFFICACY)
    eff.update({k: v for k, v in (efficacy or {}).items() if k in DEFAULT_EFFICACY or k in KNOWN_KINDS})
    kind, t, p = action["kind"], action["target"], action.get("params", {})
    nd = g.g.nodes[t]
    fk = nd.get("fault_kind", "unknown")
    notes: list[str] = []
    if kind == "revert_change":
        ck = p.get("change_kind", "config")
        e = eff.get("revert_change", eff.get(ck, 0.75))
        if fk == ck:
            g.scale_own(t, 1 - e)
            notes.append(f"Reverting the {ck} change removes {round(e * 100)}% of the fault on {nd['name']}.")
        else:
            notes.append(f"The attributed fault on {nd['name']} is not a {ck} change, so reverting it is not expected to help.")
    elif kind == "scale_resource":
        f = float(p.get("factor", 2.0))
        g.scale_gain_into(t, 1 / f)
        notes.append(f"Scaling {nd['name']} by {f}x gives headroom, so load from its providers transmits {round(100 / f)}% as strongly; the cause remains.")
    elif kind == "isolate_and_failover":
        res = p.get("resource")
        g.suspend(t)
        if res:
            g.scale_gain_into(res, 0.7)
        notes.append(f"Suspending {nd['name']} stops it driving load downstream; reads are routed to a replica.")
    elif kind == "restart_service":
        if fk == "leak":
            g.scale_own(t, 1 - eff["leak"])
            notes.append(f"Restarting {nd['name']} releases leaked state.")
        else:
            notes.append(f"Restarting {nd['name']} clears transient state only; the {('upstream ' if nd['own'] == 0 else '')}cause is untouched and pressure returns.")
    elif kind == "scale_service":
        if fk == "load":
            g.scale_own(t, 1 - eff["load"])
            notes.append(f"Scaling out {nd['name']} absorbs part of its load.")
        else:
            notes.append(f"Scaling out {nd['name']} does not address the attributed cause.")
    elif kind == "enable_secondary_route":
        if fk == "external":
            e = eff.get("enable_secondary_route", eff["external"])
            g.scale_own(t, 1 - e)
            notes.append(f"Routing around {nd['name']} sheds {round(e * 100)}% of the provider fault.")
        else:
            notes.append(f"{nd['name']} is not an external provider; no effect.")
    elif kind == "shed_load":
        g.scale_gain_into(t, 1 - SHED_FRACTION)
        g.scale_own(t, 1 - SHED_FRACTION)
        notes.append(f"Rejecting {round(SHED_FRACTION * 100)}% of traffic to {nd['name']} lowers its stress but not the cause.")
    else:
        raise ValueError(f"unknown action kind {kind}")
    g.propagate()
    return notes


def touched_services(g: EstateGraph, action: dict) -> list[str]:
    k, t, p = action["kind"], action["target"], action.get("params", {})
    if k == "scale_resource":
        return [t] + g.direct_dependents(t)  # rolling restarts of dependants
    if k == "isolate_and_failover":
        return [t] + ([p["resource"]] if p.get("resource") else [])
    return [t]
