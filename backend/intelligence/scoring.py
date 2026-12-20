"""Evidence-based confidence and confidence-based abstention. Pure functions, no I/O, no LLM.

Model
-----
For every hypothesis h:

    log_score(h) = ln(prior_mechanism)  +  SUPPORT(h)  -  CONTRADICTION(h)

* Each *expectation* contributes once: ``K * strength * reliability`` (K_sup=2.2, K_con=2.8: a refutation is worth
  more than a corroboration). ``reliability`` is the mean reliability of the evidence the link cites.
* Correlation discount: contributions of the same stance AND the same evidence kind are summed with geometric
  weights 1, 0.5, 0.25... so three log-derived facts do not count as three independent confirmations.
* A residual hypothesis U = "cause not identified" has log_score(U) = ln(0.10) + 1.5 * (importance of the DISTINCT
  evidence that is missing). The more decisive telemetry is unreadable, the more mass moves to U.
* posterior = softmax over {hypotheses, U}
* confidence(h) = posterior(h) * (0.70 + 0.30 * coverage(h)), capped at 0.95, where coverage is the share of the
  evidence the hypothesis predicts (weighted by importance) that could actually be examined.

This is an evidence-weighted score. It is NOT claimed to be a calibrated probability; ``evaluate.py`` measures its
calibration on synthetic incidents with known ground truth and reports the result as-is.

Abstention: the gate has ten explicit rules (A1..A10). ANY fired rule means "do not recommend an action".
Missing evidence is ranked by value of information: how much would the leader's confidence move if it arrived
either way.
"""
from __future__ import annotations

import copy
import math
import random
from dataclasses import dataclass, field

from .collectors import Collection
from .models import Evidence, Hypothesis, Link, Missing, stable_seed

K_SUP, K_CON, DISCOUNT = 2.2, 2.8, 0.5
PRIOR_U, MISSING_GAIN = 0.10, 1.5
COVERAGE_FLOOR, CAP = 0.70, 0.95
INDEPENDENT = ("metric", "log", "change", "probe")     # topology evidence is model-derived, so it does not count as independent


@dataclass(frozen=True)
class Thresholds:
    confidence: float = 0.60
    margin: float = 0.20
    min_coverage: float = 0.40
    critical_missing: float = 0.80
    critical_conf_cap: float = 0.80
    unknown_mass: float = 0.30
    stability: float = 0.70
    min_kinds: int = 2
    min_explained: float = 0.60
    strong_net: float = 3.5           # net evidence (support - contradiction, log-odds) that makes a hypothesis strong on its own


@dataclass
class HypScore:
    id: str
    prior: float
    support: float
    contradiction: float
    log_score: float
    posterior: float
    coverage: float
    confidence: float
    kinds: list[str]
    factors: list[dict]


@dataclass
class Decision:
    action: str                       # proceed | abstain
    rules: list[dict]
    required_evidence: list[dict]
    leader_id: str | None
    confidence: float
    explanation: str


@dataclass
class Assessment:
    scores: dict[str, HypScore]
    unknown: float
    ranked: list[str]
    leader: str | None
    margin: float
    stability: float
    leader_interval: tuple[float, float]
    decision: Decision
    thresholds: Thresholds


# ----------------------------------------------------------------------------- core maths
def _rel(link: Link, ev: dict[str, Evidence]) -> float:
    rs = [ev[i].reliability for i in link.evidence_ids if i in ev]
    return sum(rs) / len(rs) if rs else 0.5


def _kind(link: Link, ev: dict[str, Evidence]) -> str:
    return ev[link.evidence_ids[0]].kind if link.evidence_ids and link.evidence_ids[0] in ev else "unknown"


