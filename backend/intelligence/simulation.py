"""Counterfactual simulation of recovery strategies on an independent copy of the dependency model.

Every number produced here is a PREDICTION from a model, labelled as such. Nothing is executed, and nothing is
presented as having recovered.

Model: discrete minutes. Stress s_i in [0,1] per service.
    target_i(t) = max( own_i(t), max_j  k_ji * s_j(t-1) )          (k from the impact graph, jittered per draw)
    s_i(t+1)    = s_i + a * (target_i - s_i),   a = 0.50 rising, 0.35 falling
The hypothesised source carries a constant fault ``own`` calibrated from observed stress. Strategies apply ``Effect``s
after their delay: remove part of the source, scale edge gains, or add a transient spike.

Uncertainty is handled two ways:
* every strategy is simulated UNDER EACH plausible hypothesis (a strategy that only works if the leader is right is
  scored by how likely the leader is, and by its worst plausible case);
* Monte Carlo over action efficacy, effect delay and edge gains (seeded, reproducible).

Fidelity: before any action the model is replayed against the observed stress of every service that has telemetry.
Poor agreement lowers how much the ranking trusts these numbers. Services without telemetry are reported as
not modelled; their state is never invented.
"""
from __future__ import annotations

import math
import random
import statistics
from dataclasses import dataclass

from .collectors import Collection
from .graph import DependencyGraph
from .models import Hypothesis, Strategy, Topology, stable_seed
from .stress import ERR_FULL, clamp

HORIZON, WARM, DRAWS = 40, 15, 48
RISE, FALL = 0.50, 0.35


@dataclass
class Setup:
    graph: DependencyGraph
    topo: Topology
    col: Collection
    alert: dict
    observed: dict[str, float]

    def slo_stress(self) -> float:
        base = self.col.current.get(self.alert["service"], {}).get("error_rate", (0.2, 0))[0]
        return max(0.02, (self.alert["threshold"] - base) / (ERR_FULL - base))

    def source_of(self, h: Hypothesis) -> str:
        return h.subject

    def f0(self, h: Hypothesis) -> float:
        src = self.source_of(h)
        if src in self.observed:
            return clamp(self.observed[src])
        a = self.observed.get(self.alert["service"], 0.5)
        tx = self.graph.transmission(src).get(self.alert["service"], 0.0)
        return clamp(a / max(tx, 0.1))            # back-solved from the alert when the source itself is unobservable


def _gains(setup: Setup, rnd: random.Random | None) -> dict[tuple[str, str], float]:
    imp = setup.graph.impact
    pairs = {(c.consumer, c.resource) for c in setup.topo.contentions}
    g = {}
    for a, b, d in imp.edges(data=True):
        if (b, a) in pairs:        # drop resource -> heavy consumer: it would create a self-sustaining feedback loop
            continue
        g[(a, b)] = d["strength"] * (math.exp(rnd.gauss(0, 0.15)) if rnd else 1.0)
    return g


def _run(setup: Setup, h: Hypothesis, st: Strategy | None, rnd: random.Random | None) -> dict:
    nodes = sorted(setup.graph.impact.nodes)
    gain = _gains(setup, rnd)
    own = {n: 0.0 for n in nodes}
    src = setup.source_of(h)
    own[src] = setup.f0(h)
    s = {n: 0.0 for n in nodes}

    def step():
        new = {}
        for n in nodes:
            tgt = own[n]
            for (a, b), k in gain.items():
                if b == n:
                    tgt = max(tgt, k * s[a])
            tgt = clamp(tgt)
            new[n] = s[n] + (RISE if tgt > s[n] else FALL) * (tgt - s[n])
        s.update(new)

    for _ in range(WARM):
        step()
    steady = dict(s)
    w = {n: setup.topo.services[n].weight for n in nodes}
    imp0 = sum(w[n] * steady[n] for n in nodes) or 1e-9
    effs = []
    if st:
        for e in st.effects:
            if "*" not in e.applies_to and h.mechanism not in e.applies_to:
                continue
            mean = e.mean if rnd is None else rnd.gauss(e.mean, e.sd)
            dl = e.delay_min * (rnd.uniform(0.8, 1.2) if rnd else 1.0)
            effs.append((e, max(0.0, mean) if e.type != "remove_source" else clamp(mean), dl))
    alert, thr = setup.alert["service"], setup.slo_stress()
    traj, peak_imp = [], 0.0
    applied = set()
    for t in range(HORIZON + 1):
        for i, (e, mean, dl) in enumerate(effs):
            if t >= dl and i not in applied:
                applied.add(i)
                if e.type == "remove_source" and e.target in (h.subject, h.via):
                    own[e.target] *= (1 - mean)
                elif e.type == "scale_edges_from":
                    for k in list(gain):
                        if k[0] == e.target:
                            gain[k] *= mean
                elif e.type == "scale_edges_into":
                    for k in list(gain):
                        if k[1] == e.target:
                            gain[k] *= mean
            if e.type == "transient_spike" and dl <= t < dl + 3:
                s[e.target] = max(s[e.target], mean)
        traj.append(s[alert])
        peak_imp = max(peak_imp, sum(w[n] * s[n] for n in nodes))
        step()
    ok_from = next((t for t in range(len(traj)) if all(v <= thr for v in traj[t:])), None)
    imp_end = sum(w[n] * s[n] for n in nodes)
    return dict(traj=traj, recovered=ok_from is not None, ttr=ok_from, residual=min(1.5, imp_end / imp0), steady=steady,
                affected=[n for n in nodes if s[n] >= 0.15], extra_peak=max(0.0, peak_imp / imp0 - 1))


