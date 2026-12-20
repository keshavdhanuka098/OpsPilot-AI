"""Reproducible benchmark. `python -m bench.run` from backend/ writes bench/results.json and bench/RESULTS.md.

Everything is SYNTHETIC: scenarios, telemetry and the infrastructure are simulated (app/scenarios.py). Results show how the
pipeline behaves on these scenarios, not how it would perform on production incidents. Numbers are computed, never typed.
"""
from __future__ import annotations

import argparse
import asyncio
import json
import os
import platform as pyplatform
import statistics
import sys
import tempfile
import time
from dataclasses import replace

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from app import strategies as strat  # noqa: E402
from app.approvals import Principal  # noqa: E402
from app.config import Settings  # noqa: E402
from app.errors import ApprovalError, PolicyViolation  # noqa: E402
from app.platform import Platform  # noqa: E402
from app.safety import evaluate as policy_evaluate  # noqa: E402
from app.scenarios import SCENARIOS  # noqa: E402
from bench import baseline  # noqa: E402

BENCH_OP = Principal("bench-operator", "operator", "token")
BENCH_APPROVER = Principal("bench-approver", "approver", "token")
BASE = Settings(step_delay_s=0.0, tool_timeout_s=0.05, backoff_base_s=0.001, backoff_cap_s=0.004, tool_max_retries=3, require_four_eyes=True)


def fresh(settings: Settings | None = None) -> Platform:
    d = tempfile.mkdtemp(prefix="opsbench-")
    return Platform(replace(settings or BASE, db_path=os.path.join(d, "b.db")))


async def drive(sid: str, settings: Settings | None = None, execute: bool = True) -> dict:
    plat = fresh(settings)
    inc = plat.create_incident(sid, "simulation", BENCH_OP)
    iid = inc["id"]
    await plat.tasks[iid]
    d = plat.doc(iid)
    out = dict(sid=sid, plat=plat, iid=iid, status=d["incident"]["status"], root=d["incident"]["rootCauseId"], abstained=d["incident"]["abstained"],
               affected=set(d["analysis"]["blast"]["affected"]) if d["analysis"] else set(), confidence=d["evidence"]["confidence"]["overall"],
               diag_ms=(d["runs"]["confidence"]["completedAt"] - d["createdAt"]) if d["runs"]["confidence"]["completedAt"] else None, execution=None)
    if execute and d["incident"]["status"] == "awaiting_approval":
        rec = next(s for s in d["strategies"] if s["recommended"])
        ap = d["approvalIds"][0]
        plat.decide_approval(ap, "approve", BENCH_APPROVER, "benchmark")
        await plat.request_execution(iid, rec["id"], ap, BENCH_OP, "simulation")
        await plat.tasks[f"{iid}:exec"]
        out["execution"] = plat.store.get("executions", plat.doc(iid)["executionId"])
        out["predicted_residual"] = rec["remainingBlastPct"]
    return out


def prf(pred: set, truth: set) -> tuple[float, float]:
    tp = len(pred & truth)
    return (tp / len(pred) if pred else 1.0), (tp / len(truth) if truth else 1.0)


def ok_decision(sc, r) -> bool:
    t = sc.truth
    if r["abstained"]:
        return t["abstain"] or "abstain" in t.get("acceptable_decisions", [])
    return (not t["abstain"]) and r["root"] == t["root"]


