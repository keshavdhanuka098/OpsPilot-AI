"""Evidence-database integration: isolation, read-only access, mapping, validation, ground-truth leakage, evaluation, predictive overlap, API."""
import ast
import json
import shutil
import sqlite3
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.main import create_app
from datasets import DatasetError, evaluate as ev
from datasets.adapter import DatasetTelemetrySource, build_topology, classify_edges, derive_alert, to_ms
from datasets.analysis import analyze_dataset_incident
from datasets.config import BUNDLED_DB, sha256_file
from datasets.predictive_overlap import overlap_report
from datasets.repository import EvaluationRepository, TelemetryRepository
from datasets.service import DatasetService
from datasets.validation import validate
from tests.conftest import Api, make_settings

BACKEND = Path(__file__).resolve().parent.parent
INCIDENTS = [f"INC-00{i}" for i in range(1, 9)]
TRUTH_WORDS = ("ground_truth", "EvaluationRepository", "incident_memory", "simulated_faults")


@pytest.fixture(scope="module")
def tel():
    with TelemetryRepository(BUNDLED_DB) as r:
        yield r


@pytest.fixture
def db_copy(tmp_path):
    p = tmp_path / "copy.db"
    shutil.copy(BUNDLED_DB, p)
    return p


def edit(path, *sql):
    con = sqlite3.connect(path)
    for s in sql:
        con.execute(s)
    con.commit()
    con.close()


def test_bundled_db_matches_manifest_and_teammate_original():
    from datasets.config import manifest_hashes
    m = manifest_hashes()
    assert sha256_file(BUNDLED_DB) == m["teammate_incidents.db"]
    assert sha256_file(BACKEND / "data/teammate/source/create_db.py") == m["source/create_db.py"]
    assert sha256_file(BACKEND / "data/teammate/source/schema.sql") == m["source/schema.sql"]


@pytest.mark.parametrize("sql", ["INSERT INTO services VALUES('x','x','x',1,1,1)", "UPDATE services SET name='x'", "DELETE FROM metrics", "DROP TABLE metrics",
                                 "CREATE TABLE evil(a)", "ATTACH DATABASE ':memory:' AS m", "PRAGMA writable_schema=1", "VACUUM", "BEGIN"])
def test_telemetry_repository_refuses_every_write(tel, sql):
    with pytest.raises(sqlite3.DatabaseError):
        tel._con.execute(sql)


def test_original_file_is_never_changed_or_shadowed(tmp_path):
    before, mtime = sha256_file(BUNDLED_DB), BUNDLED_DB.stat().st_mtime_ns
    svc = DatasetService()
    svc.status(), svc.incidents(), svc.analyze("INC-002"), svc.predictive("INC-001")
    ev.run()
    assert sha256_file(BUNDLED_DB) == before and BUNDLED_DB.stat().st_mtime_ns == mtime
    siblings = {p.name for p in BUNDLED_DB.parent.iterdir()}
    assert not {n for n in siblings if n.endswith(("-journal", "-wal", "-shm"))}


def test_application_database_is_separate_and_unaffected(tmp_path):
    app_db = tmp_path / "app.db"
    app = create_app(make_settings(tmp_path, db_path=str(app_db)))
    with TestClient(app) as tc:
        a = Api(tc)
        assert a.post("/api/datasets/incidents/INC-002/analyze").status_code == 200
        tables = {r[0] for r in sqlite3.connect(app_db).execute("SELECT name FROM sqlite_master WHERE type='table'")}
        assert not tables & {"ground_truth", "metrics", "logs", "services", "dependencies", "incident_memory"}
        assert app.state.platform.store.count("incidents") == 0
        ok, bad = app.state.platform.store.verify_audit_chain()
        assert ok and bad is None
        ev_ = app.state.platform.store.audit_rows(event_prefix="dataset.")
        assert [e["event"] for e in ev_] == ["dataset.analyzed"]


def test_pointing_the_app_store_at_the_evidence_db_is_the_known_hazard(tmp_path):
    """Documents WHY the two databases are never shared: both define `incidents`, with different columns."""
    from app.db import Store
    copy = tmp_path / "danger.db"
    shutil.copy(BUNDLED_DB, copy)
    with pytest.raises(sqlite3.OperationalError):
        Store(str(copy))


@pytest.mark.parametrize("sql", ["SELECT * FROM ground_truth", "SELECT count(*) FROM ground_truth", "SELECT (SELECT count(*) FROM ground_truth)",
                                 "SELECT * FROM main.ground_truth", "SELECT * FROM incident_memory", "SELECT note FROM simulated_faults"])
