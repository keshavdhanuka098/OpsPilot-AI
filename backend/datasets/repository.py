"""Read-only access to the evidence database, in two deliberately separate classes."""
from __future__ import annotations

import sqlite3
from pathlib import Path
from typing import Iterable

from . import DatasetError
from .config import sha256_file

TELEMETRY_TABLES = ("services", "dependencies", "incidents", "incident_demand", "metrics", "logs", "alerts", "deployments",
                    "config_changes", "traces")
DENIED_FOR_ANALYSIS = ("ground_truth", "incident_memory", "simulated_faults")
EVALUATION_TABLES = ("ground_truth", "incidents", "services")

_ALLOWED_ACTIONS = {sqlite3.SQLITE_SELECT, sqlite3.SQLITE_READ, sqlite3.SQLITE_FUNCTION, sqlite3.SQLITE_PRAGMA, sqlite3.SQLITE_RECURSIVE}
_ALLOWED_PRAGMAS = {"table_info", "table_xinfo", "integrity_check", "foreign_key_check", "foreign_key_list", "index_list", "query_only"}


def _authorizer(allowed_tables: Iterable[str]):
    allowed = set(allowed_tables) | {"sqlite_master", "sqlite_schema", "sqlite_temp_master"}

    def cb(action, arg1, arg2, dbname, source):
        if action not in _ALLOWED_ACTIONS:
            return sqlite3.SQLITE_DENY
        if action == sqlite3.SQLITE_READ and arg1 not in allowed:
            return sqlite3.SQLITE_DENY
        if action == sqlite3.SQLITE_PRAGMA and (arg1 or "").lower() not in _ALLOWED_PRAGMAS:
            return sqlite3.SQLITE_DENY
        return sqlite3.SQLITE_OK

    return cb


class _ReadOnly:
    TABLES: tuple[str, ...] = ()

    def __init__(self, path: str | Path):
        self.path = Path(path).resolve()
        if not self.path.is_file():
            raise DatasetError(f"Evidence database not found: {self.path}", 503, "dataset_missing")
        try:
            self._con = sqlite3.connect(self.path.as_uri() + "?mode=ro", uri=True, check_same_thread=False)
            self._con.row_factory = sqlite3.Row
            self._con.execute("PRAGMA query_only=ON")
            self._con.execute("SELECT name FROM sqlite_master LIMIT 1").fetchall()
        except sqlite3.DatabaseError as e:
            raise DatasetError(f"{self.path.name} is not a readable SQLite database: {e}", 422, "dataset_not_sqlite") from e
        self._con.set_authorizer(_authorizer(self.TABLES))

    def close(self) -> None:
        self._con.close()

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        self.close()

    def _q(self, sql: str, args: tuple = ()) -> list[dict]:
        try:
            return [dict(r) for r in self._con.execute(sql, args).fetchall()]
        except sqlite3.DatabaseError as e:
            raise DatasetError(f"Query failed ({e}). The database may not match the expected schema.", 422, "dataset_schema") from e

    def sha256(self) -> str:
        return sha256_file(self.path)


class TelemetryRepository(_ReadOnly):
    TABLES = TELEMETRY_TABLES

    def columns(self, table: str) -> set[str]:
        if table not in TELEMETRY_TABLES:
            raise DatasetError(f"Table {table} is not available to the analysis path.", 403, "dataset_denied")
        return {r["name"] for r in self._q(f"PRAGMA table_info({table})")}

    def table_names(self) -> set[str]:
        return {r["name"] for r in self._q("SELECT name FROM sqlite_master WHERE type='table'")}

    def integrity(self) -> list[str]:
        return [r["integrity_check"] for r in self._q("PRAGMA integrity_check")]

    def foreign_key_violations(self) -> list[dict]:
        return self._q("PRAGMA foreign_key_check")

    def services(self) -> list[dict]:
        return self._q("SELECT * FROM services ORDER BY id")

    def dependencies(self) -> list[dict]:
        return self._q("SELECT * FROM dependencies ORDER BY id")

    def incidents(self) -> list[dict]:
        return self._q("SELECT * FROM incidents ORDER BY id")

    def incident(self, iid: str) -> dict:
        rows = self._q("SELECT * FROM incidents WHERE id=?", (iid,))
        if not rows:
            raise DatasetError(f"Unknown dataset incident '{iid}'.", 404, "dataset_incident_unknown")
        return rows[0]

    def incident_demand(self, iid: str) -> list[dict]:
        return self._q("SELECT * FROM incident_demand WHERE incident_id=? ORDER BY id", (iid,))

    def metrics(self, iid: str) -> list[dict]:
        return self._q("SELECT timestamp, service_id, metric_name, value FROM metrics WHERE incident_id=? ORDER BY timestamp, id", (iid,))

    def logs(self, iid: str) -> list[dict]:
        return self._q("SELECT timestamp, service_id, level, message FROM logs WHERE incident_id=? ORDER BY timestamp, id", (iid,))

    def alerts(self, iid: str) -> list[dict]:
        return self._q("SELECT timestamp, service_id, severity, message FROM alerts WHERE incident_id=? ORDER BY timestamp, id", (iid,))

    def deployments(self, iid: str) -> list[dict]:
        return self._q("SELECT * FROM deployments WHERE incident_id=? ORDER BY timestamp, id", (iid,))

    def config_changes(self, iid: str) -> list[dict]:
        return self._q("SELECT * FROM config_changes WHERE incident_id=? ORDER BY timestamp, id", (iid,))

    def traces(self, iid: str | None = None) -> list[dict]:
        if iid is None:
            return self._q("SELECT * FROM traces ORDER BY incident_id, trace_id, span_order")
        return self._q("SELECT * FROM traces WHERE incident_id=? ORDER BY trace_id, span_order", (iid,))

    def count(self, table: str, iid: str | None = None) -> int:
        if table not in TELEMETRY_TABLES:
            raise DatasetError(f"Table {table} is not available to the analysis path.", 403, "dataset_denied")
        if iid is None:
            return self._q(f"SELECT COUNT(*) c FROM {table}")[0]["c"]
        return self._q(f"SELECT COUNT(*) c FROM {table} WHERE incident_id=?", (iid,))[0]["c"]


class EvaluationRepository(_ReadOnly):
    """Ground truth. Import this ONLY from ``datasets.evaluate``; a test enforces that."""
    TABLES = EVALUATION_TABLES

    def ground_truth(self) -> list[dict]:
        return self._q("SELECT * FROM ground_truth ORDER BY incident_id, id")

    def incident_ids(self) -> set[str]:
        return {r["id"] for r in self._q("SELECT id FROM incidents")}

    def service_ids(self) -> set[str]:
        return {r["id"] for r in self._q("SELECT id FROM services")}
