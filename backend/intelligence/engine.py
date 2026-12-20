"""Multi-agent orchestration.

Agents never call each other. They communicate through a ``Blackboard`` that ENFORCES each agent's declared
read/write contract (an agent that touches a key outside its contract raises), and through a message log.

    Telemetry    reads raw telemetry          -> evidence, gaps          (the only agent that talks to telemetry)
    Dependency   reads topology + anomalies   -> graph analysis, topology evidence
    Hypothesis   reads evidence               -> hypotheses with supporting / contradicting / missing evidence
    Confidence   reads hypotheses             -> posteriors, confidence, abstention decision, evidence requests
    Strategy     reads assessment             -> candidate recovery strategies, policy verdicts
    Simulation   reads strategies             -> counterfactual predictions per strategy and hypothesis
    Ranking      reads predictions            -> scored, explained ranking (or no recommendation)
    Narrator     reads everything             -> grounded explanation

Collaboration loop: when Confidence finds that missing evidence is OBTAINABLE (a probe), it asks Telemetry for it,
Hypothesis re-tests with the result and Confidence re-assesses (at most 2 rounds). An item that cannot be obtained
stays a gap and keeps counting against confidence.

If an agent fails, the run abstains and says which agent failed. Nothing is filled in.
Nothing in this module executes an action.
"""
from __future__ import annotations

import hashlib
import json
import traceback
from dataclasses import asdict, dataclass, field

from . import __version__
from . import llm as L
from . import strategies as SG
from . import simulation as SM
from .collectors import Collection, Collector
from .dependency import analyze, observed_stress
from .graph import DependencyGraph
from .hypotheses import PRIORS, Ctx, generate, link_evidence, make
from .models import Hypothesis, Topology
from .ranking import WEIGHTS, rank
from .scoring import Assessment, Thresholds, assess

MAX_ROUNDS = 2
MIN_VOI = 0.01


class ContractViolation(Exception):
    pass


class Blackboard:
    def __init__(self):
        self._d: dict = {}
        self.messages: list[dict] = []

    def read(self, agent: "Agent", key: str):
        if key not in agent.reads:
            raise ContractViolation(f"{agent.name} may not read '{key}'")
        return self._d[key]

    def write(self, agent: "Agent", key: str, value) -> None:
        if key not in agent.writes:
            raise ContractViolation(f"{agent.name} may not write '{key}'")
        self._d[key] = value

    def has(self, key: str) -> bool:
        return key in self._d

    def seed(self, key: str, value) -> None:           # orchestrator-only inputs
        self._d[key] = value

    def say(self, sender: str, to: str, kind: str, text: str) -> None:
        self.messages.append(dict(seq=len(self.messages) + 1, sender=sender, to=to, kind=kind, text=text))


class Agent:
    name = "agent"
    responsibility = ""
    reads: tuple[str, ...] = ()
    writes: tuple[str, ...] = ()
    uses_llm = False

    def run(self, bb: Blackboard, **kw): ...

    def contract(self) -> dict:
        return dict(agent=self.name, responsibility=self.responsibility, reads=list(self.reads), writes=list(self.writes), usesLLM=self.uses_llm)


def _evidence(bb: Blackboard, a: Agent):
    return bb.read(a, "evidence_telemetry") + bb.read(a, "dependency")["evidence"]


# ----------------------------------------------------------------------------- agents
class TelemetryAgent(Agent):
    name = "telemetry"
    responsibility = "Collects evidence from metrics, logs and the change log; runs targeted probes on request. Never interprets."
    reads = ("input",)
    writes = ("collection", "evidence_telemetry", "probe_gaps")

    def run(self, bb, requests=None):
        inp = bb.read(self, "input")
        if requests is None:
            coll = Collector(inp["source"], inp["topology"], inp["t0"], inp["alert"])
            col = coll.collect()
            bb.seed("_collector", coll)
            bb.write(self, "collection", col)
            bb.write(self, "evidence_telemetry", list(col.evidence))
            bb.write(self, "probe_gaps", set())
            bb.say(self.name, "all", "evidence", f"{len(col.evidence)} evidence items, {len(col.gaps)} gaps from metrics, logs and changes")
            return
        coll, ev, gaps, col = bb._d["_collector"], bb._d["evidence_telemetry"], bb._d["probe_gaps"], bb._d["collection"]
        for r in requests:
            e, gap = coll.fulfil(r)
            if e:
                ev.append(e)
                bb.say(self.name, "hypothesis", "evidence_added", f"probe {r['kind']}({r['service']}) answered: {e.summary}")
            else:
                gaps.add((r["kind"], r["service"]))
                col.gaps.append(gap)
                bb.say(self.name, "confidence", "unavailable", f"probe {r['kind']}({r['service']}) could not be obtained")
        bb.write(self, "evidence_telemetry", ev)
        bb.write(self, "probe_gaps", gaps)


