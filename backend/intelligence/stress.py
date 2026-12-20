"""Observed stress: one 0..1 number per service derived from its own metrics (error rate, latency, saturation).

It is deliberately a simple, documented mapping. The hidden truth process in ``synthetic.py`` uses different
curves, so the simulator's reproduction of observed stress is a genuine, imperfect fit (see ``simulation.fidelity``).
"""
from __future__ import annotations

import math

ERR_FULL = 30.0          # % error rate treated as total failure
HEALTHY_BELOW = 0.15     # stress under this is "not affected"


def clamp(x: float, lo: float = 0.0, hi: float = 1.0) -> float:
    return max(lo, min(hi, x))


def stress_from(cur: dict) -> float:
    """cur: {error_rate:(base,cur), latency_p99_ms:(base,cur), saturation_pct:(base,cur)} -> stress in [0,1]."""
    terms = []
    if "error_rate" in cur:
        b, c = cur["error_rate"]
        terms.append(clamp((c - b) / (ERR_FULL - b)))
    if "latency_p99_ms" in cur:
        b, c = cur["latency_p99_ms"]
        terms.append(clamp(math.log2(max(1.0, c / max(1.0, b))) / 4.0))
    if "saturation_pct" in cur:
        c = cur["saturation_pct"][1]
        terms.append(clamp((c - 80.0) / 18.0))
    return round(max(terms), 4) if terms else 0.0
