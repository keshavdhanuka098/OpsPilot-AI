"""FastAPI application: the HTTP + WebSocket contract the frontend consumes (see src/services/api.ts)."""
from __future__ import annotations

import asyncio
import json
from contextlib import asynccontextmanager
from typing import Literal, Optional

from fastapi import Depends, FastAPI, Header, HTTPException, Query, Request, WebSocket, WebSocketDisconnect
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field

from . import __version__
from . import memory as mem
from .approvals import Principal
from .config import Settings
from .errors import ApprovalError, PolicyViolation
from .mcp_server import build_router as build_mcp_router
from .platform import NotFound, Platform
from .reports import build_incident_report, build_ops_report
from .safety import evaluate as policy_evaluate
from .scenarios import SCENARIOS
from .util import now_ms


class SimulateIn(BaseModel):
    scenarioId: str = Field(min_length=1, max_length=64)


class IntelAnalyzeIn(BaseModel):
    scenario: str = Field(min_length=1, max_length=64)
    seed: int = Field(default=0, ge=0, le=10_000)
    useLlm: bool = False


class RunSimsIn(BaseModel):
    incidentId: str
    strategyIds: list[str] = Field(min_length=1, max_length=20)


class WeightsIn(BaseModel):
    """Ranking weights. All four are required so a caller cannot silently rely on a default; they are normalised server-side."""
    model_config = ConfigDict(extra="forbid")
    effectiveness: float = Field(ge=0, le=1000, allow_inf_nan=False)
    safety: float = Field(ge=0, le=1000, allow_inf_nan=False)
    impact: float = Field(ge=0, le=1000, allow_inf_nan=False)
    reversibility: float = Field(ge=0, le=1000, allow_inf_nan=False)


class PredictIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    incidentId: str = Field(min_length=1, max_length=64)
    strategyIds: Optional[list[str]] = Field(default=None, min_length=3, max_length=20)
    weights: Optional[WeightsIn] = None
    useLlm: bool = False


class ApprovalIn(BaseModel):
    decision: Literal["request", "approve", "reject", "cancel"]
    incidentId: Optional[str] = None
    strategyId: Optional[str] = None
    approvalId: Optional[str] = None
    note: Optional[str] = Field(default=None, max_length=500)


class ExecuteIn(BaseModel):
    incidentId: str
    strategyId: str
    approvalId: str


class ValidateIn(BaseModel):
    incidentId: Optional[str] = None
    kind: str
    target: str
    params: dict = Field(default_factory=dict)
    reversibility: Literal["full", "partial", "none"] = "full"


