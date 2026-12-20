"""Root-cause evaluation against the evidence DB's ground truth. THE ONLY module allowed to read ``ground_truth``."""
from __future__ import annotations

import argparse
import json
from pathlib import Path

from . import DatasetError
from .analysis import analyze_dataset_incident
from .config import dataset_path
from .repository import EvaluationRepository, TelemetryRepository
from .validation import validate


MECHANISM_COMPAT: dict[str, set[str]] = {
    "resource_saturation_batch_job": {"resource_saturation"},
    "resource_saturation": {"resource_saturation"},
    "bad_deployment": {"bad_deploy"},
    "config_change": {"config_change"},
    "external_dependency_failure": {"dependency_degraded"},
    "planned_maintenance_transient": set(),
    "ambiguous_evidence": set(),
}

DISCLAIMER = ("8 fixed synthetic incidents from one author, one run each. This is a behavioural check of the integration, NOT a statistically "
              "meaningful measure of accuracy, and must not be quoted as one.")


def expected_outcome(t: dict) -> str:
    if t["should_abstain"]:
        return "abstain"
    if str(t["correct_fix"]).startswith("no_action"):
        return "no_action"
    return "act"


def validate_truth(ev: EvaluationRepository) -> list[dict]:
    issues, inc, svc = [], ev.incident_ids(), ev.service_ids()
    rows = ev.ground_truth()
    seen: dict[str, int] = {}
    for t in rows:
        seen[t["incident_id"]] = seen.get(t["incident_id"], 0) + 1
        if t["incident_id"] not in inc:
            issues.append(dict(severity="error", code="TRUTH_UNKNOWN_INCIDENT", incident=t["incident_id"], message="ground_truth references an unknown incident."))
        if t["root_cause_service"] not in svc:
            ok = t["root_cause_service"] == "unknown" and t["should_abstain"]
            issues.append(dict(severity="info" if ok else "error", code="TRUTH_ROOT_NOT_A_SERVICE", incident=t["incident_id"],
                               message=f"root_cause_service '{t['root_cause_service']}' is not in services" + (" (accepted: an abstain case)." if ok else ".")))
        if t["secondary_root_cause"] and t["secondary_root_cause"] not in svc:
            issues.append(dict(severity="error", code="TRUTH_SECONDARY_NOT_A_SERVICE", incident=t["incident_id"], message=f"secondary '{t['secondary_root_cause']}' is not a service."))
        if t["root_cause_type"] not in MECHANISM_COMPAT:
            issues.append(dict(severity="warning", code="TRUTH_TYPE_UNMAPPED", incident=t["incident_id"], message=f"root_cause_type '{t['root_cause_type']}' has no mechanism mapping; mechanism is not scored."))
    for i in inc:
        if seen.get(i, 0) != 1:
            issues.append(dict(severity="error", code="TRUTH_ROWS_PER_INCIDENT", incident=i, message=f"{seen.get(i, 0)} ground_truth rows (expected exactly 1)."))
    return issues


def evaluate_incident(tel: TelemetryRepository, t: dict) -> dict:
    iid = t["incident_id"]
    rep = analyze_dataset_incident(tel, iid)
    d = rep["decision"]
    hyps = rep["hypotheses"]
    lead = next((h for h in hyps if h["id"] == d["leaderId"]), None)
    exp = expected_outcome(t)
    row = dict(incident=iid, expectedOutcome=exp, expectedBand=t["expected_confidence"], engineAction=d["action"], engineConfidence=round(d["confidence"], 2),
               leader=dict(subject=lead["subject"], mechanism=lead["mechanism"]) if lead else None,
               truth=dict(rootService=t["root_cause_service"], rootType=t["root_cause_type"], secondary=t["secondary_root_cause"]))

    if exp == "act":
        compat = MECHANISM_COMPAT.get(t["root_cause_type"])
        row["primary"] = dict(subjectMatch=bool(lead and lead["subject"] == t["root_cause_service"]),
                              mechanismMatch=(bool(lead and lead["mechanism"] in compat) if compat else None))
    else:
        row["primary"] = None

    row["secondary"] = (dict(considered=any(h["subject"] == t["secondary_root_cause"] for h in hyps),
                             isLeader=bool(lead and lead["subject"] == t["secondary_root_cause"])) if t["secondary_root_cause"] else None)

    proceeded = d["action"] == "proceed"
    if exp == "act":
        if proceeded:
            row["decision"] = "correct_proceed" if (row["primary"]["subjectMatch"] and row["primary"]["mechanismMatch"] is not False) else "wrong_proceed"
        else:
            row["decision"] = "conservative_abstain"
    else:
        row["decision"] = "wrong_proceed" if proceeded else ("correct_abstain" if exp == "abstain" else "valid_no_action_abstain")
    return row


