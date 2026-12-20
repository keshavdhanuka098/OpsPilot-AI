"""Root-cause hypotheses: generation, and evidence-linking through explicit, per-mechanism expectations.

A hypothesis is a claim about mechanism + subject. Each mechanism lists what we would EXPECT to see if it were
true (``Expectation``). Every expectation resolves to exactly one of:

    support      the evidence agrees, with a diagnostic strength 0..1
    contradict   the evidence disagrees: telemetry was READABLE and does not look the way the hypothesis predicts
    neutral      readable, but not informative either way
    missing      the telemetry needed to decide could not be read (a gap, never scored as support or as health)

Candidates come from rules over the dependency graph and the change log. An LLM may propose more (see ``llm.py``);
proposals go through exactly the same expectations, so a proposal can never carry its own evidence.
"""
from __future__ import annotations

from dataclasses import dataclass, field
from typing import Callable

from .collectors import MIN, Collection
from .dependency import observed_stress
from .graph import DependencyGraph
from .models import Change, Evidence, Hypothesis, Link, Missing, Topology, stable_id
from .stress import HEALTHY_BELOW

PRIORS = dict(bad_deploy=0.30, config_change=0.25, resource_saturation=0.20, dependency_degraded=0.25)  # base rates (assumptions)
DEPLOY_LEAD_MAX, CONFIG_LEAD_MAX = 20.0, 25.0       # minutes between a change and the onset it may explain


@dataclass
class Ctx:
    topo: Topology
    graph: DependencyGraph
    col: Collection
    alert: dict
    t0: int
    evidence: list[Evidence]
    stress: dict[str, float]
    probe_gaps: set[tuple[str, str]] = field(default_factory=set)
    _idx: dict = field(default_factory=dict)

    def __post_init__(self):
        for e in self.evidence:
            self._idx.setdefault((e.signal, e.service), []).append(e)

    def ev(self, signal: str, service: str | None) -> Evidence | None:
        v = self._idx.get((signal, service))
        return v[0] if v else None

    def evs(self, signal: str, service: str | None) -> list[Evidence]:
        return self._idx.get((signal, service), [])

    def name(self, s: str) -> str:
        return self.topo.services[s].name

    def change(self, cid: str | None) -> Change | None:
        return next((c for c in self.col.changes if c.id == cid), None)

    def change_ev(self, ch: Change) -> Evidence | None:
        return next((e for e in self._idx.get(("change.recorded", ch.service), []) if e.data["change_id"] == ch.id), None)

    def metric_ev(self, s: str) -> Evidence | None:
        for sig in ("metric.error_onset", "metric.latency_spike", "metric.saturation"):
            e = self.ev(sig, s)
            if e:
                return e
        return self.ev("metric.healthy", s)


@dataclass
class Out:
    verdict: str                     # support | contradict | neutral | missing
    strength: float = 0.0
    evidence: list[str] = field(default_factory=list)
    why: str = ""
    kind: str = ""                   # for missing: the evidence kind that is lacking
    request: dict | None = None


Expect = tuple[str, str, float, Callable[[Hypothesis, Ctx], "Out | None"]]
ids = lambda *es: [e.id for e in es if e is not None]


# ----------------------------------------------------------------------------- shared expectations
def x_precedes(h: Hypothesis, c: Ctx) -> Out | None:
    ch = c.change(h.change_id)
    target = h.via or h.subject
    nm, cmax = c.name(target), (DEPLOY_LEAD_MAX if ch.kind == "deploy" else CONFIG_LEAD_MAX)
    chev = c.change_ev(ch)
    if target in c.col.no_metrics:
        return Out("missing", kind="metric", why=f"{nm} metrics are unavailable, so it cannot be checked that its anomaly follows the change")
    a = c.col.anomalies.get(target)
    mins = round((c.t0 - ch.ts) / MIN, 1)
    if a is None:
        return Out("contradict", 0.95, ids(chev, c.ev("metric.healthy", target)), f"{nm} shows no anomaly although the {ch.kind} was applied {mins} minutes before detection")
    lead = (a["onset_ts"] - ch.ts) / MIN
    me = c.metric_ev(target)
    if lead < -2:
        return Out("contradict", 0.9, ids(chev, me), f"{nm}'s anomaly began {round(-lead, 1)} minutes BEFORE the {ch.kind}, so the change cannot be its cause")
    if lead <= cmax:
        return Out("support", 0.9 if lead <= 15 else 0.7, ids(chev, me), f"{nm}'s anomaly begins {round(max(lead, 0), 1)} minutes after the {ch.kind}")
    return Out("contradict", 0.5, ids(chev, me), f"{nm}'s anomaly begins {round(lead, 1)} minutes after the {ch.kind}, longer than a direct effect usually takes")