def create_app(settings: Settings | None = None, platform: Platform | None = None, dataset_service=None) -> FastAPI:
    settings = settings or Settings.from_env()
    problems = settings.truefoundry_problems()
    if problems:
        raise RuntimeError("OPSPILOT_APPROVAL_BACKEND=truefoundry is not correctly configured:\n - " + "\n - ".join(problems))
    plat = platform or Platform(settings)
    from datasets import DatasetError
    from datasets.service import DatasetService
    datasets_svc = dataset_service or DatasetService()   # read-only evidence DB; never OPSPILOT_DB

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        # Anything that was mid-flight when the previous process died cannot be resumed safely: hand it to a human.
        for d in plat.store.list("incidents"):
            if d["incident"]["status"] in ("investigating", "executing"):
                plat.set_status(d["id"], "escalated")
                plat.store.audit("opspilot-agent", "system", "incident.escalated", d["id"], {"reason": "backend restarted while the incident was being processed"})
        plat.tf.start()  # resumes any queued/pending TrueFoundry approvals; no-op for the local backend
        yield
        await plat.tf.stop()
        for t in list(plat.tasks.values()):
            t.cancel()
        plat.store.close()

    app = FastAPI(title="OpsPilot AI", version=__version__, lifespan=lifespan)
    app.state.platform = plat
    app.include_router(build_mcp_router(plat, settings))
    app.add_middleware(CORSMiddleware, allow_origins=list(settings.cors_origins), allow_methods=["*"], allow_headers=["*"], allow_credentials=False)

    # ----------------------------------------------------------------- errors
    @app.exception_handler(NotFound)
    async def _nf(_: Request, e: NotFound):
        return JSONResponse({"detail": str(e)}, status_code=404)

    @app.exception_handler(PolicyViolation)
    async def _pv(_: Request, e: PolicyViolation):
        return JSONResponse({"detail": str(e), "rules": e.rules}, status_code=e.status)

    @app.exception_handler(ApprovalError)
    async def _ae(_: Request, e: ApprovalError):
        return JSONResponse({"detail": str(e)}, status_code=e.status)

    @app.exception_handler(RequestValidationError)
    async def _rv(_: Request, e: RequestValidationError):
        msg = "; ".join(f"{'.'.join(str(x) for x in err['loc'][1:])}: {err['msg']}" for err in e.errors())
        return JSONResponse({"detail": f"Invalid request: {msg}"}, status_code=422)

    # ------------------------------------------------------------------- auth
    def principal(authorization: str | None = Header(default=None)) -> Principal:
        if settings.auth_mode != "token":
            return Principal("dev-operator", "admin" if not settings.tokens else "operator", "dev-unauthenticated")
        tok = (authorization or "").removeprefix("Bearer ").strip()
        hit = settings.tokens.get(tok)
        if not hit:
            raise HTTPException(401, "Authentication required: provide a valid bearer token.")
        return Principal(hit[0], hit[1], "token")

    def env(x_opspilot_environment: str | None = Header(default="simulation")) -> str:
        e = (x_opspilot_environment or "simulation").lower()
        if e not in ("simulation", "staging", "production"):
            raise HTTPException(400, "Unknown environment.")
        return e

    def read_env(e: str = Depends(env)) -> str:
        if e != "simulation":
            raise HTTPException(501, f"No telemetry adapter is configured for {e}. This deployment only serves the synthetic simulation environment.")
        return e

    # ----------------------------------------------------------------- routes
    @app.get("/api/health")
    async def health():
        ok, bad = plat.store.verify_audit_chain()
        return {"ok": True, "version": __version__, "telemetryMode": settings.telemetry_mode, "authMode": settings.auth_mode, "approvalBackend": settings.approval_backend,
                "truefoundry": ({"configured": True, "tool": settings.truefoundry_tool_name, "pollIntervalS": settings.truefoundry_poll_s, "inFlightApprovalId": plat.tf.active_id} if settings.approval_backend == "truefoundry" else None),
                "environments": ["simulation"], "auditChainOk": ok, "notice": "Telemetry and infrastructure are synthetic. Nothing real is monitored or changed."}

    @app.get("/api/whoami")
    async def whoami(p: Principal = Depends(principal)):
        return {"user": p.user, "role": p.role, "auth": p.auth}

    @app.get("/api/dashboard")
    async def dashboard(_: str = Depends(read_env), p: Principal = Depends(principal)):
        return plat.dashboard()

    # ---------------------------------------------- intelligence engine (additive; see docs/INTELLIGENCE_ENGINE.md)
    @app.get("/api/intelligence/scenarios")
    async def intel_scenarios(_: str = Depends(read_env), p: Principal = Depends(principal)):
        from intelligence.synthetic import specs
        return [dict(id=s.id, title=s.title, description=s.description, expectsAbstention=bool(s.truth.get("abstain"))) for s in specs().values()]

    @app.post("/api/intelligence/analyze")
    async def intel_analyze(body: IntelAnalyzeIn, _: str = Depends(read_env), p: Principal = Depends(principal)):
        from intelligence import llm as L
        from intelligence.demo import run as intel_run
        from intelligence.synthetic import scenario_ids
        if not p.at_least("operator"):
            raise HTTPException(403, "Your role may not run analyses.")
        if body.scenario not in scenario_ids():
            raise HTTPException(404, f"Unknown scenario '{body.scenario}'.")
        client = L.from_env() if body.useLlm else L.NoLLM()   # credentials come from server env only, never from the client
        rep = await asyncio.to_thread(intel_run, body.scenario, body.seed, client)
        rep.pop("truthCheck", None)                            # ground truth is for offline evaluation, never served
        return rep

    # ----------------------------------- predictive recovery intelligence (additive; see docs/PREDICTIVE_RECOVERY.md)
    @app.post("/api/predictive-recovery/analyze")
    async def predictive_analyze(body: PredictIn, _: str = Depends(read_env), p: Principal = Depends(principal)):
        """Deterministic consequence, cascade and trade-off analysis of an incident's recovery strategies. Simulated estimates only; executes nothing."""
        if not p.at_least("operator"):
            raise HTTPException(403, "Your role may not run predictive recovery analyses.")
        from intelligence import llm as L
        client = L.from_env() if body.useLlm else None      # credentials come from server env only, never from the client
        weights = body.weights.model_dump() if body.weights else None
        return await asyncio.to_thread(plat.predictive_recovery, body.incidentId, p, body.strategyIds, weights, client)

    @app.get("/api/predictive-recovery/{iid}")
    async def predictive_latest(iid: str, _: str = Depends(read_env), p: Principal = Depends(principal)):
        """The most recent stored analysis for an incident (404 if none has been run)."""
        return plat.latest_prediction(iid)

    # ------------------------- evidence database (additive, read-only; see docs/DATASET_INTEGRATION.md). Ground truth is NEVER served.
    def _ds(fn, *a):
        try:
            return fn(*a)
        except DatasetError as e:
            raise HTTPException(e.status, str(e))

    @app.get("/api/datasets/status")
    async def datasets_status(_: str = Depends(read_env), p: Principal = Depends(principal)):
        return await asyncio.to_thread(_ds, datasets_svc.status)

    @app.get("/api/datasets/incidents")
    async def datasets_incidents(_: str = Depends(read_env), p: Principal = Depends(principal)):
        return await asyncio.to_thread(_ds, datasets_svc.incidents)

    @app.post("/api/datasets/incidents/{iid}/analyze")
    async def datasets_analyze(iid: str, _: str = Depends(read_env), p: Principal = Depends(principal)):
        """Run the existing intelligence engine on a stored incident. Read-only; executes nothing."""
        if not p.at_least("operator"):
            raise HTTPException(403, "Your role may not run analyses.")
        rep = await asyncio.to_thread(_ds, datasets_svc.analyze, iid)
        d = rep["decision"]
        plat.store.audit(p.user, p.auth, "dataset.analyzed", None, dict(datasetIncident=iid, sha256=rep["dataset"]["source"]["sha256"], action=d["action"], confidence=round(d["confidence"], 3)))
        return rep

    @app.get("/api/datasets/incidents/{iid}/predictive-compatibility")
    async def datasets_predictive(iid: str, _: str = Depends(read_env), p: Principal = Depends(principal)):
        """Overlap-only report: what of this incident Predictive Recovery could use, and what blocks it."""
        return await asyncio.to_thread(_ds, datasets_svc.predictive, iid)

    @app.get("/api/incidents/scenarios")
    async def scenarios(_: str = Depends(read_env), p: Principal = Depends(principal)):
        return [dict(id=s.id, title=s.title, description=s.description, expectsAbstention=bool(s.truth.get("abstain"))) for s in SCENARIOS.values()]

    @app.post("/api/incidents/simulate")
    async def simulate(body: SimulateIn, e: str = Depends(read_env), p: Principal = Depends(principal)):
        if not p.at_least("operator"):
            raise HTTPException(403, "Your role may not open incidents.")
        return plat.create_incident(body.scenarioId, e, p)

    @app.get("/api/incidents/{iid}")
    async def incident(iid: str, _: str = Depends(read_env), p: Principal = Depends(principal)):
        return plat.incident_detail(iid)

    @app.get("/api/incidents/{iid}/evidence")
    async def evidence(iid: str, _: str = Depends(read_env), p: Principal = Depends(principal)):
        return plat.evidence_view(iid)

    @app.get("/api/incidents/{iid}/workflow")
    async def workflow(iid: str, _: str = Depends(read_env), p: Principal = Depends(principal)):
        return plat.workflow_view(iid)

    @app.get("/api/incidents/{iid}/audit")
    async def audit(iid: str, _: str = Depends(read_env), p: Principal = Depends(principal)):
        plat.doc(iid)
        ok, bad = plat.store.verify_audit_chain()
        return {"incidentId": iid, "chainOk": ok, "firstBadSeq": bad, "entries": plat.store.audit_rows(iid)}

    @app.get("/api/dependencies")
    async def dependencies(incident: Optional[str] = None, _: str = Depends(read_env), p: Principal = Depends(principal)):
        return plat.graph_view(plat.doc(incident)) if incident else plat.estate_graph()

    @app.post("/api/simulations")
    async def simulations(body: RunSimsIn, _: str = Depends(read_env), p: Principal = Depends(principal)):
        if not p.at_least("operator"):
            raise HTTPException(403, "Your role may not run simulations.")
        return await plat.run_simulations(body.incidentId, body.strategyIds)

    @app.post("/api/approvals")
    async def approvals(body: ApprovalIn, e: str = Depends(read_env), p: Principal = Depends(principal)):
        if body.decision == "request":
            if not body.incidentId or not body.strategyId:
                raise HTTPException(422, "incidentId and strategyId are required to request an approval.")
            if not p.at_least("operator"):
                raise HTTPException(403, "Your role may not request approvals.")
            return await plat.request_approval(body.incidentId, body.strategyId, p, e)
        if not body.approvalId:
            raise HTTPException(422, "approvalId is required.")
        if body.decision == "cancel":
            return plat.cancel_approval(body.approvalId, p)
        return plat.decide_approval(body.approvalId, body.decision, p, body.note)

    @app.post("/api/recovery/execute")
    async def execute(body: ExecuteIn, e: str = Depends(env), p: Principal = Depends(principal)):
        return await plat.request_execution(body.incidentId, body.strategyId, body.approvalId, p, e)

    @app.post("/api/recovery/validate")
    async def validate(body: ValidateIn, _: str = Depends(read_env), p: Principal = Depends(principal)):
        """Dry-run of the safety policy for an arbitrary action. Never executes anything."""
        from .graph import EstateGraph

        g, root, status = EstateGraph.from_catalog(), None, None
        if body.incidentId:
            d = plat.doc(body.incidentId)
            g, root, status = plat.model_of(d), (d["ctx"] or {}).get("root"), d["incident"]["status"]
        dec = policy_evaluate(dict(kind=body.kind, target=body.target, params=body.params), graph=g, root=root, environment="simulation", reversibility=body.reversibility, incident_status=status)
        return dec.to_json()

    @app.get("/api/reports/{rid}")
    async def report(rid: str, from_: Optional[str] = Query(default=None, alias="from"), to: Optional[str] = None, _: str = Depends(read_env), p: Principal = Depends(principal)):
        if rid == "operations":
            if not from_ or not to:
                raise HTTPException(422, "from and to (YYYY-MM-DD) are required.")
            try:
                return build_ops_report(plat, {"from": from_, "to": to})
            except ValueError:
                raise HTTPException(422, "from/to must be ISO dates (YYYY-MM-DD).")
        plat.doc(rid)
        stored = plat.store.get("reports", rid)
        if stored is None:
            raise HTTPException(409, "The report is generated when the incident reaches a conclusion; it is not ready yet.")
        return stored

    @app.get("/api/memory")
    async def memory_list(_: str = Depends(read_env), p: Principal = Depends(principal)):
        return plat.store.list("memory", order="ts DESC")

    @app.get("/api/memory/{iid}/similar")
    async def similar(iid: str, _: str = Depends(read_env), p: Principal = Depends(principal)):
        pool = plat.store.list("memory")
        d = plat.store.get("incidents", iid)
        if d:
            lead = next((h for h in d["evidence"]["hypotheses"] if h["status"] == "leading"), None)
            return mem.similar(pool, title=d["incident"]["title"], root_cause=lead["title"] if lead else "", services=d["incident"]["affectedServices"], tags=list(SCENARIOS[d["scenarioId"]].tags), exclude=iid)
        rec = next((r for r in pool if r["id"] == iid), None)
        if rec is None:
            raise HTTPException(404, "Incident not found")
        return mem.similar(pool, title=rec["title"], root_cause=rec["rootCause"], services=rec["affectedServices"], tags=rec["tags"], exclude=iid)

    # -------------------------------------------------------------- websocket
    @app.websocket("/ws/incidents/{iid}")
    async def ws(socket: WebSocket, iid: str, token: Optional[str] = None):
        if settings.auth_mode == "token" and token not in settings.tokens:
            await socket.close(code=4401)
            return
        if plat.store.get("incidents", iid) is None:
            await socket.close(code=4404)
            return
        await socket.accept()
        q = plat.hub.subscribe(iid)
        try:
            d = plat.doc(iid)
            await socket.send_json({"type": "hello", "incidentId": iid, "status": d["incident"]["status"], "at": now_ms()})
            while True:
                try:
                    msg = await asyncio.wait_for(q.get(), timeout=15)
                except asyncio.TimeoutError:
                    msg = {"type": "ping", "at": now_ms()}
                await socket.send_json(msg)
        except (WebSocketDisconnect, RuntimeError):
            pass
        finally:
            plat.hub.unsubscribe(iid, q)

    return app


def app_factory() -> FastAPI:  # uvicorn --factory app.main:app_factory
    return create_app()
