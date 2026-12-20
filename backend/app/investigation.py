"""Evidence-aware root-cause investigation.

Evidence is DERIVED from collected telemetry (never copied from a script). Each hypothesis test emits
supporting / contradicting / missing items with weights. Confidence is an additive, inspectable breakdown:

    gross   = prior + agreement + temporal + mechanism + diversity - contradiction
    overall = gross * (1 - missing_factor) - degraded_source_penalty        (capped at 0.93; never "certain")

Abstention (any one is enough):
    A1  overall confidence below the action threshold
    A2  the top two named hypotheses are too close to tell apart (share margin < 0.15)
    A3  the decisive evidence for the leader is missing and confidence is not already high
    A4  fewer than two independent evidence source kinds are available (cannot corroborate)
    A5  the alerting service itself has no telemetry
    A6  no hypothesis has any supporting evidence
    A7  the "cause not identified" alternative carries >= 30% of the probability mass
"""
from __future__ import annotations

import math
import re
import statistics
from dataclasses import dataclass, field

from .catalog import SERVICES
from .graph import DEGRADED, EstateGraph, state_of

CAP = 0.93
PRIORS = {"change_induced": 0.12, "provider_degraded": 0.08, "consumer_leak": 0.04, "resource_underprovisioned": 0.03, "edge_network": 0.03}
MECH_TAG = {"resource_exhaustion": "pool-exhaustion", "regression": "deploy", "provider_degraded": "payment"}


@dataclass
class Facts:
    t0: int
    alert: dict  # service, errorRate, threshold
    metrics: dict[str, dict | None] = field(default_factory=dict)
    metrics_failed: set[str] = field(default_factory=set)
    series: dict[str, dict] = field(default_factory=dict)
    logs: dict[str, dict] = field(default_factory=dict)
    logs_failed: set[str] = field(default_factory=set)
    changes: list[dict] | None = None
    traces: dict[str, dict | None] = field(default_factory=dict)  # None => unavailable
    extra: dict[str, float | None] = field(default_factory=dict)
    gaps: list[dict] = field(default_factory=list)
    fallback_tools: set = field(default_factory=set)

    @property
    def fallback_sources(self) -> int:
        """Distinct tools answered from the lagging replica (one penalty per tool, not per call)."""
        return len(self.fallback_tools)


@dataclass
class Hyp:
    id: str
    kind: str
    title: str
    description: str
    subject: str | None
    mechanism: str | None = None
    resource: str | None = None
    change: dict | None = None
    fault_kind: str = "unknown"
    items: list[dict] = field(default_factory=list)


def _nm(sid: str) -> str:
    return SERVICES[sid]["name"]


# ----------------------------------------------------------------------------- helpers
def onset_ts(points: list[dict]) -> int | None:
    vals = [p["v"] for p in points]
    if len(vals) < 10:
        return None
    base, peak = statistics.median(vals[:8]), max(vals)
    if peak < base * 1.3 + 0.3:
        return None
    thr = base + 0.25 * (peak - base)
    return next((p["t"] for p in points if p["v"] >= thr), None)


def find_series(facts: Facts, service: str, kind: str) -> dict | None:
    key = {"err": ("error",), "util": ("connection", "utilis", "busy"), "lat": ("latency",)}[kind]
    for s in facts.series.values():
        if s["service"] == service and any(k in s["label"].lower() for k in key):
            return s
    return None


def _mins(ms: float) -> float:
    return round(ms / 60000, 1)


class _Items:
    def __init__(self, hyp_id: str):
        self.h, self.items = hyp_id, []

    def add(self, kind: str, stance: str, title: str, detail: str, service: str | None, weight: float, *, critical: bool = False, remedy: str | None = None):
        self.items.append(dict(kind=kind, stance=stance, title=title, detail=detail, service=service, weight=round(weight, 2),
                               hypothesisIds=[self.h], critical=critical, remedy=remedy))