def summarise(rows: list[dict]) -> dict:
    c = lambda k: sum(1 for r in rows if r["decision"] == k)
    act = [r for r in rows if r["expectedOutcome"] == "act"]
    return dict(incidents=len(rows), correctProceed=c("correct_proceed"), wrongProceed=c("wrong_proceed"), conservativeAbstain=c("conservative_abstain"),
                correctAbstain=c("correct_abstain"), validNoActionAbstain=c("valid_no_action_abstain"),
                primarySubjectMatchOnActIncidents=f"{sum(1 for r in act if r['primary']['subjectMatch'])}/{len(act)}",
                primaryMechanismMatchOnActIncidents=f"{sum(1 for r in act if r['primary']['mechanismMatch'])}/{sum(1 for r in act if r['primary']['mechanismMatch'] is not None)}",
                secondaryConsidered=[dict(incident=r["incident"], **r["secondary"]) for r in rows if r["secondary"]], disclaimer=DISCLAIMER)


def run(db: str | Path | None = None) -> dict:
    path = Path(db).resolve() if db else dataset_path()
    with TelemetryRepository(path) as tel:
        v = validate(tel)
        if not v["ok"]:
            raise DatasetError("Evidence database failed validation; evaluation refused: " + ", ".join(sorted({i["code"] for i in v["issues"] if i["severity"] == "error"})), 422, "dataset_invalid")
        with EvaluationRepository(path) as ev:
            truth_issues = validate_truth(ev)
            if any(i["severity"] == "error" for i in truth_issues):
                raise DatasetError("ground_truth failed validation: " + "; ".join(i["code"] for i in truth_issues if i["severity"] == "error"), 422, "truth_invalid")
            truth = ev.ground_truth()
        rows = [evaluate_incident(tel, t) for t in truth]
        return dict(disclaimer=DISCLAIMER, source=dict(file=path.name, sha256=tel.sha256()), truthValidation=truth_issues, rows=rows, summary=summarise(rows))


def markdown(res: dict) -> str:
    s = res["summary"]
    o = ["# Evidence-database evaluation (synthetic, n=8)", "", f"> **{DISCLAIMER}**", "",
         f"Source: `{res['source']['file']}` sha256 `{res['source']['sha256'][:16]}...`. Generated by `python -m datasets.evaluate`.", "",
         "Scoring rules: primary and secondary causes are scored separately; abstention is valid where the right outcome is to abstain or take no action; "
         "an abstention where an action was expected is reported as *conservative abstain* (not wrong, not a success); confidence bands are shown, not scored.", "",
         "| Incident | Expected | Engine | Conf. | Expected band | Leader | Truth | Primary subject / mechanism | Secondary | Decision |", "|---|---|---|---|---|---|---|---|---|---|"]
    for r in res["rows"]:
        p = r["primary"]
        prim = "n/a" if p is None else f"{'yes' if p['subjectMatch'] else 'no'} / {'n/a' if p['mechanismMatch'] is None else ('yes' if p['mechanismMatch'] else 'no')}"
        sec = "n/a" if r["secondary"] is None else f"considered={'yes' if r['secondary']['considered'] else 'no'}, leader={'yes' if r['secondary']['isLeader'] else 'no'}"
        ld = f"{r['leader']['subject']} ({r['leader']['mechanism']})" if r["leader"] else "-"
        o.append(f"| {r['incident']} | {r['expectedOutcome']} | {r['engineAction']} | {r['engineConfidence']} | {r['expectedBand']} | {ld} | {r['truth']['rootService']} ({r['truth']['rootType']}) | {prim} | {sec} | {r['decision']} |")
    o += ["", "## Counts", "", f"- Correct proceed: {s['correctProceed']}", f"- Wrong proceed: {s['wrongProceed']}", f"- Conservative abstain (action expected, engine abstained): {s['conservativeAbstain']}",
          f"- Correct abstain: {s['correctAbstain']}", f"- Valid no-action abstain: {s['validNoActionAbstain']}",
          f"- Primary subject match on incidents where an action was expected: {s['primarySubjectMatchOnActIncidents']}",
          f"- Primary mechanism match (where the engine has a comparable mechanism): {s['primaryMechanismMatchOnActIncidents']}", "",
          "These counts describe this one run on these eight cases. They are not an accuracy estimate."]
    return "\n".join(o) + "\n"


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--db", default=None)
    ap.add_argument("--out", default=str(Path(__file__).parent))
    a = ap.parse_args()
    res = run(a.db)
    out = Path(a.out)
    (out / "EVALUATION.md").write_text(markdown(res), encoding="utf-8")
    (out / "evaluation.json").write_text(json.dumps(res, indent=1), encoding="utf-8")
    print(markdown(res))


if __name__ == "__main__":
    main()
