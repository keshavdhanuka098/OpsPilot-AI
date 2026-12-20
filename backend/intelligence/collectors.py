"""Evidence collection: raw telemetry -> attributable, identified ``Evidence`` items.

Principles
----------
* Every Evidence carries the numbers it was derived from (``data``) so any claim can be checked.
* Telemetry that cannot be read becomes a ``Gap``. A gap is NOT evidence of health and is never scored as support.
* A service whose telemetry IS readable and shows nothing yields explicit "healthy"/"quiet" evidence, which is
  what allows hypotheses to be contradicted, not just unsupported.
* Probes (expensive, targeted measurements such as connection holders) are fetched only on request.
"""
from __future__ import annotations

import re
import statistics
from dataclasses import dataclass, field

from .models import Change, Evidence, Gap, LogLine, SourceUnavailable, TelemetrySource, Topology, stable_id

MIN = 60_000
BASELINE_N = 30                      # first 30 one-minute points are the baseline
RELIABILITY = dict(metric=0.90, log=0.80, change=0.95, probe=0.90, topology=0.70, alert=1.0)
METRIC_NAMES = ("error_rate", "latency_p99_ms", "saturation_pct", "rps")
PROBES = {"resource_holders": "resource", "provider_span": "external"}   # probe kind -> role it applies to


# ----------------------------------------------------------------------------- metric shift detection
def _thresholds(metric: str, base: float) -> tuple[float, float]:
    """(noise floor for the robust scale, minimum absolute increase for a shift to matter)."""
    return {"error_rate": (0.15, 0.8), "latency_p99_ms": (0.04 * abs(base) + 1, 0.4 * abs(base)),
            "saturation_pct": (1.5, 8.0), "rps": (0.06 * abs(base) + 1, 0.3 * abs(base))}[metric]


def detect_shift(points: list[tuple[int, float]], metric: str) -> dict | None:
    """Sustained upward shift versus a robust baseline (median/MAD of the first 30 minutes).

    A shift needs three consecutive points that are both statistically (z > 4) and practically large, so a single
    outlier spike is ignored. The onset is walked back to the first point that already departs from baseline.
    """
    if len(points) < BASELINE_N + 6:
        return None
    vals = [v for _, v in points]
    base = statistics.median(vals[:BASELINE_N])
    mad = statistics.median(abs(x - base) for x in vals[:BASELINE_N]) * 1.4826
    floor, min_abs = _thresholds(metric, base)
    scale = max(mad, floor)
    z = [(x - base) / scale for x in vals]
    high = lambda i: z[i] > 4.0 and vals[i] - base >= min_abs
    for i in range(BASELINE_N, len(vals) - 2):
        if high(i) and high(i + 1) and high(i + 2):
            j = i
            while j - 1 >= BASELINE_N and z[j - 1] > 2.0:
                j -= 1
            cur = statistics.median(vals[-3:])
            return dict(onset_ts=points[j][0], baseline=round(base, 3), current=round(cur, 3), peak=round(max(vals[j:]), 3),
                        ratio=round(cur / base, 2) if base > 1e-6 else None, z_peak=round(max(z[j:]), 1))
    return None


# ----------------------------------------------------------------------------- log analysis
_UUID = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}", re.I)
_HEX = re.compile(r"\b[0-9a-f]{6,}\b", re.I)
_NUM = re.compile(r"\d+(?:\.\d+)?")
_CALLER = re.compile(r"caller=\S+")


def normalise(msg: str) -> str:
    m = _UUID.sub("<id>", msg)
    m = _CALLER.sub("caller=<svc>", m)
    m = _HEX.sub(lambda x: "<hex>" if re.search(r"[a-f]", x.group(0), re.I) and re.search(r"\d", x.group(0)) else x.group(0), m)
    return _NUM.sub("<n>", m)


