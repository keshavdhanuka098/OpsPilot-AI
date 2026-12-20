import os
import sys
import time

import pytest
from fastapi.testclient import TestClient

sys.path.insert(0, os.path.dirname(os.path.dirname(__file__)))

from app.config import Settings  # noqa: E402
from app.main import create_app  # noqa: E402


def make_settings(tmp_path, **over) -> Settings:
    base = dict(db_path=str(tmp_path / "t.db"), step_delay_s=0.0, tool_timeout_s=0.05, backoff_base_s=0.001, backoff_cap_s=0.004, tool_max_retries=3)
    base.update(over)
    return Settings(**base)


class Api:
    """Thin helper around TestClient."""

    def __init__(self, client: TestClient, headers: dict | None = None):
        self.c, self.h = client, headers or {}

    def get(self, path, headers=None, **kw):
        return self.c.get(path, headers={**self.h, **(headers or {})}, **kw)

    def post(self, path, json=None, headers=None, **kw):
        return self.c.post(path, json=json, headers={**self.h, **(headers or {})}, **kw)

    def wait(self, iid, until=("awaiting_approval", "abstained", "escalated", "resolved", "failed"), timeout=20):
        end = time.time() + timeout
        while time.time() < end:
            inc = self.get(f"/api/incidents/{iid}").json()
            if inc["incident"]["status"] in until:
                return inc
            time.sleep(0.02)
        raise AssertionError(f"timeout waiting for {until}; status={inc['incident']['status']}")

    def run(self, scenario, **kw):
        r = self.post("/api/incidents/simulate", {"scenarioId": scenario})
        assert r.status_code == 200, r.text
        iid = r.json()["id"]
        return iid, self.wait(iid, **kw)


@pytest.fixture
def make_api(tmp_path):
    clients = []

    def _make(**over):
        headers = over.pop("headers", None)
        app = create_app(make_settings(tmp_path, **over))
        tc = TestClient(app)
        tc.__enter__()
        clients.append(tc)
        return Api(tc, headers), app.state.platform

    yield _make
    for c in clients:
        c.__exit__(None, None, None)


@pytest.fixture
def api(make_api):
    return make_api()[0]