def _totals(h: Hypothesis, ev: dict[str, Evidence], jitter: random.Random | None = None) -> tuple[float, float, list[dict], list[str]]:
    groups: dict[tuple[str, str], list[tuple[float, Link]]] = {}
    for l in h.links:
        k = K_SUP if l.stance == "supporting" else K_CON
        w = k * l.strength * _rel(l, ev) * (jitter.uniform(0.7, 1.3) if jitter else 1.0)
        groups.setdefault((l.stance, _kind(l, ev)), []).append((w, l))
    sup = con = 0.0
    rows: list[dict] = []
    for (stance, kind), items in sorted(groups.items()):
        for i, (w, l) in enumerate(sorted(items, key=lambda t: -t[0])):
            eff = w * DISCOUNT ** i
            if stance == "supporting":
                sup += eff
            else:
                con += eff
            rows.append(dict(expectation=l.expectation, stance=stance, kind=kind, strength=l.strength, reliability=round(_rel(l, ev), 2),
                             contribution=round(eff if stance == "supporting" else -eff, 2), discounted=i > 0, evidenceIds=list(l.evidence_ids), rationale=l.rationale))
    kinds = sorted({k for (s, k), _ in groups.items() if s == "supporting"})
    return sup, con, rows, kinds


def _distinct_missing(hyps: list[Hypothesis]) -> dict[str, Missing]:
    out: dict[str, Missing] = {}
    for h in hyps:
        for m in h.missing:
            if m.description not in out or m.importance > out[m.description].importance:
                out[m.description] = m
    return out


def _posteriors(hyps: list[Hypothesis], ev: dict[str, Evidence], priors: dict[str, float], missing_sum: float,
                jitter: random.Random | None = None) -> tuple[dict[str, tuple], float]:
    logs: dict[str, float] = {}
    parts: dict[str, tuple] = {}
    for h in hyps:
        sup, con, rows, kinds = _totals(h, ev, jitter)
        logs[h.id] = math.log(priors[h.id]) + sup - con
        parts[h.id] = (sup, con, rows, kinds)
    logs["U"] = math.log(PRIOR_U) + MISSING_GAIN * missing_sum
    m = max(logs.values())
    z = sum(math.exp(v - m) for v in logs.values())
    post = {k: math.exp(v - m) / z for k, v in logs.items()}
    return {h.id: (post[h.id], logs[h.id], *parts[h.id]) for h in hyps}, post["U"]


def _coverage(h: Hypothesis) -> float:
    return (h.resolved_weight / h.total_weight) if h.total_weight else 0.0


def _confidence(post: float, cov: float, explained: float | None = None, min_explained: float = 0.60) -> float:
    f = COVERAGE_FLOOR + (1 - COVERAGE_FLOOR) * cov
    if explained is not None and explained < min_explained:      # a cause that explains little of the alert is not "the" cause
        f *= 0.4 + 0.6 * explained / min_explained
    return round(min(CAP, post * f), 3)


def score(hyps: list[Hypothesis], ev: dict[str, Evidence], priors: dict[str, float]) -> tuple[dict[str, HypScore], float]:
    miss = _distinct_missing(hyps)
    msum = sum(m.importance for m in miss.values())
    res, unknown = _posteriors(hyps, ev, priors, msum)
    out: dict[str, HypScore] = {}
    for h in hyps:
        post, lg, sup, con, rows, kinds = res[h.id]
        cov = _coverage(h)
        factors = [dict(label="Prior (base rate of this mechanism)", delta=round(math.log(priors[h.id]), 2), note=f"prior {priors[h.id]:.2f}"),
                   dict(label="Supporting evidence", delta=round(sup, 2), note=f"{sum(1 for r in rows if r['stance'] == 'supporting')} expectation(s) met"),
                   dict(label="Contradicting evidence", delta=round(-con, 2), note=f"{sum(1 for r in rows if r['stance'] == 'contradicting')} expectation(s) violated"),
                   dict(label="Evidence coverage", delta=round(post * (COVERAGE_FLOOR + (1 - COVERAGE_FLOOR) * cov) - post, 3),
                        note=f"{round(cov * 100)}% of the predicted evidence could be examined; {len(h.missing)} item(s) missing")]
        if h.explained is not None:
            factors.append(dict(label="Severity explained", delta=0.0, note=f"can account for {round(h.explained * 100)}% of the alert's observed severity"))
        out[h.id] = HypScore(h.id, priors[h.id], round(sup, 3), round(con, 3), round(lg, 3), round(post, 4), round(cov, 3), _confidence(post, cov, h.explained), kinds, factors + [dict(label="Links", delta=0.0, note="", rows=rows)])
    return out, unknown