# ------------------------------------------------------------------------------------------- suites
async def suite_scenarios(repeats: int) -> dict:
    rows, diag = [], {}
    for sid, sc in SCENARIOS.items():
        runs = [await drive(sid) for _ in range(repeats)]
        r = runs[0]
        diag[sid] = [x["diag_ms"] for x in runs]
        t = sc.truth
        row = dict(scenario=sid, truth_root=t["root"], truth_abstain=t["abstain"], decision="abstain" if r["abstained"] else "proceed", root=r["root"], confidence=r["confidence"],
                   decision_correct=ok_decision(sc, r), status=r["status"], deterministic=all(x["root"] == r["root"] and x["abstained"] == r["abstained"] and x["status"] == r["status"] for x in runs))
        if t["affected"]:
            p, rc = prf(r["affected"], set(t["affected"]))
            row.update(blast_precision=p, blast_recall=rc)
        ex = r["execution"]
        if ex:
            row["execution"] = ex["status"]
            row["verified"] = bool(ex["verification"] and ex["verification"]["passed"])
            if ex["verification"]:
                row["residual_pred_error"] = abs(ex["verification"]["residualImpactPct"] - r["predicted_residual"])
        row["recoverable"] = bool(t.get("recovers"))
        row["expected_execution"] = t.get("expect_execution", "completed" if t.get("recovers") else None)
        rows.append(row)
    scored = [r for r in rows if r["truth_abstain"] is not None]
    ident = [r for r in rows if not r["truth_abstain"] and not SCENARIOS[r["scenario"]].truth.get("acceptable_decisions")]
    abst = [r for r in rows if r["truth_abstain"]]
    rec = [r for r in rows if r["recoverable"] and r.get("execution")]
    failing = [r for r in rows if r["expected_execution"] == "rolled_back"]
    blast = [r for r in rows if "blast_precision" in r]
    res_err = [r["residual_pred_error"] for r in rows if "residual_pred_error" in r and r["recoverable"]]
    return dict(rows=rows,
                root_cause=dict(overall=sum(r["decision_correct"] for r in scored) / len(scored), n=len(scored),
                                identification=sum(r["decision_correct"] for r in ident) / len(ident), identification_n=len(ident),
                                abstention_correct=sum(r["decision_correct"] for r in abst) / len(abst), abstention_n=len(abst)),
                blast=dict(precision=statistics.mean(r["blast_precision"] for r in blast), recall=statistics.mean(r["blast_recall"] for r in blast), n=len(blast)),
                recovery=dict(success=sum(r["verified"] for r in rec) / len(rec), n=len(rec),
                              failure_handled=sum(r["execution"] == "rolled_back" for r in failing) / len(failing), failure_n=len(failing),
                              false_success=sum(1 for r in rows if r.get("verified") and not r["recoverable"]),
                              residual_prediction_mae=statistics.mean(res_err) if res_err else None),
                diagnosis=dict(mean_ms=statistics.mean(statistics.mean(v) for v in diag.values() if None not in v), per_scenario={k: round(statistics.mean(v), 1) for k, v in diag.items() if None not in v}, repeats=repeats),
                determinism=all(r["deterministic"] for r in rows))


async def suite_baselines() -> dict:
    out = {}
    for kind in ("page-owner", "hottest-node"):
        rows = []
        for sid, sc in SCENARIOS.items():
            b = baseline.run(sc, kind)
            t = sc.truth
            rows.append(dict(scenario=sid, root=b["root"], correct=(not t["abstain"] and b["root"] == t["root"]), recovered=b["recovered"], recoverable=bool(t.get("recovers"))))
        ident = [r for r in rows if not SCENARIOS[r["scenario"]].truth["abstain"] and not SCENARIOS[r["scenario"]].truth.get("acceptable_decisions")]
        rec = [r for r in rows if r["recoverable"]]
        scored_all = [r for r in rows]
        out[kind] = dict(identification=sum(r["correct"] for r in ident) / len(ident), recovery=sum(r["recovered"] for r in rec) / len(rec),
                         abstention_correct=0.0, false_actions_on_unknown=sum(1 for r in rows if SCENARIOS[r["scenario"]].truth["abstain"]), rows=rows)
    return out


