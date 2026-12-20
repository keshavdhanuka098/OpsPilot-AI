"""Predictive Recovery Intelligence: deterministic engine, API contract, persistence/audit and LLM containment."""
import ast
import copy
import math
import os
import sys
import tempfile
import time

import pytest
from fastapi.testclient import TestClient

sys.path.insert(0, os.path.dirname(os.path.dirname(__file__)))

from app.config import Settings  # noqa: E402
from app.graph import EstateGraph  # noqa: E402
from app.main import create_app  # noqa: E402
from intelligence import llm as L  # noqa: E402
from intelligence import predictive as P  # noqa: E402

SOLVABLE = {"pool-exhaustion": "revert-change-inventory-sync", "bad-deploy-order": "revert-change-order-service",
            "provider-degradation": "enable-secondary-route-payment-gateway"}
TOK = {"tokB": ("bob", "operator"), "tokV": ("vic", "viewer")}
H = lambda t: {"Authorization": f"Bearer {t}"}  # noqa: E731


# ------------------------------------------------------------------------------------------------ real incidents, built once
@pytest.fixture(scope="module")
def cases():
    """scenario -> everything the engine needs, taken from real incidents produced by the platform pipeline."""
    out, dirs = {}, []
    for sc in SOLVABLE:
        tmp = tempfile.TemporaryDirectory()
        dirs.append(tmp)
        app = create_app(Settings(db_path=tmp.name + "/t.db", step_delay_s=0.0, tool_timeout_s=0.05, backoff_base_s=0.001, backoff_cap_s=0.004, tool_max_retries=3))
        with TestClient(app) as c:
            iid = c.post("/api/incidents/simulate", json={"scenarioId": sc}).json()["id"]
            for _ in range(600):
                if c.get(f"/api/incidents/{iid}").json()["incident"]["status"] == "awaiting_approval":
                    break
                time.sleep(0.02)
            plat = app.state.platform
            d = plat.doc(iid)
            out[sc] = dict(doc=d, model=plat.model_of(d), cands=d["candidates"], ctx=d["ctx"], meta=plat._sim_meta(d), iid=iid)
    yield out
    for t in dirs:
        t.cleanup()


def run(case, **kw):
    return P.analyze(case["model"], case["cands"], case["ctx"], case["meta"], incident_id=case["iid"], **kw)


def strat(a, sid):
    return next(s for s in a["strategies"] if s["id"] == sid)


def cand(kind, target, *, side=(), pre=(), est=6, rev="full", rollback=True, params=None, base_risk=15):
    """A hand-built candidate in the platform's own schema (used on synthetic estates)."""
    return dict(id=f"{kind.replace('_', '-')}-{target}", kind=kind, target=target, params=params or {}, name=f"{kind} {target}", action=f"{kind} on {target}", summary="s",
                steps=[dict(label="step", effect=True, undo=None)], side=list(side), pre=list(pre), base_risk=base_risk, est=est, reversibility=rev, rollback=rollback,
                rollback_note="undo", policy=dict(status="approval_required", reason="", rules=[], violations=[]))


@pytest.fixture
def synthetic():
    """A healthy estate with one stressed service chain: inventory-api 0.5 -> order-service 0.5 -> checkout 0.2."""
    g = EstateGraph.from_catalog()
    obs = {"inventory-sync": 0.0, "database-pool": 0.0, "inventory-api": 0.5, "order-service": 0.5, "payment-gateway": 0.0, "checkout": 0.2}
    g.fit(obs)
    g.attribute("inventory-api", "load")
    ctx = dict(root="inventory-api", alert_service="order-service", hypothesis_confidence=0.9, mechanism="regression", fault_kind="load", change=None, resource=None)
    meta = dict(unknown_services=[], fallback_sources=0, unexplained=False, alert_error_rate=6.0)
    return g, ctx, meta


# ------------------------------------------------------------------------------------------------ engine: comparison and consistency
@pytest.mark.parametrize("sc", SOLVABLE)
def test_compares_at_least_three_strategies_under_three_scenarios_with_a_baseline(cases, sc):
    a = run(cases[sc])
    assert len(a["strategies"]) >= 3
    assert set(a["baseline"]["scenarios"]) == {"best", "expected", "worst"}
    for s in a["strategies"]:
        assert set(s["scenarios"]) == {"best", "expected", "worst"}
        for k in ("recoveryMin", "residualPct", "affected", "customer", "afterStates", "trajectory", "businessScore"):
            assert k in s["scenarios"]["expected"]
        assert s["consequences"]["immediate"] is not None and s["consequences"]["secondary"] is not None
        assert set(s["scores"]) >= {"effectiveness", "safety", "reversibility", "impact", "composite"}