class DependencyAgent(Agent):
    name = "dependency"
    responsibility = "Builds the dependency graph (NetworkX), computes criticality, blast radius and propagation consistency."
    reads = ("input", "collection")
    writes = ("graph", "dependency")

    def run(self, bb):
        inp, col = bb.read(self, "input"), bb.read(self, "collection")
        g = DependencyGraph.build(inp["topology"])
        dep = analyze(g, col, inp["topology"], inp["alert"])
        bb.write(self, "graph", g)
        bb.write(self, "dependency", dep)
        bb.say(self.name, "hypothesis", "topology", f"{len(dep['observed'])} anomalous, {len(dep['unknown'])} unobservable services; consistency evidence for {len(dep['evidence'])} candidate sources")


class HypothesisAgent(Agent):
    name = "hypothesis"
    responsibility = "Generates root-cause hypotheses (rules + optional LLM proposals) and links evidence to each. Assigns no probabilities."
    reads = ("input", "collection", "evidence_telemetry", "dependency", "graph", "probe_gaps")
    writes = ("hypotheses", "excluded_changes", "ctx", "llm_audit_hyp")
    uses_llm = True

    def __init__(self, llm):
        self.llm = llm

    def _ctx(self, bb):
        inp, col, g = bb.read(self, "input"), bb.read(self, "collection"), bb.read(self, "graph")
        return Ctx(inp["topology"], g, col, inp["alert"], inp["t0"], _evidence(bb, self), observed_stress(col), set(bb.read(self, "probe_gaps")))

    def run(self, bb, retest=False):
        ctx = self._ctx(bb)
        if retest:
            hyps = bb._d["hypotheses"]
            for h in hyps:
                link_evidence(h, ctx)
            bb.write(self, "hypotheses", hyps)
            bb.write(self, "ctx", ctx)
            return
        hyps, excluded = generate(ctx)
        proposals, audit = L.propose_hypotheses(self.llm, [e for e in ctx.evidence], ctx.topo, ctx.alert)
        by_key = {(h.mechanism, h.subject): h for h in hyps}
        for p in proposals:
            k = (p["mechanism"], p["subject"])
            if k in by_key:
                if "llm" not in by_key[k].proposed_by:
                    by_key[k].proposed_by.append("llm")
                by_key[k].llm_rationale = p["rationale"]
                continue
            ch = None
            if p["mechanism"] in ("bad_deploy", "config_change"):
                kind = "deploy" if p["mechanism"] == "bad_deploy" else "config"
                cands = [c for c in ctx.col.changes if c.service == p["subject"] and c.kind == kind]
                if not cands:
                    audit.rejected.append(dict(item=f"{k[0]}/{k[1]}", reason=f"no recorded {kind} change for {p['subject']}"))
                    audit.accepted -= 1
                    continue
                ch = max(cands, key=lambda c: c.ts)
            h = make(p["mechanism"], p["subject"], ctx, ch)
            h.proposed_by, h.llm_rationale = ["llm"], p["rationale"]
            hyps.append(h)
            by_key[k] = h
        for h in hyps:
            link_evidence(h, ctx)
        hyps.sort(key=lambda h: h.id)
        bb.write(self, "hypotheses", hyps)
        bb.write(self, "excluded_changes", excluded)
        bb.write(self, "ctx", ctx)
        bb.write(self, "llm_audit_hyp", audit)
        bb.say(self.name, "confidence", "hypotheses", f"{len(hyps)} hypotheses ({sum('llm' in h.proposed_by for h in hyps)} touched by LLM), {len(excluded)} changes excluded structurally")