def x_new_error_pattern(h: Hypothesis, c: Ctx) -> Out | None:
    s, nm = h.subject, c.name(h.subject)
    ch = c.change(h.change_id)
    if s in c.col.no_logs:
        return Out("missing", kind="log", why=f"{nm} logs are unavailable, so its failure class cannot be characterised")
    if s not in c.col.anomalies and s not in c.col.no_metrics:
        return None                                   # already contradicted by timing; do not double count
    exc = [e for e in c.evs("log.exception", s) if e.data["first_seen"] >= ch.ts - 60_000]
    if exc:
        e = exc[0]
        return Out("support", 0.85, ids(e), f"{nm} logs a new {e.data.get('exception', 'exception')} ({round(e.data['share'] * 100)}% of its errors) that began with the {ch.kind}")
    dep = c.evs("log.dependency_timeout", s) + c.evs("log.pool_timeout", s)
    if dep:
        return Out("contradict", 0.5, ids(dep[0]), f"{nm}'s errors are timeouts on something it calls, not failures in its own code")
    other = [e for sig in ("log.new_pattern", "log.slow_operation") for e in c.evs(sig, s)]
    if other:
        return Out("support", 0.3, ids(other[0]), f"{nm} logs a new error pattern after the {ch.kind}")
    return Out("neutral", why=f"{nm} logs no new error pattern")


def x_deps_healthy(h: Hypothesis, c: Ctx) -> Out | None:
    s = h.subject
    if s not in c.col.anomalies:
        return None
    deps = c.graph.direct_deps(s)
    if not deps:
        return None
    on_s = c.col.anomalies[s]["onset_ts"]
    earlier = [d for d in deps if d in c.col.anomalies and c.col.anomalies[d]["onset_ts"] <= on_s - 60_000]
    if earlier:
        d = earlier[0]
        return Out("contradict", 0.8, ids(c.metric_ev(d)), f"{c.name(d)}, which {c.name(s)} depends on, became anomalous before {c.name(s)} did")
    known = [d for d in deps if d not in c.col.no_metrics]
    unk = [d for d in deps if d in c.col.no_metrics]
    if known and all(d in c.col.healthy for d in known):
        return Out("support", 0.3 if unk else 0.5, ids(*[c.ev("metric.healthy", d) for d in known]),
                   f"Everything {c.name(s)} depends on with telemetry is healthy" + (f" ({len(unk)} dependency has no telemetry)" if unk else ""))
    return Out("neutral")


def _is_source_candidate(h: Hypothesis, c: Ctx) -> bool:
    """A source of a fault must itself be affected (or unobservable). A healthy service is refuted by the timing test."""
    s = h.via or h.subject
    return s in c.col.anomalies or s in c.col.no_metrics or h.subject in c.col.anomalies


def x_blast(h: Hypothesis, c: Ctx) -> Out | None:
    e = c.ev("topology.blast_consistency", h.subject)
    if e is None or not _is_source_candidate(h, c):
        return None
    d = e.data
    if d["recall"] >= 0.75 and d["precision"] >= 0.4 and (d["edges_checked"] < 2 or d["order_consistency"] >= 0.6):
        return Out("support", round(0.3 + 0.6 * min(d["recall"], d["precision"]), 2), ids(e),
                   f"Fault propagation from {c.name(h.subject)} fits the observed pattern (recall {round(d['recall'] * 100)}%, precision {round(d['precision'] * 100)}%)")
    if d["recall"] < 0.6:
        return Out("contradict", round(0.9 * (1 - d["recall"]), 2), ids(e),
                   f"A fault at {c.name(h.subject)} cannot reach {len(d['missed'])} of the services that are anomalous ({', '.join(c.name(m) for m in d['missed'][:3])})")
    if d["edges_checked"] >= 3 and d["order_consistency"] < 0.5:
        return Out("contradict", 0.6, ids(e), "Onset order along dependency edges contradicts propagation from this service")
    return Out("neutral")