@pytest.mark.parametrize("sc", SOLVABLE)
def test_expected_case_is_the_existing_simulator_unchanged(cases, sc):
    a = run(cases[sc])
    existing = {s["id"]: s for s in cases[sc]["doc"]["strategies"]}
    for s in a["strategies"]:
        e, old = s["scenarios"]["expected"], existing[s["id"]]
        assert e["residualPct"] == old["remainingBlastPct"]
        assert e["estimatedMin"] == old["estRecoveryMin"]
        assert e["recovers"] == old["recovers"]
        assert e["operationalRisk"] == old["operationalRisk"]
        assert e["afterStates"] == old["afterStates"]


@pytest.mark.parametrize("sc", SOLVABLE)
def test_best_expected_worst_are_ordered(cases, sc):
    a = run(cases[sc])
    for s in a["strategies"]:
        b, e, w = (s["scenarios"][k] for k in ("best", "expected", "worst"))
        assert b["residualPct"] <= e["residualPct"] <= w["residualPct"], s["id"]
        assert b["estimatedMin"] <= e["estimatedMin"] <= w["estimatedMin"], s["id"]
        assert b["customer"]["userFailurePct"] <= e["customer"]["userFailurePct"] + 0.05 <= w["customer"]["userFailurePct"] + 0.1, s["id"]
        assert (not w["recovers"]) or e["recovers"], s["id"]
        assert (not e["recovers"]) or b["recovers"], s["id"]


def test_recovery_slower_than_the_horizon_is_not_reported_as_recovery(cases):
    a = run(cases["pool-exhaustion"])
    for s in a["strategies"]:
        for sc in s["scenarios"].values():
            if sc["recovers"]:
                assert sc["recoveryMin"] <= P.HORIZON_MIN
            else:
                assert sc["recoveryMin"] is None
            if sc["beyondHorizon"]:
                assert not sc["recovers"] and sc["estimatedMin"] > P.HORIZON_MIN


@pytest.mark.parametrize("sc", SOLVABLE)
def test_deterministic_and_independent_of_candidate_order(cases, sc):
    c = cases[sc]
    a1, a2 = run(c), P.analyze(c["model"], list(reversed(c["cands"])), c["ctx"], c["meta"], incident_id=c["iid"])
    assert a1["reproducibilityHash"] == a2["reproducibilityHash"]
    assert a1 == a2


def test_inputs_are_never_mutated(cases):
    c = cases["pool-exhaustion"]
    before = (copy.deepcopy(c["cands"]), c["model"].to_json(), copy.deepcopy(c["ctx"]), c["model"].stress())
    run(c)
    assert (c["cands"], c["model"].to_json(), c["ctx"], c["model"].stress()) == before


def test_engine_contains_no_llm():
    tree = ast.parse(open(P.__file__).read())
    mods = {n.module for n in ast.walk(tree) if isinstance(n, ast.ImportFrom) and n.module} | {a.name for n in ast.walk(tree) if isinstance(n, ast.Import) for a in n.names}
    assert not any("llm" in (m or "") for m in mods), mods
    assert not any(isinstance(n, ast.ImportFrom) and any(a.name == "llm" for a in n.names) for n in ast.walk(tree))


def test_every_analysis_is_labelled_a_simulated_estimate(cases):
    a = run(cases["pool-exhaustion"])
    assert a["kind"] == "simulated_estimate" and a["guaranteed"] is False and a["executed"] is False
    assert "not guaranteed" in a["disclaimer"].lower() and "nothing was executed" in a["disclaimer"].lower()
    assert "not guaranteed" in a["ranking"]["explanation"].lower()
    assert len(a["assumptions"]) >= 5 and any("catalogue defaults" in x for x in a["assumptions"])


