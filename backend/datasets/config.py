"""Where the evidence database lives. Never ``OPSPILOT_DB``: that is the application's own read/write database."""
from __future__ import annotations

import hashlib
import os
from pathlib import Path

BACKEND_DIR = Path(__file__).resolve().parent.parent
BUNDLED_DIR = BACKEND_DIR / "data" / "teammate"
BUNDLED_DB = BUNDLED_DIR / "teammate_incidents.db"
MANIFEST = BUNDLED_DIR / "MANIFEST.sha256"


def dataset_path() -> Path:
    """``OPSPILOT_DATASET_DB`` if set, otherwise the bundled copy."""
    raw = os.environ.get("OPSPILOT_DATASET_DB", "").strip()
    return Path(raw).expanduser().resolve() if raw else BUNDLED_DB


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def manifest_hashes() -> dict[str, str]:
    """{relative path: sha256} of the bundled originals, from MANIFEST.sha256 (``<hash>  <relpath>`` per line)."""
    out: dict[str, str] = {}
    if MANIFEST.exists():
        for line in MANIFEST.read_text(encoding="utf-8").splitlines():
            parts = line.split(None, 1)
            if len(parts) == 2 and not line.startswith("#"):
                out[parts[1].strip()] = parts[0]
    return out
