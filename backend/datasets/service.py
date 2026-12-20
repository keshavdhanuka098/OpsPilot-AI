"""Thin facade used by the API layer. One short-lived read-only connection per call."""
from __future__ import annotations

from pathlib import Path

from . import DatasetError
from .analysis import analyze_dataset_incident
from .config import dataset_path
from .predictive_overlap import overlap_report
from .repository import TelemetryRepository
from .validation import validate


class DatasetService:
    def __init__(self, path: str | Path | None = None):
        self.path = Path(path).resolve() if path else dataset_path()

    def available(self) -> bool:
        return self.path.is_file()

    def _repo(self) -> TelemetryRepository:
        return TelemetryRepository(self.path)

    def _checked(self) -> TelemetryRepository:
        repo = self._repo()
        v = validate(repo)
        if not v["ok"]:
            repo.close()
            codes = sorted({i["code"] for i in v["issues"] if i["severity"] == "error"})
            raise DatasetError(f"The evidence database failed validation ({', '.join(codes)}); refusing to analyse it.", 422, "dataset_invalid")
        return repo

    def status(self) -> dict:
        if not self.available():
            return dict(available=False, reason=f"No evidence database at {self.path}. Set OPSPILOT_DATASET_DB or restore backend/data/teammate/.")
        with self._repo() as r:
            v = validate(r)
        return dict(available=True, readOnly=True, **{k: v[k] for k in ("ok", "file", "sha256", "errors", "warnings", "info", "issues")},
                    edges=v.get("edges"), notice="Synthetic evidence database. Opened read-only; never modified or merged into the OpsPilot database.")

    def incidents(self) -> list[dict]:
        with self._checked() as r:
            return [dict(id=i["id"], title=i["title"], startedAt=i["started_at"], endedAt=i["ended_at"], firstAlertAt=i["first_alert_at"], severity=i["severity"],
                         metrics=r.count("metrics", i["id"]), logs=r.count("logs", i["id"]), alerts=r.count("alerts", i["id"])) for i in r.incidents()]

    def analyze(self, iid: str, llm=None) -> dict:
        with self._checked() as r:
            return analyze_dataset_incident(r, iid, llm)

    def predictive(self, iid: str) -> dict:
        with self._checked() as r:
            return overlap_report(r, iid)