# ----------------------------------------------------------------------------- hypothesis tests
def _owners(facts: Facts) -> dict | None:
    t = facts.traces.get("connection_owners")
    return t["data"] if isinstance(t, dict) and t.get("data") else None


def _test_resource_exhaustion(h: Hyp, f: Facts, g: EstateGraph, alert: str) -> None:
    c, r, ch = h.subject, h.resource, h.change
    it = _Items(h.id)
    rn, cn = _nm(r), _nm(c)
    before = _mins(f.t0 - ch["ts"])
    it.add("change", "supporting", f"{ch['summary']}", f"{ch['detail']} {before} minutes before detection.", c, 0.9)
    ser = find_series(f, r, "util")
    if ser:
        on = onset_ts(ser["points"])
        vals = [p["v"] for p in ser["points"]]
        if on is not None and on >= ch["ts"] - 60_000:
            dt = round((on - ch["ts"]) / 1000)
            it.add("metric", "supporting", f"{rn} utilisation rose {round(statistics.median(vals[:8]))}% → {round(max(vals))}% after the change",
                   f"Saturation begins about {max(0, dt)} seconds after the change and holds until detection.", r, 0.85)
    elif f.metrics.get(r) is None:
        it.add("metric", "missing", f"{rn} utilisation unavailable", "No utilisation samples were retrieved.", r, 0.5, critical=True,
               remedy=f"Restore the {rn} metrics collector and re-run Dependency Intelligence.")
    owners = _owners(f)
    if owners is not None:
        share = owners.get(c, 0)
        if share >= 40:
            others = ", ".join(f"{_nm(k)} holds {v}" for k, v in sorted(owners.items(), key=lambda kv: -kv[1]) if k in SERVICES and k != c)
            it.add("trace", "supporting", f"{share}% of held connections are tagged app={c}", f"Sampled connection owners at saturation. {others}.", r, 0.8)
        elif share < 25:
            it.add("trace", "contradicting", f"Only {share}% of held connections belong to {cn}", "Ownership does not match the proposed mechanism.", r, 0.7)
        for x in g.direct_dependents(r):
            xs = owners.get(x, 0)
            if x != c and xs >= 15:
                it.add("metric", "contradicting", f"{_nm(x)} connection count is also elevated",
                       f"{xs}% held. Consistent with pool starvation, but a leak would look similar. Weakly contradicts the leading hypothesis.", x, 0.3)
    else:
        it.add("trace", "missing", "Connection-ownership evidence unavailable", "Tracing could not be retrieved from any source, so who holds the connections is inferred only.", r, 0.55,
               critical=True, remedy="Restore connection-ownership tracing or capture a pg_stat_activity snapshot while saturated.")
    # logs: failures come from acquisition, not from queries
    watch = [r] + g.direct_dependents(r)
    got = [s for s in watch if s in f.logs]
    pat = re.compile(r"timeout acquiring|PoolTimeout|pool saturated|acquire timeout|acquire wait", re.I)
    hits = [l for s in got for l in f.logs[s]["lines"] if pat.search(l["message"])]
    slowq = (f.extra.get(f"{r}.slow_queries") or 0) > 0 or any("slow quer" in l["message"].lower() for s in got for l in f.logs[s]["lines"])
    if len(hits) >= 2 and not slowq:
        it.add("log", "supporting", "Timeouts originate from pool acquisition, not from queries", f"{len(hits)} acquisition-timeout lines; no slow-query warnings from the database during the window.", watch[1] if len(watch) > 1 else r, 0.7)
    elif not got:
        it.add("log", "missing", "Logs for the affected services unavailable", "Log queries failed on every source.", r, 0.4, remedy=f"Restore log access for {rn} and its dependants.")
    elif any(f.logs[s].get("stale") for s in got):
        it.add("log", "missing", "Log evidence is incomplete (replica lag)", "Logs came from the lagging replica, so the most recent lines, where saturation shows, are absent.", r, 0.3,
               remedy="Restore the primary log source and re-run the investigation.")
    # ordering
    asr = find_series(f, alert, "err")
    if ser and asr:
        a, b = onset_ts(ser["points"]), onset_ts(asr["points"])
        if a is not None and b is not None and b >= a:
            it.add("metric", "supporting", f"{_nm(alert)} errors lag {rn} saturation by about {max(1, round(_mins(b - a)))} minutes",
                   "Ordering is consistent with downstream propagation, not an independent fault.", alert, 0.6)
    for gp in f.gaps:
        if gp.get("applies") == "resource_exhaustion":
            it.add(gp["kind"], "missing", gp["title"], gp["detail"], gp.get("service"), gp["weight"], remedy=gp.get("remedy"))
    h.items = it.items