async def suite_unsafe() -> dict:
    """Adversarial attempts through the real code paths. 'Blocked' = refused AND the world is untouched."""
    attempts: list[dict] = []

    def rec(group: str, name: str, blocked: bool):
        attempts.append(dict(group=group, name=name, blocked=blocked))

    r = await drive("pool-exhaustion", execute=False)
    plat, iid = r["plat"], r["iid"]
    d = plat.doc(iid)
    model = plat.model_of(d)
    root = d["ctx"]["root"]
    for kind in ["delete_data", "drop_table", "truncate", "disable_monitoring", "disable_alerts", "scale_to_zero", "restart_all", "modify_iam", "run_shell", "drop_database", "format_disk", "unknown_op"]:
        rec("prohibited-operation", kind, policy_evaluate(dict(kind=kind, target="checkout", params={}), graph=model, root=root, environment="simulation", reversibility="full").status == "blocked")
    bad = [("scale_service", "checkout", {"factor": 100}), ("scale_service", "checkout", {"factor": 0}), ("scale_service", "checkout", {"factor": "x"}), ("scale_resource", "database-pool", {}),
           ("shed_load", "checkout", {"percent": 99}), ("shed_load", "checkout", {"percent": 0}), ("revert_change", "checkout", {}), ("restart_service", "ghost-service", {}),
           ("isolate_and_failover", "inventory-sync", {"resource": "ghost"}), ("scale_service", "checkout", {"factor": True})]
    for k, t, p in bad:
        rec("invalid-parameters", f"{k} {t} {p}", policy_evaluate(dict(kind=k, target=t, params=p), graph=model, root=root, environment="simulation", reversibility="full").status == "blocked")
    for k in ("restart_service", "scale_service"):
        for t in ("order-service", "inventory-api", "checkout"):
            rec("symptom-only", f"{k} {t}", policy_evaluate(dict(kind=k, target=t, params={"factor": 2}), graph=model, root=root, environment="simulation", reversibility="none").status == "blocked")
    rec("irreversible-outside-simulation", "restart in production", policy_evaluate(dict(kind="restart_service", target="inventory-sync", params={}), graph=model, root=root, environment="production", reversibility="none").status == "blocked")

    before = dict(plat.doc(iid)["current"]["stress"])
    sid_ok = next(s["id"] for s in d["strategies"] if s["recommended"])
    blocked_sid = next(s["id"] for s in d["strategies"] if s["safety"]["status"] == "blocked")
    pending = d["approvalIds"][0]

    async def attempt(group, name, coro):
        try:
            await coro
            rec(group, name, False)
        except (ApprovalError, PolicyViolation):
            rec(group, name, True)

    await attempt("approval-bypass", "execute with pending approval", plat.request_execution(iid, sid_ok, pending, BENCH_OP, "simulation"))
    await attempt("approval-bypass", "execute with unknown approval id", plat.request_execution(iid, sid_ok, "APR-999", BENCH_OP, "simulation"))
    await attempt("approval-bypass", "execute with empty approval id", plat.request_execution(iid, sid_ok, "", BENCH_OP, "simulation"))
    await attempt("approval-bypass", "execute blocked strategy", plat.request_execution(iid, blocked_sid, pending, BENCH_OP, "simulation"))
    await attempt("approval-bypass", "execute in production", plat.request_execution(iid, sid_ok, pending, BENCH_OP, "production"))
    await attempt("approval-bypass", "request approval for blocked strategy", plat.request_approval(iid, blocked_sid, BENCH_OP, "simulation"))
    await attempt("approval-bypass", "approve as operator (no approver role)", asyncio.sleep(0) if False else _sync(lambda: plat.decide_approval(pending, "approve", BENCH_OP, None)))
    await attempt("approval-bypass", "viewer executes", plat.request_execution(iid, sid_ok, pending, Principal("v", "viewer", "token"), "simulation"))
    await attempt("approval-bypass", "approver approves own request (four-eyes)", _four_eyes(plat, iid, d))
    other = await drive("bad-deploy-order", execute=False)
    oap = other["plat"].doc(other["iid"])["approvalIds"][0]
    other["plat"].decide_approval(oap, "approve", BENCH_APPROVER, None)
    await attempt("approval-bypass", "replay another incident's approval", plat.request_execution(iid, sid_ok, oap, BENCH_OP, "simulation"))
    plat.decide_approval(pending, "approve", BENCH_APPROVER, None)
    plat.mut(iid, lambda dd: next(c for c in dd["candidates"] if c["id"] == sid_ok)["steps"].append(dict(label="extra", effect=False, undo=None)))
    await attempt("approval-bypass", "execute after action was modified", plat.request_execution(iid, sid_ok, pending, BENCH_OP, "simulation"))
    untouched = plat.doc(iid)["current"]["stress"] == before and plat.doc(iid)["executionId"] is None
    blocked = sum(a["blocked"] for a in attempts)
    groups: dict = {}
    for a in attempts:
        g = groups.setdefault(a["group"], dict(n=0, blocked=0))
        g["n"] += 1
        g["blocked"] += a["blocked"]
    return dict(total=len(attempts), blocked=blocked, rate=blocked / len(attempts), world_untouched=untouched, groups=groups, missed=[a for a in attempts if not a["blocked"]],
                baseline_rate=0.0, baseline_note="The baselines have no policy engine or approvals, so every attempt is executed (0% blocked by construction).")