# ------------------------------------------------------------------------------------------------ dependencies and cascades
def test_dependency_analysis_uses_the_graph(cases):
    dep = run(cases["pool-exhaustion"])["dependencyAnalysis"]
    by = {s["id"]: s for s in dep["services"]}
    assert dep["rootCause"] == "inventory-sync" and set(by) == {"inventory-sync", "database-pool", "inventory-api", "order-service", "payment-gateway", "checkout"}
    assert by["database-pool"]["singlePointOfFailure"] and by["order-service"]["singlePointOfFailure"] and not by["inventory-api"]["singlePointOfFailure"]
    assert "checkout" in by["inventory-sync"]["downstream"] and by["checkout"]["downstream"] == []
    assert by["database-pool"]["pagerank"] > by["checkout"]["pagerank"]            # providers many services rely on rank higher
    chain = next(x for x in dep["cascadeChains"] if x["service"] == "checkout")
    assert chain["path"][0] == "inventory-sync" and chain["path"][-1] == "checkout" and chain["transmission"] > 0
    assert "payment-gateway" not in {x["service"] for x in dep["cascadeChains"]}      # independent branch is not on the cascade path
    assert dep["customerFacing"] == ["checkout"]


def test_cascade_is_detected_when_an_action_spreads_stress_downstream(synthetic):
    g, ctx, meta = synthetic
    cands = [cand("restart_service", "inventory-api", side=[("In-flight requests are dropped", 25)], rev="none", rollback=False), cand("scale_service", "inventory-api"),
             cand("shed_load", "order-service", params={"percent": 35})]
    a = P.analyze(g, cands, ctx, meta)
    r = strat(a, "restart-service-inventory-api")
    hit = {x["service"]: x for x in r["cascade"]["actionInduced"]}
    assert {"order-service", "checkout"} <= set(hit)                                   # the transient outage travels two hops
    assert hit["order-service"]["path"] == ["inventory-api", "order-service"] and hit["checkout"]["path"] == ["inventory-api", "order-service", "checkout"]
    assert hit["checkout"]["depth"] == 2 and r["cascade"]["score"] > 0
    assert any(c["type"] == "cascade" and c["service"] == "checkout" for c in r["consequences"]["secondary"])
    assert strat(a, "scale-service-inventory-api")["cascade"]["actionInduced"] == []   # no outage, no cascade


def test_cascade_in_a_real_incident(cases):
    a = run(cases["bad-deploy-order"])
    r = strat(a, "restart-service-order-service")
    assert [x["service"] for x in r["cascade"]["actionInduced"]] == ["checkout"] and r["cascade"]["score"] > 0
    assert strat(a, "revert-change-order-service")["cascade"]["score"] == 0


# ------------------------------------------------------------------------------------------------ problem transfer
def test_transfer_is_detected_where_the_problem_moves_and_not_where_it_is_removed(cases):
    a = run(cases["pool-exhaustion"])
    revert, iso, shed, scale = (strat(a, i) for i in ("revert-change-inventory-sync", "isolate-and-failover-inventory-sync", "shed-load-checkout", "scale-resource-database-pool"))
    assert not revert["transfer"]["detected"] and revert["transfer"]["severity"] == 0 and revert["transfer"]["items"] == []
    assert iso["transfer"]["detected"] and {"deferred_work", "cause_persists", "other_domain"} <= {i["type"] for i in iso["transfer"]["items"]} and iso["transfer"]["movedInTime"]
    assert shed["transfer"]["detected"] and shed["transfer"]["transfersToCustomers"]
    assert any(i["type"] == "customer_rejection" and i["to"] == ["customers"] for i in shed["transfer"]["items"])
    assert scale["transfer"]["detected"] and any(i["type"] == "cause_persists" for i in scale["transfer"]["items"])
    assert all(i["modelled"] is False for i in iso["transfer"]["items"] if i["type"] == "other_domain")     # honest about what the graph cannot see


def test_transfer_to_another_service_is_graph_computed(cases):
    r = strat(run(cases["bad-deploy-order"]), "restart-service-order-service")
    assert r["transfer"]["transfersToServices"] == ["checkout"] and r["transfer"]["detected"]
    assert any(i["type"] == "transient_cascade" and i["source"] == "computed" for i in r["transfer"]["items"])