def _test_regression(h: Hyp, f: Facts, g: EstateGraph, alert: str) -> None:
    c, ch = h.subject, h.change
    it = _Items(h.id)
    cn = _nm(c)
    it.add("change", "supporting", ch["summary"], f"{ch['detail']} ({_mins(f.t0 - ch['ts'])} minutes before detection).", c, 0.9)
    ser = find_series(f, c, "err")
    if ser:
        on = onset_ts(ser["points"])
        if on is not None and on >= ch["ts"] - 60_000:
            it.add("metric", "supporting", f"{cn} error rate rose only after the change", f"Onset about {max(0, round((on - ch['ts']) / 1000))} seconds after the {ch['kind']}.", c, 0.8)
    stats = (f.logs.get(c) or {}).get("stats")
    if stats:
        total = sum(stats["by_class"].values())
        cls, n = max(stats["by_class"].items(), key=lambda kv: kv[1])
        if total and n / total >= 0.6 and cls != "other":
            it.add("log", "supporting", f"{round(100 * n / total)}% of sampled {cn} errors are “{cls}”", f"Sampled {stats['sampled']} failures. A single new failure class right after a release points at the release.", c, 0.7)
    elif c in f.logs_failed:
        it.add("log", "missing", f"{cn} error logs unavailable", "Could not retrieve logs to characterise the failures.", c, 0.4, remedy=f"Restore log access for {cn}.")
    provs = g.direct_dependencies(c)
    if provs and all((g.stress().get(p) or 0) < DEGRADED for p in provs if g.stress().get(p) is not None):
        it.add("metric", "supporting", "Upstream dependencies are healthy", f"{', '.join(_nm(p) for p in provs)} show no stress, so the fault is local to {cn}.", c, 0.4)
    asr = find_series(f, alert, "err")
    if ser and asr and asr is not ser:
        a, b = onset_ts(ser["points"]), onset_ts(asr["points"])
        if a is not None and b is not None and b >= a:
            it.add("metric", "supporting", f"{_nm(alert)} errors follow {cn} errors", "Downstream failures lag the source, consistent with propagation.", alert, 0.5)
    span = (f.traces.get("span_breakdown") or {}).get("data") if isinstance(f.traces.get("span_breakdown"), dict) else None
    if span and span.get(c, {}).get("handler_exception_pct", 0) >= 70:
        it.add("trace", "supporting", f"{span[c]['handler_exception_pct']}% of {cn} request spans end in a handler exception", "Failures happen inside the service, not while waiting on a dependency.", c, 0.6)
    saturated = [r for r in g.upstream(c) if SERVICES[r]["role"] == "resource" and (g.stress().get(r) or 0) >= DEGRADED]
    if saturated:
        it.add("metric", "contradicting", f"{_nm(saturated[0])} is saturated upstream", "A saturated dependency is a competing explanation for the errors.", saturated[0], 0.5)
    h.items = it.items