def x_magnitude(h: Hypothesis, c: Ctx) -> Out | None:
    """Can this cause, at the stress we OBSERVE on it, account for the severity of the alert once attenuated along the
    strongest path? ``explained`` = predicted / observed alert stress. A cause that explains a small fraction implies
    another cause is also at work, so it is both contradicted and (see scoring) a reason to abstain."""
    src, alert = h.via or h.subject, c.alert["service"]
    a_st, s_st = c.stress.get(alert), c.stress.get(src)
    if src == alert or a_st is None or s_st is None or a_st < HEALTHY_BELOW or src not in c.col.anomalies:
        return None
    tx = c.graph.transmission(src).get(alert, 0.0)
    pred = s_st * tx
    h.explained = round(min(1.0, pred / a_st), 2)
    refs = ids(c.ev("alert.fired", alert), c.metric_ev(src))
    if h.explained < 0.5:
        return Out("contradict", round(0.9 * (1 - h.explained / 0.5), 2), refs,
                   f"{c.name(src)} is stressed {s_st:.2f} and can pass on at most {pred:.2f} to {c.name(alert)}, which shows {a_st:.2f}: it explains only {round(h.explained * 100)}% of the alert")
    if h.explained >= 0.85:
        return Out("support", 0.4, refs, f"{c.name(src)}'s stress ({s_st:.2f}) is large enough to account for {c.name(alert)}'s ({a_st:.2f})")
    return Out("neutral")


def _probe(c: Ctx, kind: str, service: str, importance_kind: str = "probe") -> tuple[Evidence | None, Out | None]:
    e = c.ev(f"probe.{kind}", service)
    if e:
        return e, None
    if (kind, service) in c.probe_gaps:
        return None, Out("missing", kind="probe", why=f"The {kind} probe for {c.name(service)} could not be run")
    return None, Out("missing", kind="probe", why=f"The {kind} probe for {c.name(service)} has not been run",
                     request=dict(type="probe", kind=kind, service=service))


# ----------------------------------------------------------------------------- mechanism-specific expectations
def x_holder_is_subject(h: Hypothesis, c: Ctx) -> Out | None:
    if not h.via:
        return None
    e, miss = _probe(c, "resource_holders", h.via)
    if miss:
        return miss
    share = e.data["holders"].get(h.subject, 0.0)
    if e.data["top"] == h.subject and share >= 40:
        return Out("support", 0.9, ids(e), f"{c.name(h.subject)} holds {round(share)}% of {c.name(h.via)}'s connections")
    if share < 20:
        return Out("contradict", 0.8, ids(e), f"{c.name(h.subject)} holds only {round(share)}% of {c.name(h.via)}'s connections")
    return Out("neutral", why="Connection ownership is inconclusive")


def x_worker_pressure(h: Hypothesis, c: Ctx) -> Out | None:
    if not h.via:
        return None
    s, nm = h.subject, c.name(h.subject)
    if s in c.col.no_logs:
        return Out("missing", kind="log", why=f"{nm} logs are unavailable")
    e = c.ev("log.pool_timeout", s) or c.ev("metric.saturation", s)
    if e:
        return Out("support", 0.6, ids(e), f"{nm} itself shows resource pressure")
    return Out("contradict", 0.3, ids(c.ev("log.quiet", s)), f"{nm} shows no sign of resource pressure")


def x_consumers_starved(h: Hypothesis, c: Ctx) -> Out | None:
    if not h.via:
        return None
    users = [u for u in c.graph.shared_resources().get(h.via, []) if u != h.subject]
    hits = [e for u in users for e in c.evs("log.pool_timeout", u) if e.data.get("resource") in (None, h.via)]
    if hits:
        return Out("support", 0.6, ids(*hits[:3]), f"{len(hits)} other consumers of {c.name(h.via)} log pool-acquisition timeouts")
    if all(u not in c.col.no_logs for u in users):
        return Out("contradict", 0.4, [], f"No other consumer of {c.name(h.via)} logs pool-acquisition timeouts")
    return Out("missing", kind="log", why=f"Consumer logs for {c.name(h.via)} are unavailable")