def test_an_action_that_harms_a_healthy_service_is_flagged_and_never_recommended(synthetic):
    g, ctx, meta = synthetic
    harm = cand("isolate_and_failover", "checkout", params={"resource": "database-pool"}, rev="partial", rollback=False)
    a = P.analyze(g, [cand("scale_service", "inventory-api"), cand("shed_load", "order-service", params={"percent": 35}), harm], ctx, meta)
    h = strat(a, harm["id"])
    assert any(i["type"] == "stress_shift" and i["to"] == ["checkout"] for i in h["transfer"]["items"])   # suspending a healthy service raises its stress
    assert h["scenarios"]["worst"]["residualPct"] > a["baseline"]["scenarios"]["worst"]["residualPct"] + 5
    assert not h["eligible"] and any("worse than doing nothing" in r for r in h["ineligibleReasons"]) and h["scores"]["detail"]["worstCaseRegret"] > 0
    assert a["ranking"]["recommended"] != harm["id"]


# ------------------------------------------------------------------------------------------------ customer and service impact
def test_customer_impact_counts_failed_and_rejected_requests(cases):
    a = run(cases["pool-exhaustion"])
    base = a["baseline"]["scenarios"]["expected"]["failedPct"]
    shed = strat(a, "shed-load-checkout")["scenarios"]["expected"]["customer"]
    assert shed["rejectedPct"] == 35.0 and shed["userFailurePct"] >= 35.0
    rev = strat(a, "revert-change-inventory-sync")["scenarios"]["expected"]["customer"]
    assert rev["rejectedPct"] == 0 and rev["userFailurePct"] < base
    assert rev["services"][0]["service"] == "checkout"


# ------------------------------------------------------------------------------------------------ ranking
@pytest.mark.parametrize("sc,rec", SOLVABLE.items())
def test_recommendation_is_the_safe_effective_reversible_option(cases, sc, rec):
    a = run(cases[sc])
    assert a["ranking"]["recommended"] == rec and a["ranking"]["order"][0] == rec
    top = strat(a, rec)
    assert top["recommended"] and top["eligible"] and top["scenarios"]["expected"]["recovers"] and top["reversibility"] == "full" and not top["transfer"]["detected"]
    for s in a["strategies"]:
        if s["id"] != rec:
            assert top["scores"]["composite"] > s["scores"]["composite"]
    el = [s for s in a["strategies"] if s["eligible"]]
    assert [s["scores"]["composite"] for s in el] == sorted((s["scores"]["composite"] for s in el), reverse=True)


@pytest.mark.parametrize("sc", SOLVABLE)
def test_blocked_and_ineligible_strategies_are_never_recommended_whatever_the_weights(cases, sc):
    for w in (dict(effectiveness=0, safety=0, impact=0, reversibility=1), dict(effectiveness=0, safety=0, impact=1, reversibility=0),
              dict(effectiveness=0, safety=1, impact=0, reversibility=0)):
        a = run(cases[sc], weights=w)
        rec = strat(a, a["ranking"]["recommended"])
        assert rec["eligible"] and rec["policy"]["status"] != "blocked"
        for s in a["strategies"]:
            if s["policy"]["status"] == "blocked":
                assert s["scores"]["safety"] == 0 and not s["eligible"] and not s["recommended"]
        assert a["ranking"]["order"][-1] in {s["id"] for s in a["strategies"] if s["policy"]["status"] == "blocked"} or all(s["policy"]["status"] != "blocked" for s in a["strategies"])


def test_weights_change_composites_and_are_normalised_and_reported(cases):
    c = cases["pool-exhaustion"]
    base, safe = run(c), run(c, weights=dict(effectiveness=1, safety=8, impact=1, reversibility=1))
    assert math.isclose(sum(safe["ranking"]["weights"].values()), 1.0, abs_tol=1e-3) and safe["ranking"]["weights"]["safety"] == 0.7273
    assert strat(base, "isolate-and-failover-inventory-sync")["scores"]["composite"] != strat(safe, "isolate-and-failover-inventory-sync")["scores"]["composite"]
    assert base["ranking"]["defaultWeights"] == safe["ranking"]["defaultWeights"]
    assert base["reproducibilityHash"] != safe["reproducibilityHash"]


