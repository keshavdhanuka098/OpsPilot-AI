"""Run the complete workflow on reproducible synthetic incidents.

    python -m intelligence.demo                       # all scenarios, seed 0, no LLM
    python -m intelligence.demo --scenario pool-exhaustion --seed 3 --json out.json
    python -m intelligence.demo --llm env             # use the LLM configured via OPSPILOT_LLM_* / ANTHROPIC_API_KEY
"""
from __future__ import annotations

import argparse
import json
import sys

from . import llm as L
from .engine import analyze_incident
from .synthetic import build_case, scenario_ids


def run(scenario: str, seed: int = 0, llm=None) -> dict:
    c = build_case(scenario, seed)
    r = analyze_incident(c.topology, c.source, c.alert, c.t_detect, llm=llm, seed=seed, incident_id=f"{scenario}#{seed}")
    r.report["truthCheck"] = dict(note="evaluation only; never seen by any agent", truth=c.truth)
    return r.report


def render(r: dict) -> str:
    o = [f"## {r['incidentId']}  ({r['alert']['serviceName']} error rate {r['alert']['observed']}% vs SLO {r['alert']['threshold']}%)", "", f"**{r['headline']}**", ""]
    d = r["decision"]
    o.append(f"Evidence: {len(r['evidence'])} items, {len(r['gaps'])} gaps; follow-up rounds: {r['agents']['evidenceRounds']}; LLM: {r['llm']['model']}")
    o.append("")
    o.append("| hypothesis | confidence | posterior | coverage | status | support | contra | missing |")
    o.append("|---|---|---|---|---|---|---|---|")
    for h in r["hypotheses"][:5]:
        o.append(f"| {h['title']} | {h['confidence']:.2f} | {h['posterior']:.2f} | {h['coverage']:.2f} | {h['status']} | {len(h['supporting'])} | {len(h['contradicting'])} | {len(h['missing'])} |")
    o.append(f"\nUnknown-cause mass {r['unknownMass']:.2f}; leader stability {d.get('stability')}; margin {d.get('margin')}")
    lead = next((h for h in r["hypotheses"] if h["id"] == d["leaderId"]), None)
    if lead and d["action"] == "proceed":
        o.append("\nSupporting: " + "; ".join(x["rationale"] for x in lead["supporting"][:4]))
        if lead["contradicting"]:
            o.append("Contradicting: " + "; ".join(x["rationale"] for x in lead["contradicting"]))
        if lead["missing"]:
            o.append("Missing: " + "; ".join(m["description"] for m in lead["missing"]))
    if d["action"] == "abstain":
        o.append("\nRules fired: " + "; ".join(f"{x['id']} {x['name']}" for x in d["rules"]))
        o.append("Evidence needed (by value of information):")
        for m in d["requiredEvidence"][:4]:
            o.append(f"  - {m['description']} (voi {m['voi']}, {'obtainable on request' if m['obtainable'] else 'not obtainable now'})")
    br = r.get("blastRadius")
    if br and d["action"] == "proceed":
        o.append(f"\nBlast radius of {br['root']}: potential {len(br['potential'])} services, user-facing {br['user_facing_impacted']}, observed match precision {br['observed']['precision']} recall {br['observed']['recall']}")
    if r.get("ranking"):
        rk, sims = r["ranking"], r["simulations"]
        o.append(f"\nCounterfactuals ({sims['alternativesSimulated']} strategies, model fidelity {sims['fidelity']['score']}; baseline do-nothing P(success)={sims['baseline']['pSuccess']}):")
        o.append("| strategy | score | P(success) | worst-case | residual | risk | top-choice share |")
        o.append("|---|---|---|---|---|---|---|")
        for x in rk["ranked"]:
            o.append(f"| {'**' + x['title'] + '**' if x['recommended'] else x['title']} | {x['score']} | {x['pSuccess']} | {x['predicted']['robust']} | {1 - x['predicted']['residual']:.2f} | {x['operationalRisk']} | {x['topChoiceShare']} |")
        o.append("\n" + rk["explanation"])
    if r["narrative"]["findings"]:
        o.append("\nLLM findings (validated):")
        o += [f"  - {f['text']} {f['cites']}" for f in r["narrative"]["findings"]]
    o.append(f"\n_Messages exchanged between agents: {len(r['messages'])}. Reproducibility hash {r['reproducibilityHash']}. executed={r['executed']}._\n")
    return "\n".join(o)


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument("--scenario", default="all")
    ap.add_argument("--seed", type=int, default=0)
    ap.add_argument("--llm", default="none", choices=["none", "env"])
    ap.add_argument("--json")
    a = ap.parse_args(argv)
    llm = L.from_env() if a.llm == "env" else L.NoLLM()
    if a.llm == "env" and isinstance(llm, L.NoLLM):
        print("note: --llm env requested but no provider is configured; running deterministic-only.", file=sys.stderr)
    ids = scenario_ids() if a.scenario == "all" else [a.scenario]
    reps = [run(s, a.seed, llm) for s in ids]
    print("\n".join(render(r) for r in reps))
    if a.json:
        json.dump(reps, open(a.json, "w"), indent=2, default=str)


if __name__ == "__main__":
    main()