def _stability(hyps: list[Hypothesis], ev: dict[str, Evidence], priors: dict[str, float], leader: str, seed: int, n: int = 200) -> tuple[float, tuple[float, float]]:
    rnd = random.Random(stable_seed("stability", seed, leader))
    miss = sum(m.importance for m in _distinct_missing(hyps).values())
    same, posts = 0, []
    for _ in range(n):
        pr = {k: v * math.exp(rnd.gauss(0, 0.3)) for k, v in priors.items()}
        res, _u = _posteriors(hyps, ev, pr, miss * rnd.uniform(0.7, 1.3), rnd)
        top = max(res, key=lambda k: res[k][0])
        same += top == leader
        posts.append(res[leader][0])
    posts.sort()
    return same / n, (round(posts[int(0.1 * n)], 3), round(posts[int(0.9 * n) - 1], 3))


# ----------------------------------------------------------------------------- value of information
def value_of_information(hyps: list[Hypothesis], ev: dict[str, Evidence], priors: dict[str, float], leader: str | None) -> list[dict]:
    """For each distinct missing item: how far would the leader's confidence move if it came back supporting vs
    contradicting? Averaged. Higher = resolving this uncertainty would change the picture most."""
    base, _ = score(hyps, ev, priors)
    if not leader:
        return []
    out: dict[str, dict] = {}
    for h in hyps:
        for m in h.missing:
            d = out.setdefault(m.description, dict(description=m.description, importance=m.importance, kind=m.kind, request=m.request, hypothesisIds=[], voi=0.0))
            d["hypothesisIds"].append(h.id)
            d["importance"] = max(d["importance"], m.importance)
            d["request"] = d["request"] or m.request
    for d in out.values():
        deltas = []
        for stance in ("supporting", "contradicting"):
            hs = copy.deepcopy(hyps)
            fake = Evidence("__voi__", d["kind"] or "metric", "hypothetical", None, None, "", {}, "hypothetical", 0.9)
            e2 = dict(ev, __voi__=fake)
            for h in hs:
                if h.id in d["hypothesisIds"]:
                    h.links.append(Link(["__voi__"], stance, min(1.0, d["importance"]), "hypothetical", ""))
                    h.missing = [m for m in h.missing if m.description != d["description"]]
                    h.resolved_weight += d["importance"]
            sc, _ = score(hs, e2, priors)
            deltas.append(abs(sc[leader].confidence - base[leader].confidence))
        d["voi"] = round(sum(deltas) / 2, 3)
        d["obtainable"] = d["request"] is not None
    return sorted(out.values(), key=lambda d: (-d["voi"], -d["importance"], d["description"]))