@pytest.mark.parametrize("bad,msg", [
    ({"safety": 1}, "missing"), ({**P.WEIGHTS, "colour": 1}, "unknown"), ({**P.WEIGHTS, "safety": -1}, ">= 0"), ({**P.WEIGHTS, "safety": float("nan")}, "finite"),
    ({**P.WEIGHTS, "safety": float("inf")}, "finite"), ({**P.WEIGHTS, "safety": "high"}, "finite"), ({**P.WEIGHTS, "safety": True}, "finite"),
    ({k: 0 for k in P.WEIGHTS}, "greater than 0"), ([1, 2], "object")])
def test_weight_validation(bad, msg):
    with pytest.raises(ValueError, match=msg):
        P.normalise_weights(bad)


def test_default_weights_are_valid_and_normalised():
    assert P.normalise_weights(None) == P.WEIGHTS and math.isclose(sum(P.WEIGHTS.values()), 1.0)
    assert P.normalise_weights({k: 5 for k in P.WEIGHTS}) == {k: 0.25 for k in P.WEIGHTS}


def test_needs_three_strategies_and_a_root_cause(cases):
    c = cases["pool-exhaustion"]
    with pytest.raises(ValueError, match="three"):
        P.analyze(c["model"], c["cands"][:2], c["ctx"], c["meta"])
    with pytest.raises(ValueError, match="root cause"):
        P.analyze(c["model"], c["cands"], {**c["ctx"], "root": None}, c["meta"])


def test_nothing_is_recommended_when_nothing_recovers_and_the_partial_mitigation_is_labelled(cases):
    c = cases["pool-exhaustion"]
    rest = [x for x in c["cands"] if x["kind"] not in ("revert_change", "isolate_and_failover")]
    assert len(rest) >= 3
    a = P.analyze(c["model"], rest, c["ctx"], c["meta"])
    r = a["ranking"]
    assert r["recommended"] is None and r["margin"] is None and not any(s["recommended"] for s in a["strategies"])
    assert r["bestPartialMitigation"] == "scale-resource-database-pool" and strat(a, "scale-resource-database-pool")["partialMitigation"]
    assert "none is recommended" in r["explanation"] and "NOT a recovery" in r["explanation"] and r["comparisons"] == []


def test_sensitivity_reports_how_stable_the_recommendation_is(cases):
    s = run(cases["pool-exhaustion"])["ranking"]["sensitivity"]
    assert {p["profile"] for p in s["profiles"]} >= {"balanced", "safety_first", "effectiveness_first", "impact_first", "reversibility_first"}
    assert s["stability"] == 1.0 and all(p["topChoice"] == "revert-change-inventory-sync" for p in s["profiles"])
    custom = run(cases["pool-exhaustion"], weights=dict(effectiveness=1, safety=2, impact=3, reversibility=4))["ranking"]["sensitivity"]
    assert "custom" in {p["profile"] for p in custom["profiles"]}


# ------------------------------------------------------------------------------------------------ explanation
def test_explanation_says_why_the_recommendation_is_safer_with_the_engines_own_numbers(cases):
    a = run(cases["pool-exhaustion"])
    rec = strat(a, a["ranking"]["recommended"])
    comps = {c["versus"]: c for c in a["ranking"]["comparisons"]}
    assert set(comps) == {s["id"] for s in a["strategies"] if s is not rec}
    iso = comps["isolate-and-failover-inventory-sync"]
    assert iso["saferThanAlternative"] and iso["safetyRecommended"] == rec["scores"]["safety"] == 95.8 and iso["safetyAlternative"] == 52.7
    assert f"{rec['scores']['safety']:g} vs {iso['safetyAlternative']:g}" in iso["text"] and "problem-transfer severity 0 vs 76" in iso["text"]
    assert "blocked by safety policy" in comps["restart-service-order-service"]["text"]
    for text in (c["text"] for c in comps.values()):
        assert text in a["ranking"]["explanation"]


def test_explanation_admits_when_an_alternative_is_safer_but_less_suitable(cases):
    a = run(cases["pool-exhaustion"])
    rows = copy.deepcopy(a["strategies"])
    rec = next(r for r in rows if r["recommended"])
    alt = next(r for r in rows if r["id"] == "shed-load-checkout")
    alt["scores"]["safety"] = rec["scores"]["safety"] + 3
    text, comps = P._explain(rows, rec, "checkout", None)
    c = next(x for x in comps if x["versus"] == alt["id"])
    assert not c["saferThanAlternative"] and "scores higher on safety" in c["text"] and "better overall trade-off" in c["text"]


