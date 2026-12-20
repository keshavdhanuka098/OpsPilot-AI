"""In-process WebSocket fan-out. One queue per connected socket; slow consumers drop oldest messages."""
from __future__ import annotations

import asyncio
from collections import defaultdict


class Hub:
    def __init__(self) -> None:
        self._subs: dict[str, set[asyncio.Queue]] = defaultdict(set)

    def subscribe(self, incident_id: str) -> asyncio.Queue:
        q: asyncio.Queue = asyncio.Queue(maxsize=200)
        self._subs[incident_id].add(q)
        return q

    def unsubscribe(self, incident_id: str, q: asyncio.Queue) -> None:
        self._subs[incident_id].discard(q)
        if not self._subs[incident_id]:
            self._subs.pop(incident_id, None)

    def publish(self, incident_id: str, message: dict) -> None:
        for q in list(self._subs.get(incident_id, ())):
            if q.full():
                try:
                    q.get_nowait()
                except asyncio.QueueEmpty:
                    pass
            q.put_nowait(message)

    def subscriber_count(self, incident_id: str) -> int:
        return len(self._subs.get(incident_id, ()))
