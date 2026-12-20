"""Custom recovery-strategy scoring engine.

For each strategy a utility vector (all 0..1, higher is better):

    success   posterior-weighted probability the alert service recovers, discounted by P(cause not identified)
    robust    probability of recovery under the WORST plausible hypothesis (regret protection)
    residual  1 - remaining business-weighted impact
    speed     1 - p90 time to recover / horizon
    safety    1 - operational risk (irreversibility, side effects, unverified preconditions, no rollback, blast of the action)
    cost      1 - cost

Model-derived criteria (success, robust, residual, speed) are shrunk toward 0.5 by (1 - fidelity): when the model
reproduces the observed estate poorly, the ranking leans less on its numbers.

score = sum(w_k * u_k).  Hard rules: policy-blocked strategies are never recommended; a strategy is only recommended if
its predicted P(success) >= MIN_SUCCESS. Then: Pareto dominance is reported, and the weights are perturbed
(Dirichlet, seeded) to measure how stable the top choice is. A fragile top choice is flagged, not hidden.
"""
from __future__ import annotations

import random

from .models import Strategy, stable_seed

WEIGHTS = dict(success=0.30, residual=0.20, safety=0.20, speed=0.15, robust=0.10, cost=0.05)
MODEL_DERIVED = ("success", "robust", "residual", "speed")
MIN_SUCCESS = 0.50
FRAGILE_BELOW = 0.60
MIN_MITIGATION = 0.40      # predicted share of the current impact removed for a strategy to be offered as a partial mitigation


def risk(st: Strategy, criticality: dict[str, dict]) -> tuple[float, list[str]]:
    rev = {"full": 0.0, "partial": 0.3, "none": 0.6}[st.reversibility]
    side = max((v for _, v in st.side_effects), default=0.0)
    unver = 0.15 * sum(1 for _, v in st.preconditions if v is None) + 0.5 * sum(1 for _, v in st.preconditions if v is False)
    crit = sum(criticality.get(t, {}).get("pagerank", 0) for t in st.touches) * 0.5
    r = min(1.0, 0.5 * rev + 0.4 * side + unver + (0.0 if st.rollback else 0.15) + crit)
    why = [f"reversibility {st.reversibility} (+{0.5 * rev:.2f})", f"worst side effect {side:.2f} (+{0.4 * side:.2f})"]
    if unver:
        why.append(f"unverified preconditions (+{unver:.2f})")
    if not st.rollback:
        why.append("no rollback (+0.15)")
    return round(r, 3), why


def utilities(st: Strategy, sim: dict, fid: float, criticality: dict) -> dict:
    r, why = risk(st, criticality)
    raw = dict(success=sim["pSuccess"], robust=sim["pSuccessWorst"], residual=max(0.0, 1 - sim["residual"]),
               speed=max(0.0, 1 - sim["ttrP90"] / sim["horizonMin"]))
    u = {k: (fid * v + (1 - fid) * 0.5 if k in MODEL_DERIVED else v) for k, v in raw.items()}
    u["safety"], u["cost"] = 1 - r, 1 - st.cost
    return dict(u={k: round(v, 3) for k, v in u.items()}, raw={k: round(v, 3) for k, v in raw.items()}, risk=r, riskWhy=why)


def _score(u: dict, w: dict) -> float:
    return sum(w[k] * u[k] for k in w)


def _dominates(a: dict, b: dict) -> bool:
    ks = ("success", "residual", "speed", "safety")
    return all(a[k] >= b[k] for k in ks) and any(a[k] > b[k] + 1e-9 for k in ks)


def rank(strategies: list[Strategy], sims: dict[str, dict], blocked: dict[str, list[str]], fid: float, criticality: dict,
         seed: int, n_weights: int = 300) -> dict:
    rows = []
    for st in strategies:
        sim = sims[st.id]
        d = utilities(st, sim, fid, criticality)
        rows.append(dict(id=st.id, kind=st.kind, target=st.target, title=st.title, proposedBy=st.proposed_by, blocked=blocked.get(st.id, []),
                         score=round(_score(d["u"], WEIGHTS), 3), utilities=d["u"], predicted=d["raw"], operationalRisk=d["risk"], riskWhy=d["riskWhy"],
                         pSuccess=sim["pSuccess"], eligible=False, recommended=False, dominatedBy=[]))
    for a in rows:
        a["dominatedBy"] = [b["id"] for b in rows if b is not a and not b["blocked"] and _dominates(b["utilities"], a["utilities"])]
        a["eligible"] = not a["blocked"] and a["pSuccess"] >= MIN_SUCCESS
    rnd = random.Random(stable_seed("weights", seed))
    keys = list(WEIGHTS)
    el = [r for r in rows if r["eligible"]]
    wins = {r["id"]: 0 for r in el}
    if el:
        for _ in range(n_weights):
            g = [rnd.gammavariate(WEIGHTS[k] * 20, 1) for k in keys]
            w = {k: v / sum(g) for k, v in zip(keys, g)}
            wins[max(el, key=lambda r: (_score(r["utilities"], w), r["id"]))["id"]] += 1
    for r in rows:
        r["topChoiceShare"] = round(wins.get(r["id"], 0) / n_weights, 3)
    rows.sort(key=lambda r: (not r["eligible"], -r["score"], r["id"]))
    top = next((r for r in rows if r["eligible"]), None)
    out = dict(weights=WEIGHTS, fidelity=fid, minSuccess=MIN_SUCCESS, ranked=rows, recommended=None, fragile=False, explanation="")
    out["bestMitigation"] = None
    if top is None:
        out["explanation"] = ("No strategy is predicted to recover the service with at least "
                              f"{round(MIN_SUCCESS * 100)}% probability under the current uncertainty, so nothing is recommended. A human should decide how to proceed.")
        mit = [r for r in rows if not r["blocked"] and r["predicted"]["residual"] >= MIN_MITIGATION]
        if mit:
            m = max(mit, key=lambda r: (r["score"], r["id"]))
            m["partialMitigation"] = True
            out["bestMitigation"] = m["id"]
            out["explanation"] += (f" Partial mitigation only (NOT a recovery): '{m['title']}' is predicted to remove about {round(m['predicted']['residual'] * 100)}% "
                                   f"of the current impact but only {round(m['pSuccess'] * 100)}% likely to restore the SLO on its own. It would still need a human decision and approval.")
        return out
    top["recommended"] = True
    out["recommended"] = top["id"]
    out["fragile"] = top["topChoiceShare"] < FRAGILE_BELOW
    nxt = next((r for r in rows if r["eligible"] and r is not top), None)
    parts = [f"'{top['title']}' scores {top['score']} with predicted P(success) {round(top['pSuccess'] * 100)}%, operational risk {top['operationalRisk']}."]
    if nxt:
        parts.append(f"Next best: '{nxt['title']}' ({nxt['score']}).")
    parts.append(f"It stays the top choice under {round(top['topChoiceShare'] * 100)}% of {n_weights} perturbed weightings" + (" (FRAGILE: the preference is sensitive to how criteria are weighted)." if out["fragile"] else "."))
    bad = [r["title"] for r in rows if not r["eligible"] and not r["blocked"]]
    if bad:
        parts.append("Predicted not to recover the service: " + "; ".join(bad) + ".")
    parts.append("These are model predictions, not outcomes. Execution requires human approval.")
    out["explanation"] = " ".join(parts)
    return out