# (compiled pattern, signal). Order matters: first match wins.
_RULES: list[tuple[re.Pattern, str]] = [
    (re.compile(r"timeout acquiring connection from pool (?P<resource>[\w-]+)", re.I), "log.pool_timeout"),
    (re.compile(r"connection acquire timeout", re.I), "log.pool_timeout"),
    (re.compile(r"(NullPointerException|\w+Exception|Traceback|panic:)"), "log.exception"),
    (re.compile(r"responded in <n>ms \(limit", re.I), "log.provider_slow"),
    (re.compile(r"timeout after <n>ms.*target=(?P<target>[\w-]+)", re.I), "log.dependency_timeout"),
    (re.compile(r"evicted_keys|OOM command not allowed", re.I), "log.cache_pressure"),
    (re.compile(r"\bslow\b", re.I), "log.slow_operation"),
]


def classify(template: str) -> tuple[str, dict]:
    for pat, sig in _RULES:
        m = pat.search(template)
        if m:
            d = {k: v for k, v in m.groupdict().items() if v}
            if sig == "log.exception":
                d["exception"] = m.group(1)
            return sig, d
    return "log.new_pattern", {}


@dataclass
class Collection:
    evidence: list[Evidence] = field(default_factory=list)
    gaps: list[Gap] = field(default_factory=list)
    anomalies: dict[str, dict] = field(default_factory=dict)    # service -> {onset_ts, metrics:{name: shift}}
    healthy: set[str] = field(default_factory=set)               # telemetry readable, no anomaly
    current: dict[str, dict] = field(default_factory=dict)       # service -> {metric: (baseline, current)} (error/latency/saturation)
    no_metrics: set[str] = field(default_factory=set)            # no metric telemetry at all
    no_logs: set[str] = field(default_factory=set)
    changes: list[Change] = field(default_factory=list)
    changes_available: bool = True

    def merge(self, other: "Collection") -> None:
        have = {e.id for e in self.evidence}
        self.evidence += [e for e in other.evidence if e.id not in have]
        gid = {g.id for g in self.gaps}
        self.gaps += [g for g in other.gaps if g.id not in gid]