class ConfidenceAgent(Agent):
    name = "confidence"
    responsibility = "Scores hypotheses from evidence, decides proceed or abstain, ranks missing evidence by value of information."
    reads = ("input", "hypotheses", "evidence_telemetry", "dependency", "collection", "graph")
    writes = ("assessment",)

    def __init__(self, th: Thresholds, seed: int):
        self.th, self.seed = th, seed

    def run(self, bb):
        inp, hyps = bb.read(self, "input"), bb.read(self, "hypotheses")
        a = assess(hyps, _evidence(bb, self), bb.read(self, "collection"), inp["alert"], PRIORS, self.th, self.seed, reaches=bb.read(self, "graph").reaches)
        bb.write(self, "assessment", a)
        bb.say(self.name, "all", "assessment", f"decision={a.decision.action} confidence={a.decision.confidence:.2f} rules={[r['id'] for r in a.decision.rules]}")
        return a


class StrategyAgent(Agent):
    name = "strategy"
    responsibility = "Generates recovery strategies for every plausible hypothesis (rules + validated LLM proposals) and applies the safety policy."
    reads = ("input", "hypotheses", "assessment", "ctx", "evidence_telemetry", "dependency")
    writes = ("strategies", "blocked", "llm_audit_strat")
    uses_llm = True

    def __init__(self, llm):
        self.llm = llm

    def run(self, bb):
        a, hyps, ctx = bb.read(self, "assessment"), bb.read(self, "hypotheses"), bb.read(self, "ctx")
        post = {k: v.posterior for k, v in a.scores.items()}
        sts = SG.generate(hyps, post, ctx)
        leader = next(h for h in hyps if h.id == a.leader)
        props, audit = L.propose_strategies(self.llm, _evidence(bb, self), ctx.topo, leader.title)
        have = {s.id for s in sts}
        for p in props:
            st = SG.build(p["kind"], p["target"], ctx, ctx.change(leader.change_id), proposed_by="llm")
            if st.id in have:
                continue
            sts.append(st)
            have.add(st.id)
        blocked = {s.id: SG.policy(s, ctx.topo, a.decision.action == "abstain") for s in sts}
        bb.write(self, "strategies", sorted(sts, key=lambda s: s.id))
        bb.write(self, "blocked", blocked)
        bb.write(self, "llm_audit_strat", audit)
        bb.say(self.name, "simulation", "strategies", f"{len(sts)} candidate strategies, {sum(bool(v) for v in blocked.values())} blocked by policy")


class SimulationAgent(Agent):
    name = "simulation"
    responsibility = "Counterfactually simulates each strategy (and do-nothing) under each plausible hypothesis; checks model fidelity."
    reads = ("input", "hypotheses", "assessment", "strategies", "blocked", "collection", "graph")
    writes = ("simulations", "baseline", "fidelity")

    def __init__(self, seed: int):
        self.seed = seed

    def run(self, bb):
        inp, hyps, a = bb.read(self, "input"), bb.read(self, "hypotheses"), bb.read(self, "assessment")
        col, g = bb.read(self, "collection"), bb.read(self, "graph")
        setup = SM.Setup(g, inp["topology"], col, inp["alert"], observed_stress(col))
        plaus = [h for h in hyps if a.scores[h.id].posterior >= 0.05]
        w = {h.id: a.scores[h.id].posterior for h in plaus}
        leader = next(h for h in hyps if h.id == a.leader)
        fid = SM.fidelity(setup, leader)
        sims = {s.id: SM.simulate(setup, s, plaus, w, a.unknown, self.seed) for s in bb.read(self, "strategies")}
        base = SM.simulate(setup, None, plaus, w, a.unknown, self.seed)
        bb.write(self, "simulations", sims)
        bb.write(self, "baseline", base)
        bb.write(self, "fidelity", fid)
        bb.say(self.name, "ranking", "predictions", f"{len(sims)} strategies simulated x {len(plaus)} hypotheses x {SM.DRAWS} draws; model fidelity {fid['score']}")