def test_analysis_repository_cannot_read_ground_truth_or_notes(tel, sql):
    with pytest.raises(sqlite3.DatabaseError):
        tel._con.execute(sql).fetchall()


def test_evaluation_repository_cannot_read_telemetry():
    with EvaluationRepository(BUNDLED_DB) as e:
        assert len(e.ground_truth()) == 8
        with pytest.raises(sqlite3.DatabaseError):
            e._con.execute("SELECT * FROM metrics").fetchall()


def test_analysis_and_prediction_never_issue_sql_touching_ground_truth():
    with TelemetryRepository(BUNDLED_DB) as r:
        seen = []
        r._con.set_trace_callback(seen.append)
        for iid in INCIDENTS:
            validate(r), analyze_dataset_incident(r, iid), overlap_report(r, iid)
        assert seen
        low = " ".join(seen).lower()
        assert not any(w in low for w in ("ground_truth", "incident_memory", "simulated_faults"))


def _imports(path):
    out = []
    for n in ast.walk(ast.parse(path.read_text(encoding="utf-8"))):
        if isinstance(n, ast.Import):
            out += [a.name for a in n.names]
        elif isinstance(n, ast.ImportFrom):
            out += [("." * n.level) + (n.module or "")] + [a.name for a in n.names]
    return out


def test_only_the_evaluation_module_imports_ground_truth_access():
    """Real imports, not prose. Only datasets/evaluate.py may import the evaluation module or EvaluationRepository."""
    for f in (BACKEND / "datasets").glob("*.py"):
        if f.name == "evaluate.py":
            continue
        imps = _imports(f)
        assert "EvaluationRepository" not in imps and not any(i.endswith("evaluate") for i in imps), f.name
        if f.name != "repository.py":
            assert not any(w in f.read_text(encoding="utf-8") for w in ("ground_truth", "incident_memory", "simulated_faults")), f.name
    for pkg in ("app", "intelligence"):
        for f in (BACKEND / pkg).glob("*.py"):
            imps = _imports(f)
            assert "EvaluationRepository" not in imps and "datasets.evaluate" not in imps and not any(i.endswith(".evaluate") and "datasets" in i for i in imps), f.name


def test_reports_contain_no_ground_truth_text():
    with EvaluationRepository(BUNDLED_DB) as e:
        truth = e.ground_truth()
    from intelligence.models import MECHANISMS
    markers = {t["correct_fix"] for t in truth} | {t["root_cause_type"] for t in truth} | {t["notes"] for t in truth if t["notes"]}
    markers -= set(MECHANISMS) | {"resource_saturation", "config_change"}
    with TelemetryRepository(BUNDLED_DB) as r:
        for iid in INCIDENTS:
            blob = json.dumps(analyze_dataset_incident(r, iid)) + json.dumps(overlap_report(r, iid))
            assert not [m for m in markers if m in blob], iid


def test_units_and_unavailable_metrics(tel):
    src = DatasetTelemetrySource(tel, "INC-001")
    raw_err = src.raw("order_svc", "error_rate")[-1][1]
    assert src.metric("order_svc", "error_rate").points[-1][1] == pytest.approx(raw_err * 100)
    raw_u = src.raw("db_pool", "utilization")[-1][1]
    assert src.metric("db_pool", "saturation_pct").points[-1][1] == pytest.approx(raw_u * 100)
    assert src.metric("db_pool", "latency_p99_ms").points[-1][1] == src.raw("db_pool", "latency_ms")[-1][1]
    from intelligence.models import SourceUnavailable
    for svc, name in (("order_svc", "rps"), ("order_svc", "saturation_pct"), ("sync_job", "error_rate")):
        with pytest.raises(SourceUnavailable):
            src.metric(svc, name)
    with pytest.raises(SourceUnavailable):
        src.probe("resource_holders", "db_pool")


def test_changes_do_not_invent_previous_versions(tel):
    ch = {c.id: c for c in DatasetTelemetrySource(tel, "INC-003").changes()}
    cfg = next(c for c in ch.values() if c.kind == "config" and c.ref == "db_client_pool_size")
    assert cfg.previous_ref == "db_client_pool_size=100"
    dep = next(c for c in DatasetTelemetrySource(tel, "INC-002").changes() if c.kind == "deploy" and c.service == "order_svc")
    assert dep.previous_ref is None


def test_timestamps_are_read_as_utc():
    assert to_ms("1970-01-01 00:01:00") == 60_000
    with pytest.raises(DatasetError):
        to_ms("not a time")