def x_saturated(h: Hypothesis, c: Ctx) -> Out | None:
    r, nm = h.subject, c.name(h.subject)
    if r in c.col.no_metrics:
        return Out("missing", kind="metric", why=f"{nm} metrics are unavailable")
    e = c.ev("metric.saturation", r)
    if e and e.data["current"] >= 85:
        return Out("support", 0.8, ids(e), f"{nm} is saturated at {round(e.data['current'])}%")
    if r in c.col.anomalies:
        return Out("support", 0.3, ids(c.metric_ev(r)), f"{nm} is degraded but not clearly saturated")
    return Out("contradict", 0.95, ids(c.ev("metric.healthy", r)), f"{nm} is healthy")


def x_no_inducing_change(h: Hypothesis, c: Ctx) -> Out | None:
    r = h.subject
    if not c.col.changes_available:
        return Out("missing", kind="change", why="The change history is unavailable, so a change-induced cause cannot be excluded")
    users = set(c.graph.shared_resources().get(r, [])) | {r}
    on = c.col.anomalies.get(r, {}).get("onset_ts")
    if on is None:
        return None
    near = [ch for ch in c.col.changes if ch.service in users and 0 <= (on - ch.ts) / MIN <= CONFIG_LEAD_MAX]
    if near:
        ch = near[0]
        return Out("contradict", 0.7, ids(c.change_ev(ch)), f"{c.name(ch.service)} was changed {round((on - ch.ts) / MIN, 1)} minutes before {c.name(r)} saturated: a change-induced cause is the better explanation")
    return Out("support", 0.4, [], f"No change to {c.name(r)} or its consumers preceded the saturation")


def x_holders_spread(h: Hypothesis, c: Ctx) -> Out | None:
    e, miss = _probe(c, "resource_holders", h.subject)
    if miss:
        return miss
    if e.data["top_share"] >= 50:
        return Out("contradict", 0.8, ids(e), f"One service ({e.data['top']}) holds {round(e.data['top_share'])}% of {c.name(h.subject)}, which points at that service, not at general load")
    if e.data["top_share"] < 40:
        return Out("support", 0.7, ids(e), f"No single holder dominates {c.name(h.subject)} (largest {round(e.data['top_share'])}%): consistent with general load")
    return Out("neutral")


def x_traffic(h: Hypothesis, c: Ctx) -> Out | None:
    users = [h.subject] + c.graph.shared_resources().get(h.subject, [])
    g = [e for u in users for e in c.evs("metric.traffic_growth", u)]
    if g:
        return Out("support", 0.7, ids(g[0]), f"Traffic grew {g[0].data['ratio']}x on {c.name(g[0].service)}")
    return Out("neutral")


def x_provider_metrics(h: Hypothesis, c: Ctx) -> Out | None:
    s, nm = h.subject, c.name(h.subject)
    if s in c.col.no_metrics:
        return Out("missing", kind="metric", why=f"{nm} latency and error metrics are unavailable; this is the most decisive missing signal")
    a = c.col.anomalies.get(s)
    if a is None:
        return Out("contradict", 0.95, ids(c.ev("metric.healthy", s)), f"{nm} is healthy, so it cannot be the source")
    dep_on = [d for d in c.graph.dependents(s) if d in c.col.anomalies]
    first = all(a["onset_ts"] <= c.col.anomalies[d]["onset_ts"] + 60_000 for d in dep_on)
    return Out("support" if first else "neutral", 0.9 if first else 0.0, ids(c.metric_ev(s)),
               f"{nm} degraded before the services that depend on it" if first else f"{nm} degraded after some of its dependents")