class RankingAgent(Agent):
    name = "ranking"
    responsibility = "Scores strategies with the multi-criteria engine, tests ranking robustness, and recommends at most one (never executes)."
    reads = ("strategies", "blocked", "simulations", "fidelity", "dependency")
    writes = ("ranking",)

    def __init__(self, seed: int):
        self.seed = seed

    def run(self, bb):
        r = rank(bb.read(self, "strategies"), bb.read(self, "simulations"), bb.read(self, "blocked"), bb.read(self, "fidelity")["score"],
                 bb.read(self, "dependency")["criticality"], self.seed)
        bb.write(self, "ranking", r)
        bb.say(self.name, "all", "ranking", f"recommended={r['recommended']} fragile={r['fragile']}")


class NarratorAgent(Agent):
    name = "narrator"
    responsibility = "Writes grounded findings. Every sentence must cite real evidence; numbers must come from evidence or engine facts."
    reads = ("hypotheses", "assessment", "evidence_telemetry", "dependency")
    writes = ("narrative",)
    uses_llm = True

    def __init__(self, llm):
        self.llm = llm

    def run(self, bb, facts=""):
        out, cav, audit = L.narrate(self.llm, _evidence(bb, self), facts)
        bb.write(self, "narrative", dict(findings=out, caveats=cav, audit=audit))


# ----------------------------------------------------------------------------- orchestration
@dataclass
class Result:
    report: dict
    blackboard: Blackboard


class AgentFailure(Exception):
    pass


def _safe(bb: Blackboard, runs: list, agent: Agent, **kw):
    try:
        out = agent.run(bb, **kw)
        runs.append(dict(agent=agent.name, status="ok"))
        return out
    except ContractViolation:
        raise
    except Exception as e:                       # an agent crash must never be papered over
        runs.append(dict(agent=agent.name, status="failed", error=f"{type(e).__name__}: {e}"[:200]))
        bb.say(agent.name, "orchestrator", "failure", f"{type(e).__name__}: {e}"[:200])
        raise AgentFailure(agent.name) from e


def analyze_incident(topology: Topology, source, alert: dict, t_detect: int, *, llm=None, seed: int = 0, thresholds: Thresholds | None = None,
                     incident_id: str = "incident") -> Result:
    llm = llm or L.NoLLM()
    th = thresholds or Thresholds()
    bb = Blackboard()
    bb.seed("input", dict(topology=topology, source=source, alert=alert, t0=t_detect))
    tel, dep, hyp, conf = TelemetryAgent(), DependencyAgent(), HypothesisAgent(llm), ConfidenceAgent(th, seed)
    strat, sim, rk, nar = StrategyAgent(llm), SimulationAgent(seed), RankingAgent(seed), NarratorAgent(llm)
    agents = [tel, dep, hyp, conf, strat, sim, rk, nar]
    runs: list[dict] = []
    failure = None
    rounds = 0
    try:
        _safe(bb, runs, tel)
        _safe(bb, runs, dep)
        _safe(bb, runs, hyp)
        a = _safe(bb, runs, conf)
        while rounds < MAX_ROUNDS:
            reqs, seen = [], set()
            for m in a.decision.required_evidence:
                r = m.get("request")
                if r and m["voi"] >= MIN_VOI and (r["kind"], r["service"]) not in seen:
                    seen.add((r["kind"], r["service"]))
                    reqs.append(r)
            if not reqs:
                break
            rounds += 1
            bb.say("confidence", "telemetry", "request", f"round {rounds}: requesting {', '.join(f'{r['kind']}({r['service']})' for r in reqs)} (highest value of information)")
            _safe(bb, runs, tel, requests=reqs)
            _safe(bb, runs, hyp, retest=True)
            a = _safe(bb, runs, conf)
        if a.decision.action == "proceed":
            _safe(bb, runs, strat)
            _safe(bb, runs, sim)
            _safe(bb, runs, rk)
    except AgentFailure as e:
        failure = str(e)
    report = build_report(bb, agents, runs, failure, llm, seed, th, incident_id, source, rounds)
    if bb.has("evidence_telemetry") and bb.has("assessment") and not failure:
        facts = _facts(report)
        try:
            _safe(bb, runs, nar, facts=facts)
            report["narrative"].update(_narr(bb))
        except AgentFailure:
            report["narrative"]["note"] = "Narrator failed; the deterministic summary above is unaffected."
        report["agents"]["runs"] = runs
    report["llm"]["calls"] = [x.to_json() for x in (bb._d.get("llm_audit_hyp"), bb._d.get("llm_audit_strat"), (bb._d.get("narrative") or {}).get("audit")) if x]
    report["messages"] = bb.messages
    report["reproducibilityHash"] = hashlib.sha256(json.dumps({k: v for k, v in report.items() if k != "reproducibilityHash"}, sort_keys=True, default=str).encode()).hexdigest()[:16]
    return Result(report, bb)