def test_ambiguous_edges_are_preserved_not_guessed(tel):
    from datasets import mapping
    assert mapping.EDGE_RESOLUTIONS == {}
    by = {(e["frm"], e["to"]): e for e in classify_edges(tel)}
    assert by[("sync_job", "db_pool")]["status"] == "ambiguous"
    assert by[("order_svc", "payment_gw")]["status"] == "ambiguous" and by[("order_svc", "payment_gw")]["traceContradict"] >= 1
    assert by[("db_pool", "order_svc")]["status"] == "confirmed"
    topo, meta = build_topology(tel)
    assert {(e["frm"], e["to"]) for e in meta["excludedEdges"]} == {("sync_job", "db_pool"), ("order_svc", "payment_gw")}
    assert not topo.contentions
    callers = {(d.caller, d.callee) for d in topo.deps}
    assert ("db_pool", "sync_job") not in callers and ("sync_job", "db_pool") not in callers
    assert ("payment_gw", "order_svc") not in callers and ("order_svc", "payment_gw") not in callers
    assert ("order_svc", "db_pool") in callers
    rep = analyze_dataset_incident(tel, "INC-001")
    assert {(e["frm"], e["to"]) for e in rep["dataset"]["excludedEdges"]} == {("sync_job", "db_pool"), ("order_svc", "payment_gw")}


def test_a_maintainer_resolution_is_honoured_when_provided(tel, monkeypatch):
    from datasets import mapping
    monkeypatch.setitem(mapping.EDGE_RESOLUTIONS, ("sync_job", "db_pool"), "contention")
    topo, meta = build_topology(tel)
    assert [(c.consumer, c.resource) for c in topo.contentions] == [("sync_job", "db_pool")]
    assert ("sync_job", "db_pool") not in {(e["frm"], e["to"]) for e in meta["excludedEdges"]}


def test_alert_derivation_and_refusal_to_guess(tel, db_copy):
    a = derive_alert(tel, "INC-003", DatasetTelemetrySource(tel, "INC-003"))
    assert (a["service"], a["threshold"], a["severity"]) == ("payment_gw", 20.0, "CRITICAL")
    edit(db_copy, "UPDATE alerts SET message='Disk almost full' WHERE incident_id='INC-004'")
    with TelemetryRepository(db_copy) as r:
        with pytest.raises(DatasetError) as e:
            analyze_dataset_incident(r, "INC-004")
        assert e.value.code == "dataset_alert_unparseable"


def test_analysis_is_deterministic_and_executes_nothing(tel):
    a, b = analyze_dataset_incident(tel, "INC-005"), analyze_dataset_incident(tel, "INC-005")
    assert a["reproducibilityHash"] == b["reproducibilityHash"]
    assert "SYNTHETIC" in a["dataset"]["notice"] and "rps" in a["dataset"]["unavailableToEngine"]


def test_bundled_database_validates(tel):
    v = validate(tel)
    assert v["ok"] and v["errors"] == 0
    assert {i["code"] for i in v["issues"] if i["severity"] == "warning"} == {"EDGE_DIRECTION_AMBIGUOUS"}
    assert any(i["code"] == "SERIES_INCOMPLETE" for i in v["issues"])


def test_incompatible_schema_is_rejected(tmp_path):
    p = tmp_path / "bad.db"
    edit(p, "CREATE TABLE services (id TEXT PRIMARY KEY, name TEXT)")
    with TelemetryRepository(p) as r:
        v = validate(r)
    codes = {i["code"] for i in v["issues"]}
    assert not v["ok"] and {"SCHEMA_TABLE_MISSING", "SCHEMA_COLUMN_MISSING"} <= codes
    with pytest.raises(DatasetError) as e:
        DatasetService(p).incidents()
    assert e.value.code == "dataset_invalid"


def test_not_a_sqlite_file_is_rejected(tmp_path):
    p = tmp_path / "x.db"
    p.write_text("this is not sqlite")
    with pytest.raises(DatasetError):
        TelemetryRepository(p)
    with pytest.raises(DatasetError) as e:
        TelemetryRepository(tmp_path / "missing.db")
    assert e.value.status == 503


def test_invalid_relationships_are_detected(db_copy):
    edit(db_copy, "INSERT INTO metrics (incident_id,timestamp,service_id,metric_name,value) VALUES ('INC-001','2026-12-19 10:00:00','ghost_svc','error_rate',0.1)",
         "INSERT INTO dependencies (from_svc,to_svc,strength) VALUES ('order_svc','ghost_svc',0.5)",
         "INSERT INTO logs (incident_id,timestamp,service_id,level,message) VALUES ('INC-999','2026-12-19 10:00:00','order_svc','INFO','x')")
    with TelemetryRepository(db_copy) as r:
        codes = {i["code"] for i in validate(r)["issues"] if i["severity"] == "error"}
    assert {"UNKNOWN_SERVICE_REFERENCE", "DEPENDENCY_UNKNOWN_SERVICE", "UNKNOWN_INCIDENT_REFERENCE"} <= codes


