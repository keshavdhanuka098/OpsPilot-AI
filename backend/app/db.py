"""SQLite persistence: JSON documents + an append-only, hash-chained audit log.

Everything the platform learns (incidents, evidence, approvals, executions, simulations,
reports, memory) is stored here so it survives restarts.
"""
from __future__ import annotations

import json
import sqlite3
import threading
from typing import Any, Callable, Iterable

from .util import canonical, now_ms, sha256

DOC_TABLES = ("incidents", "approvals", "executions", "simulations", "memory", "reports", "predictions")


class Store:
    def __init__(self, path: str):
        self.path = path
        self._lock = threading.RLock()
        self._db = sqlite3.connect(path, check_same_thread=False, isolation_level=None)
        self._db.row_factory = sqlite3.Row
        self._db.execute("PRAGMA journal_mode=WAL")
        self._db.execute("PRAGMA foreign_keys=ON")
        self._init()

    def _init(self) -> None:
        with self._lock:
            for t in DOC_TABLES:
                self._db.execute(
                    f"CREATE TABLE IF NOT EXISTS {t} (id TEXT PRIMARY KEY, incident_id TEXT, ts INTEGER NOT NULL, doc TEXT NOT NULL)"
                )
                self._db.execute(f"CREATE INDEX IF NOT EXISTS {t}_inc ON {t}(incident_id)")
            self._db.execute("CREATE TABLE IF NOT EXISTS counters (name TEXT PRIMARY KEY, value INTEGER NOT NULL)")
            self._db.execute(
                """CREATE TABLE IF NOT EXISTS audit (
                    seq INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER NOT NULL, actor TEXT NOT NULL, auth TEXT NOT NULL,
                    event TEXT NOT NULL, incident_id TEXT, data TEXT NOT NULL, prev_hash TEXT NOT NULL, hash TEXT NOT NULL)"""
            )
            self._db.execute(
                """CREATE TABLE IF NOT EXISTS tool_calls (
                    id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER NOT NULL, incident_id TEXT, agent TEXT NOT NULL, tool TEXT NOT NULL,
                    ok INTEGER NOT NULL, attempts INTEGER NOT NULL, recovered INTEGER NOT NULL, used_fallback INTEGER NOT NULL,
                    error_class TEXT, duration_ms INTEGER NOT NULL)"""
            )
            self._db.execute(
                "CREATE TABLE IF NOT EXISTS activity (id TEXT PRIMARY KEY, ts INTEGER NOT NULL, incident_id TEXT, tone TEXT NOT NULL, message TEXT NOT NULL)"
            )

    # ------------------------------------------------------------------ docs
    def put(self, table: str, id: str, doc: dict, incident_id: str | None = None, ts: int | None = None) -> None:
        assert table in DOC_TABLES
        with self._lock:
            self._db.execute(
                f"INSERT INTO {table}(id, incident_id, ts, doc) VALUES(?,?,?,?) "
                f"ON CONFLICT(id) DO UPDATE SET doc=excluded.doc, incident_id=excluded.incident_id",
                (id, incident_id, ts if ts is not None else now_ms(), json.dumps(doc, default=str)),
            )

    def get(self, table: str, id: str) -> dict | None:
        with self._lock:
            row = self._db.execute(f"SELECT doc FROM {table} WHERE id=?", (id,)).fetchone()
        return json.loads(row["doc"]) if row else None

    def list(self, table: str, incident_id: str | None = None, order: str = "ts ASC") -> list[dict]:
        q = f"SELECT doc FROM {table}"
        args: tuple = ()
        if incident_id is not None:
            q += " WHERE incident_id=?"
            args = (incident_id,)
        with self._lock:
            rows = self._db.execute(q + f" ORDER BY {order}", args).fetchall()
        return [json.loads(r["doc"]) for r in rows]

    def count(self, table: str) -> int:
        with self._lock:
            return int(self._db.execute(f"SELECT COUNT(*) c FROM {table}").fetchone()["c"])

    def update(self, table: str, id: str, fn: Callable[[dict], Any]) -> dict:
        """Atomic read-modify-write. `fn` mutates the doc in place."""
        with self._lock:
            doc = self.get(table, id)
            if doc is None:
                raise KeyError(id)
            fn(doc)
            row = self._db.execute(f"SELECT incident_id, ts FROM {table} WHERE id=?", (id,)).fetchone()
            self.put(table, id, doc, row["incident_id"], row["ts"])
            return doc

    def next_id(self, name: str, start: int, prefix: str, width: int = 0) -> str:
        with self._lock:
            row = self._db.execute("SELECT value FROM counters WHERE name=?", (name,)).fetchone()
            value = (row["value"] if row else start) + 1
            self._db.execute(
                "INSERT INTO counters(name,value) VALUES(?,?) ON CONFLICT(name) DO UPDATE SET value=excluded.value", (name, value)
            )
        return f"{prefix}-{str(value).zfill(width)}"

    # ----------------------------------------------------------------- audit
    def audit(self, actor: str, auth: str, event: str, incident_id: str | None, data: dict) -> dict:
        with self._lock:
            last = self._db.execute("SELECT hash FROM audit ORDER BY seq DESC LIMIT 1").fetchone()
            prev = last["hash"] if last else "GENESIS"
            ts = now_ms()
            body = {"ts": ts, "actor": actor, "auth": auth, "event": event, "incident": incident_id, "data": data}
            h = sha256({"prev": prev, **body})
            cur = self._db.execute(
                "INSERT INTO audit(ts,actor,auth,event,incident_id,data,prev_hash,hash) VALUES(?,?,?,?,?,?,?,?)",
                (ts, actor, auth, event, incident_id, canonical(data), prev, h),
            )
            return {"seq": cur.lastrowid, **body, "hash": h, "prevHash": prev}

    def audit_rows(self, incident_id: str | None = None, event_prefix: str | None = None) -> list[dict]:
        q, args = "SELECT * FROM audit", []
        conds = []
        if incident_id is not None:
            conds.append("incident_id=?")
            args.append(incident_id)
        if event_prefix:
            conds.append("event LIKE ?")
            args.append(event_prefix + "%")
        if conds:
            q += " WHERE " + " AND ".join(conds)
        with self._lock:
            rows = self._db.execute(q + " ORDER BY seq ASC", args).fetchall()
        return [
            dict(seq=r["seq"], ts=r["ts"], actor=r["actor"], auth=r["auth"], event=r["event"], incident=r["incident_id"],
                 data=json.loads(r["data"]), hash=r["hash"], prevHash=r["prev_hash"])
            for r in rows
        ]

    def verify_audit_chain(self) -> tuple[bool, int | None]:
        """Recompute the chain. Returns (ok, first_bad_seq)."""
        with self._lock:
            rows = self._db.execute("SELECT * FROM audit ORDER BY seq ASC").fetchall()
        prev = "GENESIS"
        for r in rows:
            body = {"ts": r["ts"], "actor": r["actor"], "auth": r["auth"], "event": r["event"], "incident": r["incident_id"],
                    "data": json.loads(r["data"])}
            if r["prev_hash"] != prev or sha256({"prev": prev, **body}) != r["hash"]:
                return False, r["seq"]
            prev = r["hash"]
        return True, None

    # ------------------------------------------------------------ tool calls
    def log_tool_call(self, incident_id: str | None, agent: str, tool: str, ok: bool, attempts: int, recovered: bool,
                      used_fallback: bool, error_class: str | None, duration_ms: int) -> None:
        with self._lock:
            self._db.execute(
                "INSERT INTO tool_calls(ts,incident_id,agent,tool,ok,attempts,recovered,used_fallback,error_class,duration_ms) VALUES(?,?,?,?,?,?,?,?,?,?)",
                (now_ms(), incident_id, agent, tool, int(ok), attempts, int(recovered), int(used_fallback), error_class, duration_ms),
            )

    def tool_calls(self) -> list[dict]:
        with self._lock:
            return [dict(r) for r in self._db.execute("SELECT * FROM tool_calls ORDER BY id ASC").fetchall()]

    # -------------------------------------------------------------- activity
    def add_activity(self, id: str, ts: int, incident_id: str | None, tone: str, message: str) -> dict:
        with self._lock:
            self._db.execute(
                "INSERT OR IGNORE INTO activity(id,ts,incident_id,tone,message) VALUES(?,?,?,?,?)", (id, ts, incident_id, tone, message)
            )
        return {"id": id, "ts": ts, "incidentId": incident_id, "tone": tone, "message": message}

    def activity(self, limit: int = 50) -> list[dict]:
        with self._lock:
            rows = self._db.execute("SELECT * FROM activity ORDER BY ts DESC, rowid DESC LIMIT ?", (limit,)).fetchall()
        return [{"id": r["id"], "ts": r["ts"], "incidentId": r["incident_id"], "tone": r["tone"], "message": r["message"]} for r in rows]

    def close(self) -> None:
        with self._lock:
            self._db.close()