def x_callers_blame(h: Hypothesis, c: Ctx) -> Out | None:
    s, nm = h.subject, c.name(h.subject)
    callers = [d for d in c.graph.dependents(s)]
    hits = [e for d in callers for e in c.evs("log.dependency_timeout", d) if e.data.get("target") == s]
    slow = c.evs("log.provider_slow", s)
    if slow:
        return Out("support", 0.8, ids(slow[0], *hits[:2]), f"{nm}'s own logs show slow provider responses")
    if hits:
        top = max(hits, key=lambda e: e.data["share"])
        return Out("support", round(0.4 + 0.5 * top["data"]["share"] if isinstance(top, dict) else 0.4 + 0.5 * top.data["share"], 2), ids(*hits[:3]),
                   f"Callers log timeouts calling {nm} ({top.data['count']} lines in {c.name(top.service)}, {round(top.data['share'] * 100)}% of its errors)")
    readable = [d for d in callers if d not in c.col.no_logs]
    if readable:
        return Out("contradict", 0.6, [], f"No caller logs timeouts calling {nm}")
    return Out("missing", kind="log", why=f"Caller logs for {nm} are unavailable")


def x_provider_side(h: Hypothesis, c: Ctx) -> Out | None:
    if c.topo.services[h.subject].role != "external":
        return None
    e, miss = _probe(c, "provider_span", h.subject)
    if miss:
        return miss
    pct = e.data["provider_hop_pct"]
    if pct >= 70:
        return Out("support", 0.9, ids(e), f"{round(pct)}% of slow spans are in the provider hop, outside our estate")
    if pct < 30:
        return Out("contradict", 0.8, ids(e), f"Only {round(pct)}% of slow spans are in the provider hop: the delay is inside our estate")
    return Out("neutral")


def x_internal_healthy(h: Hypothesis, c: Ctx) -> Out | None:
    alert = c.alert["service"]
    res = [r for r in c.graph.upstream_deps(alert) if c.topo.services[r].role == "resource" and r != h.subject]
    bad = [r for r in res if r in c.col.anomalies]
    if bad:
        return Out("contradict", 0.6, ids(c.metric_ev(bad[0])), f"{c.name(bad[0])} is also anomalous, an internal alternative")
    known = [r for r in res if r not in c.col.no_metrics]
    if known:
        return Out("support", 0.5, ids(*[c.ev("metric.healthy", r) for r in known]), "Shared internal resources are healthy")
    return None


EXPECT: dict[str, list[Expect]] = {
    "bad_deploy": [
        ("deploy_precedes_onset", "The service's anomaly begins shortly after the deploy", 1.0, x_precedes),
        ("new_exception_after_deploy", "A new error class appears in the service's logs with the deploy", 0.8, x_new_error_pattern),
        ("dependencies_healthy", "The service's own dependencies are healthy", 0.6, x_deps_healthy),
        ("blast_consistent", "Observed anomalies fit propagation from this service", 0.7, x_blast),
        ("explains_magnitude", "The service's stress is large enough to explain the alert", 0.5, x_magnitude)],
    "config_change": [
        ("config_precedes_onset", "The affected component's anomaly begins shortly after the config change", 1.0, x_precedes),
        ("holder_is_subject", "The changed service holds most of the shared resource", 0.9, x_holder_is_subject),
        ("worker_pressure", "The changed service itself shows resource pressure", 0.6, x_worker_pressure),
        ("consumers_starved", "Other consumers of the shared resource time out acquiring it", 0.5, x_consumers_starved),
        ("new_error_pattern", "A new error class appears in the changed service's logs", 0.5, lambda h, c: None if h.via else x_new_error_pattern(h, c)),
        ("blast_consistent", "Observed anomalies fit propagation from this service", 0.7, x_blast),
        ("explains_magnitude", "The stressed resource is large enough to explain the alert", 0.5, x_magnitude)],
    "resource_saturation": [
        ("resource_saturated", "The resource is saturated", 1.0, x_saturated),
        ("no_inducing_change", "No change to the resource or its consumers precedes the saturation", 0.7, x_no_inducing_change),
        ("holders_spread", "No single consumer dominates the resource", 0.7, x_holders_spread),
        ("traffic_growth", "Traffic grew on the resource or its consumers", 0.5, x_traffic),
        ("blast_consistent", "Observed anomalies fit propagation from this resource", 0.7, x_blast),
        ("explains_magnitude", "The resource's stress is large enough to explain the alert", 0.5, x_magnitude)],
    "dependency_degraded": [
        ("dependency_metrics", "The dependency's own metrics show degradation before its callers", 1.0, x_provider_metrics),
        ("callers_blame_dependency", "Callers' logs show timeouts calling the dependency", 0.8, x_callers_blame),
        ("provider_side_delay", "Tracing places the delay at the provider", 0.8, x_provider_side),
        ("internal_healthy", "Shared internal resources are healthy", 0.5, x_internal_healthy),
        ("blast_consistent", "Observed anomalies fit propagation from this dependency", 0.7, x_blast),
        ("explains_magnitude", "The dependency's stress is large enough to explain the alert", 0.5, x_magnitude)],
}