def fidelity(setup: Setup, h: Hypothesis) -> dict:
    """Replay do-nothing under ``h`` (no jitter) and compare with observed stress where telemetry exists."""
    r = _run(setup, h, None, None)
    diffs = {n: r["steady"][n] - v for n, v in setup.observed.items() if n in r["steady"]}
    rmse = math.sqrt(sum(d * d for d in diffs.values()) / len(diffs)) if diffs else 1.0
    return dict(score=round(max(0.0, 1 - 2 * rmse), 3), rmse=round(rmse, 3), compared=len(diffs),
                worst=sorted(((round(abs(d), 2), n) for n, d in diffs.items()), reverse=True)[:3],
                not_modelled=sorted(n for n in setup.topo.services if n in setup.col.no_metrics))


def _pct(xs: list[float], q: float) -> float:
    xs = sorted(xs)
    return xs[min(len(xs) - 1, int(q * len(xs)))]


def simulate(setup: Setup, st: Strategy | None, hyps: list[Hypothesis], weights: dict[str, float], unknown: float, seed: int) -> dict:
    """One strategy (or the do-nothing baseline when ``st`` is None) under every plausible hypothesis."""
    per = {}
    for h in hyps:
        rnd = random.Random(stable_seed("sim", seed, st.id if st else "baseline", h.id))
        runs = [_run(setup, h, st, rnd) for _ in range(DRAWS)]
        ttrs = [r["ttr"] for r in runs if r["ttr"] is not None]
        tr = [[r["traj"][t] for r in runs] for t in range(HORIZON + 1)]
        base = setup.col.current.get(setup.alert["service"], {}).get("error_rate", (0.2, 0))[0]
        err = lambda v: round(base + v * (ERR_FULL - base), 2)
        per[h.id] = dict(
            pRecover=round(len(ttrs) / DRAWS, 3), ttrMedian=statistics.median(ttrs) if ttrs else None, ttrP90=_pct(ttrs, 0.9) if ttrs else None,
            residualMean=round(statistics.mean(r["residual"] for r in runs), 3), residualP90=round(_pct([r["residual"] for r in runs], 0.9), 3),
            extraPeak=round(statistics.mean(r["extra_peak"] for r in runs), 3),
            affectedAfter=sorted({n for r in runs if r["affected"] for n in r["affected"] if sum(n in q["affected"] for q in runs) > DRAWS / 2}),
            alertErrorRate=[dict(minute=t, median=err(statistics.median(tr[t])), p10=err(_pct(tr[t], 0.1)), p90=err(_pct(tr[t], 0.9))) for t in range(0, HORIZON + 1, 2)])
    tot = sum(weights.get(h.id, 0) for h in hyps) or 1.0
    wn = {h.id: weights.get(h.id, 0) / tot for h in hyps}
    agg = lambda key: sum(wn[h.id] * per[h.id][key] for h in hyps)
    plaus = [h for h in hyps if wn[h.id] >= 0.10] or hyps
    ttrs = [per[h.id]["ttrMedian"] for h in hyps if per[h.id]["ttrMedian"] is not None]
    return dict(strategyId=st.id if st else "do-nothing", kind="prediction", perHypothesis=per,
                pSuccess=round((1 - unknown) * agg("pRecover"), 3),
                pSuccessWorst=round(min(per[h.id]["pRecover"] for h in plaus), 3),
                ttrP90=max((per[h.id]["ttrP90"] or HORIZON) for h in plaus), ttrExpected=round(sum(wn[h.id] * (per[h.id]["ttrMedian"] if per[h.id]["ttrMedian"] is not None else HORIZON) for h in hyps), 1),
                residual=round(agg("residualMean"), 3), extraPeak=round(agg("extraPeak"), 3), draws=DRAWS, horizonMin=HORIZON)
