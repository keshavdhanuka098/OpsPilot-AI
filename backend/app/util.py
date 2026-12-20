from __future__ import annotations

import hashlib
import json
import time


def now_ms() -> int:
    return int(time.time() * 1000)


def canonical(obj) -> str:
    return json.dumps(obj, sort_keys=True, separators=(",", ":"), default=str)


def sha256(obj) -> str:
    return hashlib.sha256(canonical(obj).encode()).hexdigest()


def clamp(x: float, lo: float = 0.0, hi: float = 1.0) -> float:
    return max(lo, min(hi, x))


def r1(x: float) -> float:
    return round(x * 10) / 10


def r2(x: float) -> float:
    return round(x * 100) / 100