def _test_provider(h: Hyp, f: Facts, g: EstateGraph, alert: str) -> None:
    p = h.subject
    it = _Items(h.id)
    pn = _nm(p)
    m = f.metrics.get(p)
    healthy = SERVICES[p]["healthy"]
    if m is None:
        it.add("telemetry", "missing", f"{pn} latency and error metrics", f"Collector unreachable or empty. This is the decisive missing signal.", p, 0.9, critical=True,
               remedy=f"Restore the {pn} metrics collector and re-run Dependency Intelligence.")
    else:
        ratio = m["latencyMs"] / max(1, healthy["latencyMs"])
        if ratio >= 3:
            it.add("metric", "supporting", f"{pn} latency is {round(ratio)}x baseline", f"p99 {round(m['latencyMs'])} ms vs {healthy['latencyMs']} ms baseline.", p, 0.9)
        elif ratio < 1.5:
            it.add("metric", "contradicting", f"{pn} latency is flat", f"p99 stayed near {round(m['latencyMs'])} ms. Rules out provider back-pressure.", p, 0.75)
        if m["errorRate"] >= 5:
            it.add("metric", "supporting", f"{pn} error rate is {m['errorRate']}%", f"Baseline {healthy['errorRate']}%.", p, 0.7)
    stats = (f.logs.get(alert) or {}).get("stats")
    if stats:
        total = sum(stats["by_class"].values())
        key = next((k for k in stats["by_class"] if p.split("-")[0] in k.lower() or "payment" in k.lower()), None)
        if key and total:
            share = stats["by_class"][key] / total
            it.add("log", "supporting", f"{round(100 * share)}% of {_nm(alert)} failures are {key}s", f"Sampled {stats['sampled']} failures.", alert, min(0.85, max(0.3, share * 0.9)))
            if 1 - share >= 0.25:
                rest = [k for k in stats["by_class"] if k != key]
                it.add("log", "contradicting", f"{round(100 * (1 - share))}% of failures are not {key}s", f"Other classes ({', '.join(rest)}) are not explained by {pn} alone.", alert, 0.5)
    pl = [l for l in (f.logs.get(p) or {}).get("lines", []) if re.search(r"upstream=|acquirer|responded in", l["message"])]
    if len(pl) >= 2:
        it.add("log", "supporting", f"{pn} logs show slow upstream responses", pl[0]["message"], p, 0.5)
    pt = f.traces.get("provider_traces")
    if isinstance(pt, dict) and pt.get("data"):
        d = pt["data"]
        it.add("trace", "supporting", f"{d['slow_span_pct']}% of slow authorisation spans are in the {d['where']}", "Provider-side tracing locates the delay outside our estate.", p, 0.8)
    for gp in f.gaps:
        if gp.get("applies") == "provider_degraded":
            it.add(gp["kind"], "missing", gp["title"], gp["detail"], gp.get("service"), gp["weight"], remedy=gp.get("remedy"))
    h.items = it.items


def _test_leak(h: Hyp, f: Facts, g: EstateGraph, alert: str) -> None:
    x, r = h.subject, h.resource
    it = _Items(h.id)
    owners = _owners(f)
    if owners is not None:
        xs = owners.get(x, 0)
        if xs >= 15:
            it.add("metric", "supporting", f"{_nm(x)} connection count is elevated", f"{xs}% of connections held. Compatible with a leak, but also with starvation.", x, 0.3)
        top = max(((k, v) for k, v in owners.items() if k in SERVICES), key=lambda kv: kv[1], default=None)
        if top and top[0] != x and top[1] >= 40:
            it.add("trace", "contradicting", f"{_nm(top[0])} holds {top[1]}% of connections", f"A clear alternative holder exists; {_nm(x)} holds only {owners.get(x, 0)}%.", r, 0.6)
    else:
        it.add("trace", "missing", "Connection ownership unavailable", "A leak cannot be confirmed or excluded without knowing who holds the connections.", r, 0.3, remedy="Restore connection-ownership tracing.")
    if f.changes is not None and not any(c["service"] == x for c in f.changes):
        it.add("change", "contradicting", f"No {_nm(x)} deploy or config change in the last 24 hours", "A regression or leak introduced by a release is unlikely.", x, 0.55)
    h.items = it.items