def _narr(bb) -> dict:
    n = bb._d["narrative"]
    return dict(findings=n["findings"], caveats=n["caveats"], source="llm" if n["findings"] or n["caveats"] else "none")


def _facts(r: dict) -> str:
    d = r["decision"]
    top = next((h for h in r["hypotheses"] if h["id"] == d["leaderId"]), None)
    s = f"Decision: {d['action']}. " + (f"Leading hypothesis: {top['title']}, confidence {top['confidence']}. " if top else "")
    if r["ranking"] and r["ranking"].get("recommended"):
        rec = next(x for x in r["ranking"]["ranked"] if x["recommended"])
        s += f"Recommended (not executed): {rec['title']}, predicted success {round(rec['pSuccess'] * 100)}%."
    return s


def build_report(bb: Blackboard, agents: list[Agent], runs: list[dict], failure: str | None, llm, seed: int, th: Thresholds,
                 incident_id: str, source, rounds: int) -> dict:
    d = bb._d
    inp = d["input"]
    topo: Topology = inp["topology"]
    nm = lambda s: topo.services[s].name
    rep: dict = dict(
        incidentId=incident_id, engineVersion=__version__, synthetic=bool(getattr(source, "synthetic", False)), executed=False,
        disclaimer="Every outcome below is a model prediction. Nothing was executed, and no recovery is claimed.",
        alert=dict(inp["alert"], serviceName=nm(inp["alert"]["service"])),
        agents=dict(contracts=[a.contract() for a in agents], runs=runs, evidenceRounds=rounds),
        llm=dict(model=llm.name, role="proposes hypotheses/strategies and writes grounded findings; computes nothing", isTestDouble=llm.name == "scripted-test-double", calls=[]),
        provenance=dict(seed=seed, thresholds=asdict(th), priors=PRIORS, rankingWeights=WEIGHTS, simulationDraws=SM.DRAWS, horizonMin=SM.HORIZON,
                        efficacyNote="Strategy efficacy values are documented assumptions (strategies.py), sampled with spread; they are not measurements."),
        narrative=dict(findings=[], caveats=[], source="deterministic"),
        ranking=None, strategies=[], simulations=None)
    if failure or "assessment" not in d:
        rep["decision"] = dict(action="abstain", leaderId=None, confidence=0.0, rules=[dict(id="AF", name="agent_failure", reason=f"The {failure} agent failed, so no diagnosis can be trusted.")],
                               requiredEvidence=[], explanation=f"Run aborted: the {failure} agent failed. No analysis is reported.")
        rep.update(hypotheses=[], evidence=[], gaps=[], dependency=None, headline="No diagnosis: an agent failed.")
        return rep
    a: Assessment = d["assessment"]
    hyps: list[Hypothesis] = d["hypotheses"]
    ev = d["evidence_telemetry"] + d["dependency"]["evidence"]
    col: Collection = d["collection"]
    g: DependencyGraph = d["graph"]
    dec = a.decision
    leader = next((h for h in hyps if h.id == a.leader), None)
    rep["evidence"] = [asdict(e) for e in ev]
    rep["gaps"] = [asdict(x) for x in col.gaps]
    rep["excludedChanges"] = d["excluded_changes"]
    hs = []
    for h in sorted(hyps, key=lambda h: -a.scores[h.id].confidence):
        sc = a.scores[h.id]
        status = ("untestable" if h.resolved_weight == 0 else "ruled_out" if sc.contradiction - sc.support >= 1.5 and sc.confidence < 0.05
                  else "leading" if h.id == a.leader and dec.action == "proceed" else "plausible")
        links = lambda st: [dict(expectation=l.expectation, strength=l.strength, evidenceIds=l.evidence_ids, rationale=l.rationale) for l in h.links if l.stance == st]
        hs.append(dict(id=h.id, title=h.title, mechanism=h.mechanism, subject=h.subject, via=h.via, proposedBy=h.proposed_by, llmRationale=h.llm_rationale,
                       confidence=sc.confidence, posterior=sc.posterior, coverage=sc.coverage, explainedSeverity=h.explained, status=status,
                       supporting=links("supporting"), contradicting=links("contradicting"),
                       missing=[dict(id=m.id, description=m.description, importance=m.importance, obtainable=m.request is not None) for m in h.missing],
                       factors=[f for f in sc.factors if f["label"] != "Links"], links=next(f["rows"] for f in sc.factors if f["label"] == "Links")))
    rep["hypotheses"] = hs
    rep["unknownMass"] = a.unknown
    rep["decision"] = dict(action=dec.action, leaderId=a.leader, confidence=dec.confidence, rules=dec.rules, requiredEvidence=dec.required_evidence,
                           explanation=dec.explanation, margin=a.margin, stability=a.stability, leaderPosteriorInterval=list(a.leader_interval))
    br = None
    if leader:
        obs = set(d["dependency"]["observed"]) | set(col.anomalies)
        br = g.blast_radius(leader.subject, obs, set(col.no_metrics))
        br["observedAffected"] = sorted(obs)
        br["paths"] = {u: g.path(leader.subject, u) for u in br["user_facing_impacted"]}
    rep["blastRadius"] = br
    crit = d["dependency"]["criticality"]
    rep["dependency"] = dict(criticalityTop=sorted(((k, v) for k, v in crit.items()), key=lambda kv: -kv[1]["pagerank"])[:5], spofs=sorted(k for k, v in crit.items() if v["spof"]),
                             sharedResources=d["dependency"]["shared_resources"], unobservable=d["dependency"]["unknown"])
    if dec.action == "abstain":
        rep["headline"] = ("ABSTAIN: the evidence does not support a confident diagnosis. " + "; ".join(r["name"].replace("_", " ") for r in dec.rules) + ".")
    else:
        rep["headline"] = f"Leading hypothesis: {leader.title} (confidence {dec.confidence:.2f}). Recovery is a prediction and needs human approval."
    if "strategies" in d:
        sims, base = d["simulations"], d["baseline"]
        rep["strategies"] = [dict(id=s.id, kind=s.kind, target=s.target, title=s.title, proposedBy=s.proposed_by, steps=s.steps, reversibility=s.reversibility, rollback=s.rollback,
                                  cost=s.cost, sideEffects=[dict(text=t, impact=v) for t, v in s.side_effects], blockedBy=d["blocked"][s.id],
                                  preconditions=[dict(text=t, verified=v) for t, v in s.preconditions],
                                  assumedEffects=[asdict(e) for e in s.effects]) for s in d["strategies"]]
        rep["simulations"] = dict(baseline=base, strategies=sims, fidelity=d["fidelity"], alternativesSimulated=len(sims),
                                  note="'do-nothing' is the reference. All values are predictions from a model calibrated on observed stress, with the fidelity shown.")
        rep["ranking"] = d["ranking"] if "ranking" in d else None
        if rep["ranking"] and not rep["ranking"]["recommended"]:
            rep["headline"] = (f"Leading hypothesis: {leader.title} (confidence {dec.confidence:.2f}). No strategy is predicted to restore the SLO, "
                               "so none is recommended; see the labelled partial mitigation, if any. A human decides.")
    return rep
