"""Evaluation on SYNTHETIC incidents with hidden ground truth. Not production evidence.

    python -m intelligence.evaluate --seeds 20      # writes intelligence/EVALUATION.md and evaluation.json

Metrics
  root-cause accuracy       leader subject + mechanism equal the truth (scenarios that have a single true cause)
  correct abstention        truth says the evidence cannot support a diagnosis and the engine abstained
  wrong-action rate         the engine proceeded although truth says abstain, or proceeded on the wrong root
  strategy appropriateness  the recommended action kind is one the truth lists as appropriate
  blast radius P/R          leader's potential blast radius vs the services truly stressed (latent truth, not noisy telemetry)
  calibration               ECE / Brier of leader confidence against leader correctness
Baselines (never abstain): B1 blames the alerting service; B2 blames the service whose anomaly began first.
"""
from __future__ import annotations

import argparse
import json
import os

from .engine import analyze_incident
from .synthetic import build_case, scenario_ids


def _correct(rep: dict, truth: dict) -> bool | None:
    lead = next((h for h in rep["hypotheses"] if h["id"] == rep["decision"]["leaderId"]), None)
    if truth.get("root") is None or lead is None:
        return None
    return lead["subject"] == truth["root"] and lead["mechanism"] == truth["mechanism"]


def _b2(case) -> str | None:
    from .collectors import Collector
    col = Collector(case.source, case.topology, case.t_detect, case.alert).collect()
    return min(col.anomalies, key=lambda s: col.anomalies[s]["onset_ts"], default=None)


def run(seeds: int) -> dict:
    rows = []
    for sid in scenario_ids():
        for seed in range(seeds):
            c = build_case(sid, seed)
            rep = analyze_incident(c.topology, c.source, c.alert, c.t_detect, seed=seed, incident_id=f"{sid}#{seed}").report
            t, d = c.truth, rep["decision"]
            ok = _correct(rep, t)
            rec = next((x for x in (rep["ranking"] or {}).get("ranked", []) if x["recommended"]), None)
            mit = next((x for x in (rep["ranking"] or {}).get("ranked", []) if x["id"] == (rep["ranking"] or {}).get("bestMitigation")), None)
            br = rep.get("blastRadius")
            pr = rc = None
            if br and d["action"] == "proceed":
                pred, tru = set(br["potential"]), set(t["affected"])
                pr, rc = len(pred & tru) / len(pred), len(pred & tru) / len(tru)
            rows.append(dict(scenario=sid, seed=seed, truthAbstain=t["abstain"], action=d["action"], confidence=d["confidence"], correct=ok,
                             rules=[r["id"] for r in d["rules"]], stratOk=((rec is not None and rec["kind"] in t["strategies"]) if t["strategies"] else None),
                             mitigOk=(mit["kind"] in t["strategies"]) if (t["strategies"] and mit) else (False if t["strategies"] else None),
                             recommended=rec["kind"] if rec else None, blastP=pr, blastR=rc,
                             b1=(c.alert["service"] == t["root"]) if t.get("root") else None, b2=(_b2(c) == t["root"]) if t.get("root") else None,
                             hash=rep["reproducibilityHash"]))
    return dict(seeds=seeds, rows=rows, summary=summarise(rows))


def _mean(xs):
    xs = [x for x in xs if x is not None]
    return round(sum(xs) / len(xs), 3) if xs else None


def summarise(rows: list[dict]) -> dict:
    solv = [r for r in rows if not r["truthAbstain"]]
    ab = [r for r in rows if r["truthAbstain"]]
    proceeded = [r for r in rows if r["action"] == "proceed"]
    wrong = [r for r in proceeded if r["truthAbstain"] or r["correct"] is False]
    lead = [r for r in rows if r["correct"] is not None]
    bins = {}
    for r in lead:
        b = min(9, int(r["confidence"] * 10))
        bins.setdefault(b, []).append(r)
    ece = sum(len(v) / len(lead) * abs(sum(x["confidence"] for x in v) / len(v) - sum(x["correct"] for x in v) / len(v)) for v in bins.values()) if lead else None
    return dict(
        runs=len(rows),
        rootCauseAccuracy=_mean([r["correct"] and r["action"] == "proceed" for r in solv]),
        engineProceedRateOnSolvable=_mean([r["action"] == "proceed" for r in solv]),
        correctAbstention=_mean([r["action"] == "abstain" for r in ab]),
        wrongActionRate=round(len(wrong) / len(rows), 3),
        precisionWhenProceeding=_mean([r["correct"] for r in proceeded if r["correct"] is not None]),
        strategyRecommendedAppropriate=_mean([bool(r["stratOk"]) for r in solv]),
        strategyRecommendedOrMitigationAppropriate=_mean([bool(r["stratOk"] or r["mitigOk"]) for r in solv]),
        blastPrecision=_mean([r["blastP"] for r in rows]), blastRecall=_mean([r["blastR"] for r in rows]),
        ece=round(ece, 3) if ece is not None else None,
        brier=_mean([(r["confidence"] - (1 if r["correct"] else 0)) ** 2 for r in lead]),
        baselineB2WrongActionRate=round(sum(1 for r in rows if (r["truthAbstain"] or r["b2"] is False)) / len(rows), 3),
        baselineB1Accuracy=_mean([r["b1"] for r in solv]), baselineB2Accuracy=_mean([r["b2"] for r in solv]),
        perScenario={s: dict(proceed=_mean([r["action"] == "proceed" for r in rows if r["scenario"] == s]),
                             correct=_mean([r["correct"] for r in rows if r["scenario"] == s and r["action"] == "proceed" and r["correct"] is not None]),
                             recommended=_mean([bool(r["stratOk"]) for r in rows if r["scenario"] == s and r["stratOk"] is not None]),
                             rules=sorted({x for r in rows if r["scenario"] == s for x in r["rules"]}, key=lambda x: int(x[1:])))
                     for s in scenario_ids()})