def test_missing_records_are_detected_and_analysis_refuses(db_copy):
    edit(db_copy, "DELETE FROM alerts WHERE incident_id='INC-003'", "DELETE FROM metrics WHERE incident_id='INC-004'")
    with TelemetryRepository(db_copy) as r:
        v = validate(r)
    assert {"NO_ALERTS", "NO_METRICS"} <= {i["code"] for i in v["issues"] if i["severity"] == "error"}
    with pytest.raises(DatasetError):
        DatasetService(db_copy).analyze("INC-003")


def test_modified_copy_is_flagged_as_not_the_original(db_copy):
    edit(db_copy, "UPDATE services SET name='Changed' WHERE id='checkout'")
    with TelemetryRepository(db_copy) as r:
        v = validate(r)
    assert any(i["code"] == "CHECKSUM_DIFFERS_FROM_BUNDLED" for i in v["issues"])


def test_unknown_incident_is_404(tel):
    with pytest.raises(DatasetError) as e:
        analyze_dataset_incident(tel, "INC-404")
    assert e.value.status == 404


def test_evaluation_runs_and_is_honest_about_what_it_is():
    res = ev.run()
    assert [r["incident"] for r in res["rows"]] == INCIDENTS
    md = ev.markdown(res)
    assert "NOT a statistically meaningful" in md and "not an accuracy estimate" in md
    by = {r["incident"]: r for r in res["rows"]}
    assert by["INC-006"]["expectedOutcome"] == "abstain" and by["INC-006"]["decision"] in ("correct_abstain", "wrong_proceed")
    assert by["INC-008"]["expectedOutcome"] == "no_action"
    assert by["INC-008"]["decision"] == "valid_no_action_abstain"
    assert res["summary"]["wrongProceed"] == sum(1 for r in res["rows"] if r["decision"] == "wrong_proceed")
    assert ev.run()["rows"] == res["rows"]


def _fake_report(action, subject, mechanism, others=()):
    hyps = [dict(id="h1", subject=subject, mechanism=mechanism)] + [dict(id=f"h{i+2}", subject=s, mechanism="resource_saturation") for i, s in enumerate(others)]
    return dict(decision=dict(action=action, leaderId="h1", confidence=0.9), hypotheses=hyps)


def test_inc005_primary_and_secondary_are_scored_separately(tel, monkeypatch):
    truth = next(t for t in EvaluationRepository(BUNDLED_DB).ground_truth() if t["incident_id"] == "INC-005")

    monkeypatch.setattr(ev, "analyze_dataset_incident", lambda *_: _fake_report("proceed", "redis_cache", "resource_saturation"))
    row = ev.evaluate_incident(tel, truth)
    assert row["primary"] == dict(subjectMatch=True, mechanismMatch=True) and row["decision"] == "correct_proceed"
    assert row["secondary"] == dict(considered=False, isLeader=False)

    monkeypatch.setattr(ev, "analyze_dataset_incident", lambda *_: _fake_report("proceed", "redis_cache", "resource_saturation", ["message_queue"]))
    row2 = ev.evaluate_incident(tel, truth)
    assert row2["secondary"]["considered"] and row2["primary"] == row["primary"]


def test_decision_classes(tel, monkeypatch):
    rows = {t["incident_id"]: t for t in EvaluationRepository(BUNDLED_DB).ground_truth()}
    run = lambda iid, rep: (monkeypatch.setattr(ev, "analyze_dataset_incident", lambda *_: rep), ev.evaluate_incident(tel, rows[iid])["decision"])[1]
    assert run("INC-008", _fake_report("abstain", "redis_cache", "bad_deploy")) == "valid_no_action_abstain"
    assert run("INC-008", _fake_report("proceed", "redis_cache", "bad_deploy")) == "wrong_proceed"
    assert run("INC-006", _fake_report("abstain", "payment_gw", "bad_deploy")) == "correct_abstain"
    assert run("INC-006", _fake_report("proceed", "payment_gw", "bad_deploy")) == "wrong_proceed"
    assert run("INC-002", _fake_report("proceed", "order_svc", "bad_deploy")) == "correct_proceed"
    assert run("INC-002", _fake_report("proceed", "checkout", "bad_deploy")) == "wrong_proceed"
    assert run("INC-002", _fake_report("abstain", "checkout", "bad_deploy")) == "conservative_abstain"