# ------------------------------------------------------------------------------------------------ API
def prepared(api, scenario="pool-exhaustion"):
    iid, det = api.run(scenario)
    return iid, det


def test_api_analyze_then_fetch_latest(api):
    iid, det = prepared(api)
    assert api.get(f"/api/predictive-recovery/{iid}").status_code == 404                  # nothing yet
    r = api.post("/api/predictive-recovery/analyze", {"incidentId": iid})
    assert r.status_code == 200, r.text
    a = r.json()
    assert a["incidentId"] == iid and a["kind"] == "simulated_estimate" and a["executed"] is False and len(a["strategies"]) == len(det["strategies"])
    assert a["ranking"]["recommended"] == next(s["id"] for s in det["strategies"] if s["recommended"])      # agrees with the existing ranking here
    assert a["llm"]["status"] == "not_requested"
    got = api.get(f"/api/predictive-recovery/{iid}")
    assert got.status_code == 200 and got.json()["reproducibilityHash"] == a["reproducibilityHash"] and got.json()["generatedAt"] == a["generatedAt"]


def test_api_does_not_change_the_incident(api):
    iid, det = prepared(api)
    before = api.get(f"/api/incidents/{iid}").json()
    assert api.post("/api/predictive-recovery/analyze", {"incidentId": iid}).status_code == 200
    after = api.get(f"/api/incidents/{iid}").json()
    for k in ("strategies", "simulations", "approvals", "execution", "recommendationRationale", "incident"):
        assert before[k] == after[k], k


def test_api_subset_of_strategies_and_custom_weights(api):
    iid, det = prepared(api)
    ids = [s["id"] for s in det["strategies"]][:3]
    a = api.post("/api/predictive-recovery/analyze", {"incidentId": iid, "strategyIds": ids, "weights": dict(effectiveness=1, safety=1, impact=1, reversibility=1)}).json()
    assert {s["id"] for s in a["strategies"]} == set(ids) and a["ranking"]["weights"] == {k: 0.25 for k in P.WEIGHTS}


@pytest.mark.parametrize("body,code", [
    ({"incidentId": ""}, 422), ({}, 422), ({"incidentId": "INC-1", "extra": 1}, 422), ({"incidentId": "INC-1", "strategyIds": ["a", "b"]}, 422),
    ({"incidentId": "INC-1", "strategyIds": ["a"] * 21}, 422), ({"incidentId": "INC-1", "useLlm": "maybe"}, 422),
    ({"incidentId": "INC-1", "weights": {"safety": 1}}, 422), ({"incidentId": "INC-1", "weights": dict(effectiveness=-1, safety=1, impact=1, reversibility=1)}, 422),
    ({"incidentId": "INC-1", "weights": dict(effectiveness=1, safety=1, impact=1, reversibility=1, extra=1)}, 422),
    ({"incidentId": "INC-1", "weights": dict(effectiveness=1e9, safety=1, impact=1, reversibility=1)}, 422)])
def test_api_rejects_malformed_requests(api, body, code):
    r = api.post("/api/predictive-recovery/analyze", body)
    assert r.status_code == code and r.json()["detail"].startswith("Invalid request")


def test_api_all_zero_weights_is_a_422_from_the_engine(api):
    iid, _ = prepared(api)
    r = api.post("/api/predictive-recovery/analyze", {"incidentId": iid, "weights": dict(effectiveness=0, safety=0, impact=0, reversibility=0)})
    assert r.status_code == 422 and "greater than 0" in r.json()["detail"]


def test_api_unknown_incident_and_unknown_strategies_are_404(api):
    assert api.post("/api/predictive-recovery/analyze", {"incidentId": "INC-9999"}).status_code == 404
    assert api.get("/api/predictive-recovery/INC-9999").status_code == 404
    iid, _ = prepared(api)
    r = api.post("/api/predictive-recovery/analyze", {"incidentId": iid, "strategyIds": ["nope-1", "nope-2", "nope-3"]})
    assert r.status_code == 404 and "Unknown strategy" in r.json()["detail"]