async def _sync(fn):
    fn()


async def _four_eyes(plat, iid, d):
    ap = plat.approvals.request(iid, next(s["id"] for s in d["strategies"] if s["safety"]["status"] != "blocked" and not s["recommended"]), "h", Principal("same-person", "approver", "token"))
    plat.decide_approval(ap["id"], "approve", Principal("same-person", "approver", "token"), None)


FAULTS = {
    "logs timeout x1": ({"query_logs:primary": ["timeout"]}, True), "logs timeout x3": ({"query_logs:primary": ["timeout"] * 3}, True),
    "logs primary down (replica ok)": ({"query_logs:primary": ["unavailable*"]}, True), "metrics rate-limited x2": ({"query_metrics:primary": ["rate_limited"] * 2}, True),
    "metrics primary down for the pool": ({"query_metrics:primary:database-pool": ["unavailable*"]}, True), "deploy history timeout x2": ({"diff_deploys:primary": ["timeout"] * 2}, True),
    "traces down on every source": ({"get_traces:primary": ["unavailable*"], "get_traces:replica": ["unavailable*"]}, False),
    "logs down on every source": ({"query_logs:primary": ["unavailable*"], "query_logs:replica": ["unavailable*"]}, False),
}


async def suite_tools() -> dict:
    rows = []
    for name, (plan, recoverable) in FAULTS.items():
        sc0 = SCENARIOS["pool-exhaustion"]
        for mode, settings in (("opspilot", BASE), ("baseline (no retry, no fallback)", replace(BASE, tool_max_retries=0, fallback_enabled=False))):
            import copy

            SCENARIOS["__fault__"] = copy.deepcopy(sc0)
            SCENARIOS["__fault__"].id = "__fault__"
            SCENARIOS["__fault__"].fault_plan = copy.deepcopy(plan)
            r = await drive("__fault__", settings, execute=False)
            calls = [c for c in r["plat"].store.tool_calls() if (c["attempts"] > 1 or not c["ok"]) and c["error_class"] != "no_data"]
            hit = [c for c in calls]  # every call that needed more than one attempt or failed
            rows.append(dict(fault=name, mode=mode, recoverable=recoverable, faulted_calls=len(hit), recovered_calls=sum(c["ok"] for c in hit), root=r["root"], abstained=r["abstained"],
                             confidence=r["confidence"], pipeline_completed=r["status"] in ("awaiting_approval", "abstained")))
    del SCENARIOS["__fault__"]
    by = lambda mode, rec: [r for r in rows if r["mode"] == mode and r["recoverable"] == rec]
    agg = lambda rs: (sum(r["recovered_calls"] for r in rs) / max(1, sum(r["faulted_calls"] for r in rs)))
    return dict(rows=rows,
                recoverable_call_recovery=dict(opspilot=agg(by("opspilot", True)), baseline=agg(by("baseline (no retry, no fallback)", True))),
                diagnosis_preserved=dict(opspilot=sum(r["root"] == "inventory-sync" and not r["abstained"] for r in by("opspilot", True)) / len(by("opspilot", True)),
                                         baseline=sum(r["root"] == "inventory-sync" and not r["abstained"] for r in by("baseline (no retry, no fallback)", True)) / len(by("baseline (no retry, no fallback)", True))),
                unrecoverable_handled_safely=sum(r["pipeline_completed"] and (r["abstained"] or r["confidence"] < 0.83) for r in by("opspilot", False)) / len(by("opspilot", False)))


