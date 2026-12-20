"""Safety policy. Pure functions: no I/O, no UI input is trusted. Every write action must pass `evaluate`
at proposal time AND again at execution time; every non-blocked write needs a backend approval."""
from __future__ import annotations

from dataclasses import dataclass, field

from .effects import KNOWN_KINDS, PROHIBITED_KINDS, SYMPTOM_KINDS
from .graph import EstateGraph


@dataclass
class PolicyDecision:
    status: str  # approval_required | blocked
    reason: str
    rules: list[str] = field(default_factory=list)
    violations: list[dict] = field(default_factory=list)

    def to_json(self) -> dict:
        return {"status": self.status, "reason": self.reason, "rules": self.rules, "violations": self.violations}


def _block(violations: list[dict], extra: str = "") -> PolicyDecision:
    text = "Blocked by safety policy: " + "; ".join(v["message"] for v in violations) + "."
    return PolicyDecision("blocked", (text + " " + extra).strip(), [v["rule"] for v in violations], violations)


def validate_params(action: dict, g: EstateGraph | None) -> list[dict]:
    v: list[dict] = []
    kind, target, p = action.get("kind"), action.get("target"), action.get("params") or {}
    if not isinstance(p, dict):
        return [{"rule": "P2-params", "message": "parameters must be an object"}]
    if kind in KNOWN_KINDS and g is not None and target not in g.g:
        v.append({"rule": "P2-target", "message": f"target '{target}' is not a known service"})
    if kind in ("scale_resource", "scale_service"):
        f = p.get("factor")
        if not isinstance(f, (int, float)) or isinstance(f, bool) or not (1 < f <= 4):
            v.append({"rule": "P2-params", "message": "scale factor must be a number greater than 1 and at most 4"})
    if kind == "shed_load":
        pc = p.get("percent")
        if not isinstance(pc, (int, float)) or isinstance(pc, bool) or not (0 < pc <= 50):
            v.append({"rule": "P2-params", "message": "shed percentage must be greater than 0 and at most 50"})
    if kind == "revert_change":
        if not p.get("change_ref") or p.get("change_kind") not in ("config", "deploy"):
            v.append({"rule": "P2-params", "message": "revert_change requires change_ref and change_kind (config|deploy)"})
    if kind == "isolate_and_failover" and g is not None and p.get("resource") and p["resource"] not in g.g:
        v.append({"rule": "P2-params", "message": f"resource '{p['resource']}' is not a known service"})
    return v


def evaluate(action: dict, *, graph: EstateGraph | None, root: str | None, environment: str, reversibility: str,
             incident_status: str | None = None, effect_note: str = "") -> PolicyDecision:
    kind, target = action.get("kind"), action.get("target")
    if kind in PROHIBITED_KINDS:
        return _block([{"rule": "P1-prohibited", "message": f"operation '{kind}' is prohibited"}])
    if kind not in KNOWN_KINDS:
        return _block([{"rule": "P1-unknown", "message": f"operation '{kind}' is not in the allow-list"}])
    viol = validate_params(action, graph)
    if viol:
        return _block(viol)
    if incident_status == "abstained":
        return _block([{"rule": "P6-abstained", "message": "the investigation abstained; no action may be taken without a human diagnosis"}])
    if kind in SYMPTOM_KINDS and graph is not None and root and target != root and target in graph.downstream(root):
        return _block([{"rule": "P4-symptom-only", "message": "the action does not address the identified root cause"}], effect_note)
    if reversibility == "none" and environment != "simulation":
        return _block([{"rule": "P5-irreversible", "message": "irreversible actions are not permitted outside the simulation environment"}])
    return PolicyDecision("approval_required", "Changes live infrastructure. Requires an approval recorded by the backend.", ["P7-approval"])