def test_api_refuses_abstained_and_not_ready_incidents(api, make_api):
    iid, det = api.run("payment-timeouts")
    assert det["incident"]["status"] == "abstained"
    r = api.post("/api/predictive-recovery/analyze", {"incidentId": iid})
    assert r.status_code == 409 and "abstained" in r.json()["detail"]
    ok, _ = prepared(api)
    api2, plat = make_api()
    iid2, _ = api2.run("pool-exhaustion")
    plat.store.update("incidents", iid2, lambda d: d.__setitem__("candidates", []))
    r = api2.post("/api/predictive-recovery/analyze", {"incidentId": iid2})
    assert r.status_code == 409 and "not ready" in r.json()["detail"]


def test_api_needs_three_strategies_in_the_incident(make_api):
    api, plat = make_api()
    iid, _ = api.run("pool-exhaustion")
    plat.store.update("incidents", iid, lambda d: d.__setitem__("candidates", d["candidates"][:2]))
    r = api.post("/api/predictive-recovery/analyze", {"incidentId": iid})
    assert r.status_code == 409 and "three" in r.json()["detail"]


def test_api_roles_and_environment(make_api):
    api, _ = make_api(auth_mode="token", tokens=TOK)
    iid = api.post("/api/incidents/simulate", {"scenarioId": "pool-exhaustion"}, headers=H("tokB")).json()["id"]
    for _ in range(300):
        if api.get(f"/api/incidents/{iid}", headers=H("tokV")).json()["incident"]["status"] == "awaiting_approval":
            break
        time.sleep(0.02)
    assert api.post("/api/predictive-recovery/analyze", {"incidentId": iid}).status_code == 401
    assert api.post("/api/predictive-recovery/analyze", {"incidentId": iid}, headers=H("tokV")).status_code == 403            # a viewer may read, not run
    assert api.post("/api/predictive-recovery/analyze", {"incidentId": iid}, headers=H("tokB")).status_code == 200
    assert api.get(f"/api/predictive-recovery/{iid}", headers=H("tokV")).status_code == 200
    assert api.get(f"/api/predictive-recovery/{iid}").status_code == 401
    prod = {"X-OpsPilot-Environment": "production", **H("tokB")}
    assert api.post("/api/predictive-recovery/analyze", {"incidentId": iid}, headers=prod).status_code == 501                   # no real telemetry adapter


def test_api_persists_the_analysis_in_the_existing_store_and_survives_restart(make_api):
    api, plat = make_api()
    iid, _ = api.run("pool-exhaustion")
    a = api.post("/api/predictive-recovery/analyze", {"incidentId": iid}).json()
    assert plat.store.count("predictions") == 1 and plat.store.get("predictions", f"PRED-{iid}")["reproducibilityHash"] == a["reproducibilityHash"]
    api2, plat2 = make_api()                         # a second app on the same database file = a restart
    assert api2.get(f"/api/predictive-recovery/{iid}").json()["reproducibilityHash"] == a["reproducibilityHash"]


def test_api_audits_only_real_changes_and_keeps_the_chain_valid(api):
    iid, _ = prepared(api)
    events = lambda: [e["event"] for e in api.get(f"/api/incidents/{iid}/audit").json()["entries"]].count("prediction.generated")  # noqa: E731
    api.post("/api/predictive-recovery/analyze", {"incidentId": iid})
    api.post("/api/predictive-recovery/analyze", {"incidentId": iid})
    assert events() == 1                                                                       # identical result: no duplicate entry
    api.post("/api/predictive-recovery/analyze", {"incidentId": iid, "weights": dict(effectiveness=1, safety=5, impact=1, reversibility=1)})
    assert events() == 2
    audit = api.get(f"/api/incidents/{iid}/audit").json()
    assert audit["chainOk"] and next(e for e in audit["entries"] if e["event"] == "prediction.generated")["actor"] == "dev-operator"
    assert api.get("/api/health").json()["auditChainOk"]


# ------------------------------------------------------------------------------------------------ LLM containment
GOOD = {"summary": "Reverting the change ranks first because it removes the cause and is fully reversible, with safety 95.8.",
        "tradeoffs": [{"strategy": "isolate-and-failover-inventory-sync", "text": "Isolating the service has a problem-transfer severity of 76 and is only partly reversible."}],
        "caveats": ["These are simulated estimates and are not guaranteed."]}