def markdown(res: dict) -> str:
    s = res["summary"]
    o = ["# Intelligence engine: evaluation on synthetic incidents", "",
         f"> SYNTHETIC. {len(scenario_ids())} scenarios x {res['seeds']} seeds = {s['runs']} runs with hidden ground truth. These numbers describe behaviour on this generator,",
         "> not production accuracy. The simulator was deliberately given a simpler model than the generator, but both were written by the same author.", "",
         "| Metric | Value |", "|---|---|",
         f"| Root-cause correct AND proceeded (single-cause scenarios) | {s['rootCauseAccuracy']} |",
         f"| Engine proceeds on single-cause scenarios | {s['engineProceedRateOnSolvable']} |",
         f"| Precision when proceeding (leader correct) | {s['precisionWhenProceeding']} |",
         f"| Correct abstention (scenarios where evidence cannot support a diagnosis) | {s['correctAbstention']} |",
         f"| Wrong-action rate (proceeded on wrong root, or when it should abstain) | {s['wrongActionRate']} |",
         f"| Recommended strategy is appropriate per truth (no recommendation counts as a miss) | {s['strategyRecommendedAppropriate']} |",
         f"| Recommendation OR labelled partial mitigation is appropriate | {s['strategyRecommendedOrMitigationAppropriate']} |",
         f"| Blast radius precision / recall vs latent truth | {s['blastPrecision']} / {s['blastRecall']} |",
         f"| Calibration: ECE / Brier of leader confidence | {s['ece']} / {s['brier']} |",
         f"| Baseline B1 (blame alerting service) accuracy | {s['baselineB1Accuracy']} |",
         f"| Baseline B2 (blame earliest anomaly) accuracy on single-cause scenarios | {s['baselineB2Accuracy']} |",
         f"| Baseline B2 wrong-action rate (it never abstains) | {s['baselineB2WrongActionRate']} |", "",
         "Reading this honestly: on single-cause scenarios in this generator a naive earliest-anomaly rule also finds the root, so root-cause accuracy there is not where",
         "the engine earns its keep. The differences are abstention on ambiguous, concurrent and blind incidents, evidence-backed explanations, and ranked, simulated recovery options.", "",
         "## Per scenario", "", "| Scenario | Proceed rate | Correct when proceeding | Right action recommended | Abstention rules seen |", "|---|---|---|---|---|"]
    for k, v in s["perScenario"].items():
        o.append(f"| {k} | {v['proceed']} | {v['correct']} | {v['recommended']} | {', '.join(v['rules']) or '-'} |")
    bad = [r for r in res["rows"] if (r["action"] == "proceed" and (r["truthAbstain"] or r["correct"] is False)) or (not r["truthAbstain"] and r["action"] == "abstain")]
    o += ["", "## Misses", ""]
    o += [f"- {r['scenario']} seed {r['seed']}: action={r['action']} correct={r['correct']} rules={r['rules']}" for r in bad[:25]] or ["- none"]
    return "\n".join(o) + "\n"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--seeds", type=int, default=20)
    ap.add_argument("--out", default=os.path.dirname(__file__))
    a = ap.parse_args()
    res = run(a.seeds)
    open(os.path.join(a.out, "EVALUATION.md"), "w").write(markdown(res))
    json.dump(res, open(os.path.join(a.out, "evaluation.json"), "w"), indent=1)
    print(markdown(res))


if __name__ == "__main__":
    main()