# ----------------------------------------------------------------------------- generation
def _closure(c: Ctx) -> set[str]:
    base = {c.alert["service"]} | set(c.graph.upstream_deps(c.alert["service"]))
    for r, users in c.graph.shared_resources().items():
        if r in base:
            base |= set(users)
    return base


def _via(c: Ctx, s: str) -> str | None:
    """The shared resource through which a change to ``s`` can act: the one it can exhaust that is most stressed."""
    cands = [ct.resource for ct in c.topo.contentions if ct.consumer == s]
    cands = [r for r in cands if r in c.col.anomalies or r in c.col.no_metrics]
    return max(cands, key=lambda r: c.stress.get(r, 0.0)) if cands else None


def make(mechanism: str, subject: str, c: Ctx, change: Change | None = None) -> Hypothesis:
    nm = c.name(subject)
    via = _via(c, subject) if mechanism == "config_change" else None
    if mechanism == "bad_deploy":
        t, d = f"Bad deploy of {nm} ({change.ref})", f"{change.summary} introduced a fault in {nm} that propagates to its callers."
    elif mechanism == "config_change":
        t = f"Config change on {nm} ({change.ref})" + (f" exhausting {c.name(via)}" if via else "")
        d = f"{change.summary} " + (f"lets {nm} hold {c.name(via)} capacity, starving its other consumers." if via else f"degrades {nm}.")
    elif mechanism == "resource_saturation":
        t, d = f"{nm} saturated", f"{nm} cannot serve its load, with no change that explains it."
    else:
        t, d = f"{nm} degraded", f"Slow or failing responses from {nm} time out its callers."
    return Hypothesis(stable_id("H", mechanism, subject, change.id if change else ""), mechanism, subject, t, d,
                      change.id if change else None, via)


def generate(c: Ctx) -> tuple[list[Hypothesis], list[dict]]:
    """Rule-based candidates + the list of changes ruled out structurally (reported for transparency)."""
    clo, out, excluded = _closure(c), [], []
    for ch in c.col.changes:
        if ch.service in clo:
            out.append(make("bad_deploy" if ch.kind == "deploy" else "config_change", ch.service, c, ch))
        else:
            excluded.append(dict(change=ch.id, service=ch.service, ref=ch.ref,
                                 reason=f"{c.name(ch.service)} is not upstream of, or sharing a resource with, anything {c.name(c.alert['service'])} depends on"))
    deps = set(c.graph.upstream_deps(c.alert["service"]))
    for s in sorted(clo):
        role = c.topo.services[s].role
        if role == "resource" and (s in c.col.anomalies or s in c.col.no_metrics):
            out.append(make("resource_saturation", s, c))
        if s in deps and (role == "external" or (s in c.col.no_metrics and role != "resource")):
            out.append(make("dependency_degraded", s, c))
    return out, excluded


def link_evidence(h: Hypothesis, c: Ctx) -> Hypothesis:
    """Evaluate every expectation of the hypothesis' mechanism against the evidence."""
    h.links, h.missing, h.resolved_weight, h.total_weight, h.explained = [], [], 0.0, 0.0, None
    for eid, text, imp, fn in EXPECT[h.mechanism]:
        o = fn(h, c)
        if o is None:
            continue
        h.total_weight += imp
        if o.verdict == "missing":
            h.missing.append(Missing(stable_id("M", h.id, eid), eid, o.why or text, imp, None, o.kind, o.request))
            continue
        h.resolved_weight += imp
        if o.verdict in ("support", "contradict"):
            # Reasoning over the ABSENCE of an event (e.g. "no change preceded it") is anchored to the alert evidence,
            # so every link still points at something attributable.
            refs = list(dict.fromkeys(o.evidence)) or ids(c.ev("alert.fired", c.alert["service"]))
            h.links.append(Link(refs, "supporting" if o.verdict == "support" else "contradicting", round(o.strength, 2), eid, o.why))
    return h