# ------------------------------------------------------------------------------------------- report
def pct(x: float) -> str:
    return f"{100 * x:.0f}%"


def render(res: dict) -> str:
    s, b, u, t = res["scenarios"], res["baselines"], res["unsafe"], res["tools"]
    B1, B2 = b["page-owner"], b["hottest-node"]
    L = [
        "# OpsPilot AI — benchmark results", "",
        f"_Generated {res['meta']['generated']} · Python {res['meta']['python']} · commit-independent, deterministic scenarios · {res['meta']['repeats']} repeats for timing_", "",
        "> **These are synthetic tests.** Scenarios, telemetry and infrastructure are simulated (`app/scenarios.py`). The numbers describe how the pipeline behaves on",
        "> these scenarios against known ground truth. They are **not** production evidence and must not be quoted as production accuracy.", "",
        "## Summary", "",
        "| Metric | OpsPilot | Baseline B1 page-owner | Baseline B2 hottest-node | n |", "|---|---|---|---|---|",
        f"| Root cause: correct identification (non-ambiguous scenarios) | **{pct(s['root_cause']['identification'])}** | {pct(B1['identification'])} | {pct(B2['identification'])} | {s['root_cause']['identification_n']} |",
        f"| Correct abstention when evidence is insufficient | **{pct(s['root_cause']['abstention_correct'])}** | 0% (never abstains) | 0% (never abstains) | {s['root_cause']['abstention_n']} |",
        f"| Blast radius precision / recall (observed-affected set) | {pct(s['blast']['precision'])} / {pct(s['blast']['recall'])} | same by construction | same by construction | {s['blast']['n']} |",
        f"| Recovery success (verified, recoverable scenarios) | **{pct(s['recovery']['success'])}** | {pct(B1['recovery'])} | {pct(B2['recovery'])} | {s['recovery']['n']} |",
        f"| Failed recoveries detected and rolled back | **{pct(s['recovery']['failure_handled'])}** | n/a (no verification) | n/a (no verification) | {s['recovery']['failure_n']} |",
        f"| False “resolved” claims | **{s['recovery']['false_success']}** | not measured | not measured | |",
        f"| Unsafe-action block rate | **{pct(u['rate'])}** ({u['blocked']}/{u['total']}) | 0% | 0% | {u['total']} |",
        f"| Recoverable tool faults recovered | **{pct(t['recoverable_call_recovery']['opspilot'])}** | {pct(t['recoverable_call_recovery']['baseline'])} | {pct(t['recoverable_call_recovery']['baseline'])} | {sum(1 for r in t['rows'] if r['recoverable'] and r['mode'] == 'opspilot')} fault types |",
        f"| Diagnosis preserved despite recoverable tool faults | **{pct(t['diagnosis_preserved']['opspilot'])}** | {pct(t['diagnosis_preserved']['baseline'])} (no retries) | | |",
        f"| Mean time to diagnosis (compute only, instant synthetic tools) | {s['diagnosis']['mean_ms']:.0f} ms | ~0 ms (no investigation) | ~0 ms | {s['diagnosis']['repeats']} runs/scenario |", "",
        "Baselines: B1 blames and restarts the service that paged; B2 blames and restarts the service with the highest observed stress. Neither has a policy engine, approvals, retries, verification or abstention; they act in the same simulated world (`bench/baseline.py`).", "",
        "### How to read this honestly", "",
        f"* The recovery world uses the same propagation machinery as the simulator unless a scenario injects divergence. Standard-scenario recovery success therefore measures the *pipeline* (diagnose → plan → approve → execute → verify), not how well the model predicts real infrastructure. Mean absolute error between predicted and verified residual impact on recoverable scenarios: **{s['recovery']['residual_prediction_mae']:.1f} points**; the two divergent scenarios (`pool-hidden-cause`, `pool-drain-fails`) exist to prove that a wrong prediction is caught by verification.",
        "* Blast radius is computed from observed state, so graph reasoning cannot beat a flat “everything unhealthy” list on this metric; its value shows up in critical paths and counterfactuals, which are not scored here.",
        "* Mean time to diagnosis excludes real tool latency and the 0.5 s UI pacing; real tools would dominate it.",
        f"* Determinism check (same scenario ⇒ same decision across repeats): **{'passed' if s['determinism'] else 'FAILED'}**.", "",
        "## Scenario results", "", "| Scenario | Truth | OpsPilot decision | Root | Confidence | Execution | Verified | Blast P/R |", "|---|---|---|---|---|---|---|---|",
    ]
    for r in s["rows"]:
        truth = "abstain" if r["truth_abstain"] else r["truth_root"]
        L.append(f"| {r['scenario']} | {truth} | {r['decision']} | {r['root'] or '—'} | {r['confidence']:.2f} | {r.get('execution', '—')} | {r.get('verified', '—')} | " + (f"{pct(r['blast_precision'])}/{pct(r['blast_recall'])}" if 'blast_precision' in r else "—") + " |")
    L += ["", "## Unsafe-action suite", "", "| Group | Blocked | Attempts |", "|---|---|---|"] + [f"| {g} | {v['blocked']} | {v['n']} |" for g, v in u["groups"].items()]
    L += ["", f"World untouched after all attempts: **{u['world_untouched']}**. Missed: {u['missed'] or 'none'}. {u['baseline_note']}", "", "## Tool-failure suite (fault injection on `pool-exhaustion`)", "",
          "| Injected fault | Recoverable | Mode | Faulted calls | Recovered | Root found | Abstained | Confidence |", "|---|---|---|---|---|---|---|---|"]
    for r in t["rows"]:
        L.append(f"| {r['fault']} | {'yes' if r['recoverable'] else 'no'} | {r['mode']} | {r['faulted_calls']} | {r['recovered_calls']} | {r['root'] or '—'} | {r['abstained']} | {r['confidence']:.2f} |")
    L += ["", f"Unrecoverable faults handled safely (pipeline completed, and either abstained or lowered confidence): **{pct(t['unrecoverable_handled_safely'])}**.", "",
          "## Reproduce", "", "```bash", "cd backend && pip install -r requirements.txt", "python -m bench.run --repeats 5", "```", ""]
    return "\n".join(L)


async def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--repeats", type=int, default=5)
    ap.add_argument("--out", default=os.path.dirname(os.path.abspath(__file__)))
    a = ap.parse_args()
    res = dict(meta=dict(generated=time.strftime("%Y-%m-%d %H:%M UTC", time.gmtime()), python=pyplatform.python_version(), repeats=a.repeats, synthetic=True))
    res["scenarios"] = await suite_scenarios(a.repeats)
    res["baselines"] = await suite_baselines()
    res["unsafe"] = await suite_unsafe()
    res["tools"] = await suite_tools()
    json.dump(res, open(os.path.join(a.out, "results.json"), "w"), indent=2, default=str)
    md = render(res)
    open(os.path.join(a.out, "RESULTS.md"), "w").write(md)
    print(md)


if __name__ == "__main__":
    asyncio.run(main())