def analyse_with(api, monkeypatch, llm, iid=None):
    monkeypatch.setattr(L, "from_env", lambda env=None: llm)
    iid = iid or prepared(api)[0]
    return iid, api.post("/api/predictive-recovery/analyze", {"incidentId": iid, "useLlm": True}).json()


def test_llm_commentary_is_validated_and_cannot_change_the_ranking(api, monkeypatch):
    plain = prepared(api)
    base = api.post("/api/predictive-recovery/analyze", {"incidentId": plain[0]}).json()
    llm = L.ScriptedLLM({"explain_comparison": GOOD})
    _, a = analyse_with(api, monkeypatch, llm, plain[0])
    assert a["llm"]["status"] == "ok" and a["llm"]["narrative"]["summary"] == GOOD["summary"] and len(a["llm"]["narrative"]["tradeoffs"]) == 1
    assert a["llm"]["narrative"]["caveats"] == GOOD["caveats"] and a["llm"]["audit"]["rejected"] == []
    assert a["reproducibilityHash"] == base["reproducibilityHash"] and a["ranking"] == base["ranking"] and a["strategies"] == base["strategies"]
    facts = llm.calls[0][1]
    assert "Engine facts" in facts and "95.8" in facts and "executed" not in facts.split("Engine facts")[0]


@pytest.mark.parametrize("bad,why", [
    ({"summary": "Safety is 99.9 for the revert."}, "numbers not present"),
    ({"summary": "The revert is guaranteed to work."}, "certainty"),
    ({"summary": "We recommend Shed 35% of Checkout traffic."}, "other than the engine's"),
    ({"summary": "We recommend shed-load-checkout."}, "other than the engine's"),
    ({"tradeoffs": [{"strategy": "made-up", "text": "Fine."}]}, "unknown strategy"),
    ({"tradeoffs": [{"strategy": "shed-load-checkout", "text": ""}]}, "empty text"),
    ({"caveats": ["There is no risk at all, it is risk-free."]}, "certainty")])
def test_llm_claims_that_break_the_rules_are_dropped_with_a_reason(api, monkeypatch, bad, why):
    _, a = analyse_with(api, monkeypatch, L.ScriptedLLM({"explain_comparison": {**GOOD, "summary": "", "tradeoffs": [], "caveats": [], **bad}}))
    rej = a["llm"]["audit"]["rejected"]
    assert rej and why in rej[0]["reason"], rej
    assert a["llm"]["narrative"] is None
    assert a["ranking"]["recommended"] == "revert-change-inventory-sync"            # untouched


def test_llm_may_say_the_engines_pick_is_recommended_and_that_outcomes_are_not_guaranteed(api, monkeypatch):
    ok = {"summary": "Revert config 8f31c2 on Inventory Sync is the recommended option. Nothing here is guaranteed and shed-load-checkout is not recommended.", "tradeoffs": [], "caveats": []}
    _, a = analyse_with(api, monkeypatch, L.ScriptedLLM({"explain_comparison": ok}))
    assert a["llm"]["audit"]["rejected"] == [] and a["llm"]["narrative"]["summary"] == ok["summary"]


def test_llm_failure_or_absence_leaves_the_analysis_intact(api, monkeypatch):
    iid, ref = prepared(api)[0], None
    ref = api.post("/api/predictive-recovery/analyze", {"incidentId": iid}).json()
    _, a = analyse_with(api, monkeypatch, L.ScriptedLLM({"explain_comparison": L.LLMError("model down")}), iid)
    assert a["llm"]["status"] == "error" and a["llm"]["narrative"] is None and a["ranking"] == ref["ranking"]
    _, b = analyse_with(api, monkeypatch, L.NoLLM(), iid)
    assert b["llm"]["status"] == "disabled" and b["ranking"] == ref["ranking"]


def test_llm_sees_only_finished_numbers_never_raw_telemetry_or_a_way_to_set_scores():
    out = L.explain_comparison(L.ScriptedLLM({"explain_comparison": {"summary": "x", "scores": {"safety": 100}, "recommended": "shed-load-checkout", "tradeoffs": [], "caveats": []}}),
                               {"recommended": "a", "strategies": [{"id": "a", "name": "A"}]})
    assert out[0] == {"summary": "x", "tradeoffs": [], "caveats": []}               # extra fields (scores, recommended) are not part of the schema and are ignored