# ----------------------------------------------------------------------------- assessment + abstention
def assess(hyps: list[Hypothesis], evidence: list[Evidence], col: Collection, alert: dict,
           priors: dict[str, float], th: Thresholds = Thresholds(), seed: int = 0, reaches=None) -> Assessment:
    ev = {e.id: e for e in evidence}
    pri = {h.id: priors[h.mechanism] for h in hyps}
    scores, unknown = score(hyps, ev, pri)
    ranked = sorted(scores, key=lambda k: (-scores[k].posterior, k))
    leader = ranked[0] if ranked else None
    margin = (scores[ranked[0]].posterior - scores[ranked[1]].posterior) if len(ranked) > 1 else (scores[ranked[0]].posterior if ranked else 0.0)
    stab, interval = (1.0, (0.0, 0.0))
    if leader:
        stab, interval = _stability(hyps, ev, pri, leader, seed)
    rules: list[dict] = []
    fire = lambda i, n, why: rules.append(dict(id=i, name=n, reason=why))
    L = scores[leader] if leader else None
    H = next((h for h in hyps if h.id == leader), None)
    if L is None or not any(l.stance == "supporting" for l in H.links):
        fire("A6", "no_supporting_evidence", "No hypothesis has any supporting evidence.")
    if L is not None:
        if L.confidence < th.confidence:
            fire("A1", "low_confidence", f"Confidence {L.confidence:.2f} is below the {th.confidence:.2f} action threshold.")
        if len(ranked) > 1 and margin < th.margin:
            fire("A2", "ambiguous_leaders", f"The top two hypotheses are too close to separate (posterior margin {margin:.2f} < {th.margin:.2f}).")
        crit = [m for m in H.missing if m.importance >= th.critical_missing]
        if crit and L.confidence < th.critical_conf_cap:
            fire("A3", "critical_evidence_missing", f"Decisive evidence for the leading hypothesis is missing: {crit[0].description}.")
        if len([k for k in L.kinds if k in INDEPENDENT]) < th.min_kinds:
            fire("A4", "insufficient_independent_evidence", f"The leading hypothesis is supported by fewer than {th.min_kinds} independent kinds of evidence.")
        if L.coverage < th.min_coverage:
            fire("A10", "low_coverage", f"Only {round(L.coverage * 100)}% of the evidence the leading hypothesis predicts could be examined.")
        if stab < th.stability:
            fire("A8", "unstable_ranking", f"The leader changes in {round((1 - stab) * 100)}% of small perturbations of the evidence weights.")
        if H.explained is not None and H.explained < th.min_explained:
            fire("A9", "unexplained_severity", f"The leading cause can account for only {round(H.explained * 100)}% of the alert's severity; another cause is likely also at work.")
    if L is not None and reaches is not None:
        for k in ranked[1:]:
            h2 = next(h for h in hyps if h.id == k)
            net2 = scores[k].support - scores[k].contradiction
            chained = reaches(H.subject, h2.subject) or reaches(h2.subject, H.subject)
            if h2.subject != H.subject and net2 >= th.strong_net and not chained:
                fire("A11", "competing_independent_cause",
                     f"A second, structurally independent cause ({h2.title}) is itself strongly supported (net evidence {net2:.1f}), so a single-cause diagnosis would be a guess.")
                break
    if L is not None:
        for k in ranked[1:]:
            h2 = next(h for h in hyps if h.id == k)
            hole = [m for m in h2.missing if m.importance >= th.critical_missing]
            if hole and scores[k].support > 0 and scores[k].contradiction < 1.0 and h2.subject != H.subject:
                fire("A12", "unrefuted_alternative", f"An alternative ({h2.title}) cannot be ruled out because decisive evidence for it is unavailable: {hole[0].description}.")
                break
    if unknown >= th.unknown_mass:
        fire("A7", "unknown_mass", f"The evidence leaves {round(unknown * 100)}% probability on 'cause not identified'.")
    if alert["service"] in col.no_metrics and alert["service"] in col.no_logs:
        fire("A5", "no_alert_telemetry", "The alerting service has no readable metrics or logs.")
    rules.sort(key=lambda r: int(r["id"][1:]))
    voi = value_of_information(hyps, ev, pri, leader)
    action = "abstain" if rules else "proceed"
    conf = L.confidence if L else 0.0
    if action == "abstain":
        why = "The evidence does not support a confident diagnosis. Acting now would be a guess, so no recovery is recommended. " + " ".join(r["reason"] for r in rules)
    else:
        why = (f"Independent evidence kinds ({', '.join(L.kinds)}) agree on one mechanism, the strongest alternatives are contradicted, and the ranking is stable "
               f"under perturbation ({round(stab * 100)}%).")
        if voi:
            why += f" {len(voi)} open question(s) remain and are listed as caveats."
    dec = Decision(action, rules, voi[:6], leader, conf, why)
    return Assessment(scores, round(unknown, 4), ranked, leader, round(margin, 4), round(stab, 3), interval, dec, th)