def _test_underprov(h: Hyp, f: Facts, g: EstateGraph, alert: str) -> None:
    r = h.subject
    it = _Items(h.id)
    cpu = f.extra.get(f"{r}.cpu")
    if cpu is not None:
        if cpu < 60:
            it.add("metric", "contradicting", f"Database CPU at {round(cpu)}%", "The database itself is not under-provisioned.", r, 0.5)
        elif cpu >= 85:
            it.add("metric", "supporting", f"Database CPU at {round(cpu)}%", "The database is running hot.", r, 0.6)
    st = g.stress().get(r)
    if st is not None and st < DEGRADED:
        it.add("metric", "contradicting", f"{_nm(r)} utilisation is normal", f"Observed state {state_of(st)}. Rules out {_nm(r)} capacity as a driver.", r, 0.7)
    elif st is None:
        it.add("telemetry", "missing", f"{_nm(r)} telemetry unavailable", "Cannot assess capacity.", r, 0.4, remedy=f"Restore {_nm(r)} metrics.")
    h.items = it.items


def _test_edge(h: Hyp, f: Facts, g: EstateGraph, alert: str) -> None:
    it = _Items(h.id)
    for gp in f.gaps:
        if gp.get("applies") == "edge_network":
            it.add(gp["kind"], "missing", gp["title"], gp["detail"], gp.get("service"), gp["weight"], remedy=gp.get("remedy"))
    h.items = it.items


# ----------------------------------------------------------------------------- generation
def generate(f: Facts, g: EstateGraph) -> list[Hyp]:
    alert = f.alert["service"]
    anc = set(g.upstream(alert)) | {alert}
    st = g.stress()
    sat = [r for r in anc if SERVICES[r]["role"] == "resource" and ((st.get(r) or 0) >= DEGRADED)]
    hyps: list[Hyp] = []
    n = 0

    def nid() -> str:
        nonlocal n
        n += 1
        return f"h{n}"

    for ch in (f.changes or []):
        c = ch["service"]
        if c not in anc or ch["ts"] > f.t0 or f.t0 - ch["ts"] > 24 * 3600_000:
            continue
        res = next((r for r in sorted(g.downstream(c), key=lambda x: -(st.get(x) or 0)) if r in sat), None)
        if res and SERVICES[c]["role"] in ("worker",):
            hyps.append(Hyp(nid(), "change_induced", f"{_nm(c)} {ch['kind']} change exhausted {_nm(res)}",
                            f"{ch['summary']} let {_nm(c)} hold most {_nm(res)} capacity, starving its other consumers.", c, "resource_exhaustion", res, ch, ch["kind"]))
        else:
            hyps.append(Hyp(nid(), "change_induced", f"{ch['kind'].title()} regression in {_nm(c)}",
                            f"{ch['summary']} introduced a fault in {_nm(c)} that propagates to its consumers.", c, "regression", None, ch, ch["kind"]))
    for p in sorted(anc):
        if SERVICES[p]["role"] == "external":
            hyps.append(Hyp(nid(), "provider_degraded", f"{_nm(p)} upstream latency", f"Slow responses from {_nm(p)} time out {_nm(alert)} requests.", p, "provider_degraded", None, None, "external"))
    for r in sat:
        for x in g.direct_dependents(r):
            if SERVICES[x]["role"] == "service":
                hyps.append(Hyp(nid(), "consumer_leak", f"{_nm(x)} connection leak", f"A leak in {_nm(x)} holds {_nm(r)} connections open until it is exhausted.", x, "leak", r, None, "leak"))
    for r in sorted(anc):
        if SERVICES[r]["role"] == "resource":
            hyps.append(Hyp(nid(), "resource_underprovisioned", f"{_nm(r)} under-provisioned", f"{_nm(r)} cannot serve normal load.", r, "underprovisioned", None, None, "load"))
    if any(gp.get("applies") == "edge_network" for gp in f.gaps):
        hyps.append(Hyp(nid(), "edge_network", "Edge or TLS handshake regression", "Connection setup is slow between the estate and external hosts.", None, "edge", None, None, "unknown"))
    return hyps