def test_truth_validation_catches_bad_references(db_copy):
    edit(db_copy, "UPDATE ground_truth SET secondary_root_cause='ghost' WHERE incident_id='INC-005'", "INSERT INTO ground_truth (incident_id,root_cause_service,root_cause_type,correct_fix,should_abstain) VALUES ('INC-001','sync_job','x','y',0)")
    with EvaluationRepository(db_copy) as e:
        codes = {i["code"] for i in ev.validate_truth(e) if i["severity"] == "error"}
    assert {"TRUTH_SECONDARY_NOT_A_SERVICE", "TRUTH_ROWS_PER_INCIDENT"} <= codes
    with pytest.raises(DatasetError):
        ev.run(db_copy)
    with EvaluationRepository(BUNDLED_DB) as e:
        info = [i for i in ev.validate_truth(e)]
    assert [i["code"] for i in info] == ["TRUTH_ROOT_NOT_A_SERVICE"] and info[0]["severity"] == "info"


def test_catalogue_is_unchanged():
    from app.catalog import EDGES, SERVICES
    assert sorted(SERVICES) == ["checkout", "database-pool", "inventory-api", "inventory-sync", "order-service", "payment-gateway"] and len(EDGES) == 6


@pytest.mark.parametrize("iid", INCIDENTS)
def test_predictive_overlap_reports_blockers_and_invents_nothing(tel, iid):
    from app.catalog import SERVICES
    r = overlap_report(tel, iid)
    assert r["eligible"] is False and r["mode"] == "overlap-only"
    assert {s["catalogueId"] for s in r["overlapServices"]} == set(SERVICES)
    assert r["unsupportedServices"]["count"] == 10 and "message_queue" in r["unsupportedServices"]["ids"]
    assert any("no recovery actions" in b for b in r["blockers"])
    for s in r["overlapServices"]:
        assert s["complete"] == (not s["missing"])
        assert (r["usableObservation"][s["catalogueId"]] is not None) == s["complete"]
    edges = {e["catalogue"]: e for e in r["edges"]}
    assert edges["inventory-sync->database-pool"]["status"] == "ambiguous"
    assert {e["db"] for e in r["dbEdgesNotInCatalogue"]} == {"order_svc->payment_gw"}


def test_predictive_overlap_numbers_come_from_the_database(tel):
    r = overlap_report(tel, "INC-001")
    obs = r["usableObservation"]["database-pool"]
    src = DatasetTelemetrySource(tel, "INC-001")
    import statistics
    assert obs["utilization"] == pytest.approx(statistics.median(v for _, v in src.raw("db_pool", "utilization")[-3:]) * 100, abs=1e-3)
    assert r["usableObservation"]["order-service"] is None


def test_api_routes_and_existing_endpoints(api):
    assert api.get("/api/health").json()["ok"] is True
    assert api.get("/api/datasets/status").json()["readOnly"] is True
    inc = api.get("/api/datasets/incidents").json()
    assert [i["id"] for i in inc] == INCIDENTS
    rep = api.post("/api/datasets/incidents/INC-003/analyze")
    assert rep.status_code == 200 and "truthCheck" not in rep.json() and rep.json()["dataset"]["incident"]["id"] == "INC-003"
    assert api.get("/api/datasets/incidents/INC-003/predictive-compatibility").json()["eligible"] is False
    assert api.post("/api/datasets/incidents/INC-404/analyze").status_code == 404

    assert api.get("/api/intelligence/scenarios").status_code == 200
    iid, det = api.run("pool-exhaustion")
    assert det["incident"]["rootCauseId"] == "inventory-sync"
    assert api.get(f"/api/predictive-recovery/{iid}").status_code in (200, 404)


def test_api_when_the_evidence_db_is_absent(tmp_path):
    app = create_app(make_settings(tmp_path), dataset_service=DatasetService(tmp_path / "nope.db"))
    with TestClient(app) as tc:
        a = Api(tc)
        assert a.get("/api/datasets/status").json()["available"] is False
        assert a.get("/api/datasets/incidents").status_code == 503
        assert a.get("/api/dashboard").status_code == 200


def test_api_roles_in_token_mode(make_api):
    api, _ = make_api(auth_mode="token", tokens={"v": ("vic", "viewer"), "o": ("ola", "operator")}, headers={"Authorization": "Bearer v"})
    assert api.get("/api/datasets/status").status_code == 200
    assert api.post("/api/datasets/incidents/INC-001/analyze").status_code == 403
    assert api.post("/api/datasets/incidents/INC-001/analyze", headers={"Authorization": "Bearer o"}).status_code == 200