class Collector:
    def __init__(self, source: TelemetrySource, topo: Topology, t_detect: int, alert: dict):
        self.src, self.topo, self.t0, self.alert = source, topo, t_detect, alert

    # ------------------------------------------------------------------ cheap telemetry
    def collect(self) -> Collection:
        c = Collection()
        a = self.alert
        c.evidence.append(Evidence(stable_id("E", "alert", a["service"]), "alert", "alert.fired", a["service"], self.t0,
                                   f"Alert: {self.topo.services[a['service']].name} {a['metric']} is {a['observed']}% against a {a['threshold']}% SLO",
                                   dict(observed=a["observed"], threshold=a["threshold"]), "alerting", RELIABILITY["alert"]))
        for sid in self.topo.ids():
            self._metrics(sid, c)
            self._logs(sid, c)
        self._changes(c)
        return c

    def _metrics(self, sid: str, c: Collection) -> None:
        name = self.topo.services[sid].name
        shifts: dict[str, dict] = {}
        got = 0
        cur: dict[str, tuple[float, float]] = {}
        for m in METRIC_NAMES:
            try:
                s = self.src.metric(sid, m)
            except SourceUnavailable:
                continue
            got += 1
            vs = [v for _, v in s.points]
            if m != "rps" and len(vs) > BASELINE_N:
                cur[m] = (statistics.median(vs[:BASELINE_N]), statistics.median(vs[-3:]))
            sh = detect_shift(s.points, m)
            if sh:
                shifts[m] = sh
        if got == 0:
            c.no_metrics.add(sid)
            c.gaps.append(Gap(stable_id("G", "metric", sid), "metric", sid, f"{name} metrics unavailable", "unavailable"))
            return
        c.current[sid] = cur
        core = {k: v for k, v in shifts.items() if k != "rps"}
        src = "metrics"
        if "error_rate" in shifts:
            sh = shifts["error_rate"]
            c.evidence.append(Evidence(stable_id("E", "metric.error_onset", sid), "metric", "metric.error_onset", sid, sh["onset_ts"],
                                       f"{name} error rate rose {sh['baseline']}% -> {sh['current']}%", dict(sh, metric="error_rate"), src, RELIABILITY["metric"]))
        if "latency_p99_ms" in shifts:
            sh = shifts["latency_p99_ms"]
            c.evidence.append(Evidence(stable_id("E", "metric.latency_spike", sid), "metric", "metric.latency_spike", sid, sh["onset_ts"],
                                       f"{name} p99 latency rose {round(sh['baseline'])} ms -> {round(sh['current'])} ms ({sh['ratio']}x)", dict(sh, metric="latency_p99_ms"), src, RELIABILITY["metric"]))
        if "saturation_pct" in shifts:
            sh = shifts["saturation_pct"]
            c.evidence.append(Evidence(stable_id("E", "metric.saturation", sid), "metric", "metric.saturation", sid, sh["onset_ts"],
                                       f"{name} saturation rose {round(sh['baseline'])}% -> {round(sh['current'])}%", dict(sh, metric="saturation_pct"), src, RELIABILITY["metric"]))
        if "rps" in shifts:
            sh = shifts["rps"]
            c.evidence.append(Evidence(stable_id("E", "metric.traffic_growth", sid), "metric", "metric.traffic_growth", sid, sh["onset_ts"],
                                       f"{name} traffic rose {round(sh['baseline'])} -> {round(sh['current'])} rps ({sh['ratio']}x)", dict(sh, metric="rps"), src, RELIABILITY["metric"]))
        if core:
            c.anomalies[sid] = dict(onset_ts=min(v["onset_ts"] for v in core.values()), metrics=core)
        else:
            c.healthy.add(sid)
            c.evidence.append(Evidence(stable_id("E", "metric.healthy", sid), "metric", "metric.healthy", sid, None,
                                       f"{name} shows no anomaly in error rate, latency or saturation over the window",
                                       dict(metrics_checked=got), src, RELIABILITY["metric"]))

    def _logs(self, sid: str, c: Collection) -> None:
        name = self.topo.services[sid].name
        try:
            lines = self.src.logs(sid)
        except SourceUnavailable:
            c.no_logs.add(sid)
            c.gaps.append(Gap(stable_id("G", "log", sid), "log", sid, f"{name} logs unavailable", "unavailable"))
            return
        start = self.t0 - 59 * MIN
        split = start + BASELINE_N * MIN
        base_cnt: dict[str, int] = {}
        rec: dict[str, list[LogLine]] = {}
        for l in lines:
            if l.level not in ("WARN", "ERROR"):
                continue
            t = normalise(l.message)
            (base_cnt.__setitem__(t, base_cnt.get(t, 0) + 1) if l.ts < split else rec.setdefault(t, []).append(l))
        total_recent = sum(len(v) for v in rec.values()) or 1
        found = False
        agg: dict[tuple, dict] = {}
        for tpl, ls in rec.items():
            b = base_cnt.get(tpl, 0)
            if not (len(ls) >= 3 and (b == 0 or len(ls) >= 5 * b)):
                continue
            sig, d = classify(tpl)
            key = (sig, d.get("target") or d.get("resource") or d.get("exception") or "")
            e = agg.setdefault(key, dict(sig=sig, d=d, count=0, first=ls[0].ts, example=ls[0].message, baseline=0, templates=[]))
            e["count"] += len(ls)
            e["first"] = min(e["first"], min(l.ts for l in ls))
            e["baseline"] += b
            e["templates"].append(tpl)
        for (sig, k), e in sorted(agg.items(), key=lambda kv: (kv[0][0], kv[0][1])):
            found = True
            share = round(e["count"] / total_recent, 2)
            what = {"log.pool_timeout": "connection-pool acquisition timeouts", "log.exception": f"new exception {e['d'].get('exception', '')}",
                    "log.provider_slow": "slow responses from the upstream provider", "log.dependency_timeout": f"timeouts calling {e['d'].get('target', 'a dependency')}",
                    "log.cache_pressure": "cache eviction / out-of-memory warnings", "log.slow_operation": "a new slow-operation warning",
                    "log.new_pattern": "a new error pattern"}[sig]
            c.evidence.append(Evidence(stable_id("E", sig, sid, k), "log", sig, sid, e["first"],
                                       f"{name} logs: {e['count']} lines of {what} ({round(share * 100)}% of recent warnings/errors), none in the baseline",
                                       dict(e["d"], count=e["count"], share=share, baseline_count=e["baseline"], first_seen=e["first"], example=e["example"][:140]),
                                       "logs", RELIABILITY["log"]))
        if not found:
            c.evidence.append(Evidence(stable_id("E", "log.quiet", sid), "log", "log.quiet", sid, None,
                                       f"{name} logs show no new warning or error pattern", dict(lines=len(lines)), "logs", RELIABILITY["log"]))

    def _changes(self, c: Collection) -> None:
        try:
            chs = self.src.changes()
        except SourceUnavailable:
            c.changes_available = False
            c.gaps.append(Gap(stable_id("G", "change"), "change", None, "Change history (deploys and config) unavailable", "unavailable"))
            return
        for ch in sorted(chs, key=lambda x: x.ts):
            mins = round((self.t0 - ch.ts) / MIN, 1)
            if mins < 0 or mins > 24 * 60:
                continue
            c.changes.append(ch)
            n = self.topo.services[ch.service].name if ch.service in self.topo.services else ch.service
            c.evidence.append(Evidence(stable_id("E", "change.recorded", ch.id), "change", "change.recorded", ch.service, ch.ts,
                                       f"{ch.kind.title()} on {n}: {ch.summary} ({ch.ref}), {mins} minutes before detection",
                                       dict(change_id=ch.id, kind=ch.kind, ref=ch.ref, previous_ref=ch.previous_ref, minutes_before_detect=mins),
                                       "change-log", RELIABILITY["change"]))

    # ------------------------------------------------------------------ on-demand probes
    def fulfil(self, request: dict) -> tuple[Evidence | None, Gap | None]:
        """Run one targeted probe. Returns (evidence, None) or (None, gap). Never invents a result."""
        kind, sid = request["kind"], request["service"]
        gid = stable_id("G", "probe", kind, sid)
        if kind not in PROBES or sid not in self.topo.services or self.topo.services[sid].role != PROBES[kind]:
            return None, Gap(gid, "probe", sid, f"Probe {kind} is not applicable to {sid}", "unavailable")
        name = self.topo.services[sid].name
        try:
            d = self.src.probe(kind, sid)
        except SourceUnavailable:
            return None, Gap(gid, "probe", sid, f"Probe {kind} for {name} is unavailable", "unavailable", request)
        if kind == "resource_holders":
            h = {k: float(v) for k, v in d["holders"].items()}
            top, share = max(sorted(h.items()), key=lambda kv: kv[1])
            return Evidence(stable_id("E", "probe.resource_holders", sid), "probe", "probe.resource_holders", sid, None,
                            f"{name} connection holders: {top} holds {round(share)}% ({', '.join(f'{k} {round(v)}%' for k, v in sorted(h.items(), key=lambda kv: -kv[1]))})",
                            dict(holders=h, top=top, top_share=share), "probe", RELIABILITY["probe"]), None
        share = float(d["provider_hop_pct"])
        return Evidence(stable_id("E", "probe.provider_span", sid), "probe", "probe.provider_span", sid, None,
                        f"{share:g}% of slow {name} spans are spent in the provider hop, outside our estate",
                        dict(provider_hop_pct=share), "probe", RELIABILITY["probe"]), None