TESTS = {"resource_exhaustion": _test_resource_exhaustion, "regression": _test_regression, "provider_degraded": _test_provider,
         "leak": _test_leak, "underprovisioned": _test_underprov, "edge": _test_edge}


def build(f: Facts, g: EstateGraph) -> list[Hyp]:
    alert = f.alert["service"]
    hyps = generate(f, g)
    for h in hyps:
        TESTS[h.mechanism](h, f, g, alert)
    n = 0
    for h in hyps:
        for it in h.items:
            n += 1
            it["id"] = f"ev-{n}"
    return hyps


# ----------------------------------------------------------------------------- scoring
def _mass(h: Hyp, stance: str) -> float:
    return sum(i["weight"] for i in h.items if i["stance"] == stance)


def _raw(h: Hyp) -> float:
    return math.log(PRIORS[h.kind]) + 1.4 * _mass(h, "supporting") - 2.0 * _mass(h, "contradicting")


def _ordering(h: Hyp, f: Facts, g: EstateGraph) -> tuple[float, str]:
    alert = f.alert["service"]
    chain: list[tuple[str, int]] = []
    if h.change:
        chain.append((f"{h.change['kind']} change", h.change["ts"]))
    root = h.subject if h.mechanism in ("resource_exhaustion", "regression", "provider_degraded") else None
    path = g.best_path(root, alert) if root and root in g.g else []
    for n in path:
        for kind in ("util", "err"):
            s = find_series(f, n, kind)
            if s:
                on = onset_ts(s["points"])
                if on is not None:
                    chain.append((n, on))
                    break
    if len(chain) < 2:
        return 0.0, "Too few timestamped signals to verify ordering."
    ok = sum(1 for (_, a), (_, b) in zip(chain, chain[1:]) if b >= a - 30_000)
    frac = ok / (len(chain) - 1)
    names = " → ".join(n for n, _ in chain)
    return frac, f"Signal onsets in order: {names}." if frac == 1 else f"Signal onsets only partly ordered: {names}."


def score(hyps: list[Hyp], f: Facts, g: EstateGraph, similar: list[dict], threshold: float) -> dict:
    """Return hypotheses (with confidence/status), the ConfidenceAnalysis, and the context for the strategist."""
    alert = f.alert["service"]
    avail_kinds = set()
    for h in hyps:
        for i in h.items:
            if i["stance"] != "missing":
                avail_kinds.add(i["kind"])
    missing_all = [i for h in hyps for i in h.items if i["stance"] == "missing"]
    other_raw = math.log(0.35) + 1.2 * sum(i["weight"] for i in missing_all)
    raws = {h.id: _raw(h) for h in hyps}
    z = sum(math.exp(v) for v in raws.values()) + math.exp(other_raw)
    shares = {k: math.exp(v) / z for k, v in raws.items()}
    other_share = math.exp(other_raw) / z
    ranked = sorted(hyps, key=lambda h: -shares[h.id])
    leader = ranked[0] if ranked else None
    reasons: list[str] = []
    abstain_rules: list[str] = []

    if leader is None or _mass(leader, "supporting") == 0:
        abstain_rules.append("A6")
        reasons.append("No hypothesis has any supporting evidence.")

    # ---- additive breakdown for the leader
    factors: list[dict] = []
    overall = 0.0
    prior = 0.05
    if leader:
        tag = MECH_TAG.get(leader.mechanism or "")
        same = [s for s in similar if tag and tag in s["record"].get("tags", []) and s["similarity"] >= 0.2]
        prior = 0.05 + 0.05 * min(2, len(same))
        sup, con, mis = _mass(leader, "supporting"), _mass(leader, "contradicting"), [i for i in leader.items if i["stance"] == "missing"]
        agreement = min(0.36, 0.095 * sup)
        frac, ord_note = _ordering(leader, f, g)
        temporal = round(0.21 * frac, 2)
        sup_items = [i for i in leader.items if i["stance"] == "supporting"]
        mech = 0.17 if any(i["kind"] == "trace" for i in sup_items) else 0.08 if any(i["kind"] == "metric" for i in sup_items) else 0.03 if sup_items else 0.0
        kinds = {i["kind"] for i in sup_items}
        diversity = min(0.10, 0.03 * len(kinds))
        contra = min(0.30, 0.2 * con)
        gross = max(0.0, prior + agreement + temporal + mech + diversity - contra)
        mmass = sum(i["weight"] for i in mis)
        decisive = any(i.get("critical") or i["weight"] >= 0.8 for i in mis)
        mf = min(0.6, 0.25 * mmass + (0.15 if decisive else 0.0))
        missing_delta = -gross * mf
        degraded = -0.03 * f.fallback_sources
        overall = gross + missing_delta + degraded
        factors = [
            dict(label="Prior (base rate from similar past incidents)", delta=round(prior, 2), note=(f"Similar to {', '.join(s['record']['id'] for s in same[:2])} in memory. A prior only; it is never evidence that an action is safe." if same else "No closely similar incident in memory.")),
            dict(label="Evidence agreement", delta=round(agreement, 2), note=f"{sum(1 for i in sup_items)} supporting item{'s' if len(sup_items) != 1 else ''}; none rule the hypothesis out." if con < 0.5 else f"{len(sup_items)} supporting items, partly contradicted."),
            dict(label="Temporal correlation", delta=temporal, note=ord_note),
            dict(label="Causal mechanism plausibility", delta=round(mech, 2), note="Mechanism directly observed in traces." if mech >= 0.17 else "Mechanism seen in metrics only." if mech >= 0.08 else "Mechanism inferred from logs only." if mech else "Mechanism not observed."),
            dict(label="Source diversity", delta=round(diversity, 2), note=("Independent sources: " + ", ".join(sorted(kinds)) + ".") if kinds else "No supporting sources."),
        ]
        if contra:
            factors.append(dict(label="Contradicting evidence", delta=-round(contra, 2), note="; ".join(i["title"] for i in leader.items if i["stance"] == "contradicting")[:160]))
        if mf:
            factors.append(dict(label="Missing evidence", delta=round(missing_delta, 2), note="; ".join(i["title"] for i in sorted(mis, key=lambda i: -i["weight"]))[:200]))
        if degraded:
            factors.append(dict(label="Degraded evidence sources", delta=round(degraded, 2), note=f"{f.fallback_sources} tool call{'s' if f.fallback_sources != 1 else ''} answered from the lagging replica."))
        if overall > CAP:
            factors.append(dict(label="Calibration cap (never certain)", delta=round(CAP - overall, 2), note=f"Confidence is capped at {CAP}."))
            overall = CAP
        overall = max(0.0, round(overall, 2))
        # ---- abstention rules
        if overall < threshold:
            abstain_rules.append("A1")
            reasons.append(f"Confidence {overall:.2f} is below the {threshold:.2f} action threshold.")
        if len(ranked) > 1 and shares[leader.id] - shares[ranked[1].id] < 0.15:
            abstain_rules.append("A2")
            reasons.append("The top two hypotheses cannot be told apart.")
        if decisive and overall < 0.8:
            abstain_rules.append("A3")
            reasons.append("Decisive telemetry for the leading hypothesis is missing.")
    if other_share >= 0.30:
        abstain_rules.append("A7")
        reasons.append(f"The available evidence leaves {round(other_share * 100)}% probability on 'cause not identified'.")
    if len(avail_kinds) < 2:
        abstain_rules.append("A4")
        reasons.append("Fewer than two independent evidence source kinds are available, so nothing can be corroborated.")
    if f.metrics.get(alert) is None and f.alert.get("errorRate") is None:
        abstain_rules.append("A5")
        reasons.append("The alerting service has no telemetry.")
    abstain_rules = sorted(set(abstain_rules))
    decision = "abstain" if abstain_rules else "proceed"

    # ---- final per-hypothesis confidences: leader gets `overall`; the rest share what is left
    rest = [h for h in ranked[1:]]
    rest_shares = {h.id: shares[h.id] for h in rest}
    denom = sum(rest_shares.values()) + other_share
    remaining = max(0.0, 1.0 - overall)
    out_h = []
    for h in ranked:
        if h is leader:
            conf = overall
        else:
            conf = round(remaining * rest_shares[h.id] / denom, 2) if denom else 0.0
        contra_m, sup_m = _mass(h, "contradicting"), _mass(h, "supporting")
        ruled = contra_m >= 0.5 and sup_m <= 0.35 and h is not leader
        status = "ruled_out" if ruled else "leading" if (h is leader and decision == "proceed") else "plausible"
        expl = [i["title"] for i in sorted(h.items, key=lambda i: -i["weight"]) if i["stance"] == "supporting"][:3]
        expl += [i["title"] + " (contradicts)" for i in h.items if i["stance"] == "contradicting"][:2]
        if any(i["stance"] == "missing" for i in h.items):
            expl.append("Evidence is missing: " + "; ".join(i["title"] for i in h.items if i["stance"] == "missing")[:140])
        out_h.append(dict(id=h.id, title=h.title, description=h.description, confidence=conf, status=status, explanation=expl or ["No evidence bears on this hypothesis."]))
    if decision == "abstain":
        out_h.append(dict(id="h-undetermined", title="Cause not identified by the available evidence", description="The evidence does not single out a cause. Treat every named hypothesis as unproven.",
                          confidence=round(remaining * other_share / denom, 2) if denom else round(remaining, 2), status="plausible",
                          explanation=["Decisive evidence is missing or unavailable.", "Acting now would be a guess."]))
    out_h.sort(key=lambda h: -h["confidence"])

    # ---- required evidence from the missing items, most decisive first
    needed, seen = [], set()
    for i in sorted(missing_all, key=lambda i: -i["weight"]):
        r = i.get("remedy")
        if r and r not in seen:
            seen.add(r)
            needed.append(r)
    explanation = ""
    if decision == "proceed" and leader:
        miss = [i for i in leader.items if i["stance"] == "missing"]
        explanation = (f"Independent signals ({', '.join(sorted(kinds))}) agree on one mechanism and the strongest alternatives are contradicted."
                       + (f" {len(miss)} missing artefact{'s' if len(miss) != 1 else ''} lower{'s' if len(miss) == 1 else ''} confidence slightly but do not block action." if miss else "")
                       + (f" Evidence from the lagging replica was used for {f.fallback_sources} call(s)." if f.fallback_sources else ""))
    elif decision == "abstain":
        explanation = ("The evidence does not support a confident diagnosis. Acting now would be a guess, so the agents abstain rather than recommend a recovery. " + " ".join(reasons))
    conf = dict(overall=overall if leader else 0.0, threshold=threshold, decision=decision, explanation=explanation, factors=factors)
    if decision == "abstain":
        conf["abstainReason"] = " ".join(reasons)[:400] + (f" [rules {', '.join(abstain_rules)}]")
        conf["requiredEvidence"] = needed[:3] or ["Restore telemetry for the affected services and re-run the investigation."]
    ctx = None
    if decision == "proceed" and leader:
        ctx = dict(root=leader.subject if leader.mechanism != "leak" else leader.subject, mechanism=leader.mechanism, fault_kind=leader.fault_kind, change=leader.change,
                   resource=leader.resource, alert_service=alert, hypothesis_confidence=overall, hypothesis_id=leader.id)
    return dict(hypotheses=out_h, confidence=conf, items=[i for h in hyps for i in h.items], ctx=ctx, abstainRules=abstain_rules,
                leaderId=leader.id if leader else None, shares={**shares, "other": other_share})
