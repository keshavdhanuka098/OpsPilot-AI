"""Incident reports and the operations report, computed from stored data only."""
from __future__ import annotations

from datetime import datetime, timedelta, timezone

from .catalog import AGENTS, SERVICES
from .graph import state_of
from .scenarios import SCENARIOS
from .util import now_ms

DAY = 86_400_000
PROVENANCE = [
    "All telemetry and infrastructure in this deployment are SYNTHETIC. Nothing here was measured on, or changed in, real systems.",
    "Simulation results are model predictions. Execution results come from the simulated environment.",
]


def _iso(ts: int) -> str:
    return datetime.fromtimestamp(ts / 1000, tz=timezone.utc).strftime("%Y-%m-%d")


def build_incident_report(plat, iid: str) -> dict:
    d = plat.doc(iid)
    inc, ev = d["incident"], d["evidence"]
    ex = plat.store.get("executions", d["executionId"]) if d["executionId"] else None
    approvals = plat.store.list("approvals", iid)
    audit = plat.store.audit_rows(iid)
    conf = ev["confidence"]
    lead = next((h for h in ev["hypotheses"] if h["status"] == "leading"), None)
    by = lambda stance: [dict(title=i["title"], detail=i["detail"], kind=i["kind"], weight=i["weight"], service=i["service"]) for i in ev["evidence"] if i["stance"] == stance]
    outcome = "abstained" if inc["status"] == "abstained" else (ex["status"] if ex else inc["status"])

    if inc["status"] == "abstained":
        summary = f"{inc['title']}. The system abstained: {conf.get('abstainReason', 'evidence was insufficient')} No recovery was proposed or executed; a human must take over."
    elif ex and ex["status"] == "completed":
        s = next(s for s in d["strategies"] if s["id"] == ex["strategyId"])
        summary = f"{inc['title']}. Root cause (confidence {conf['overall']:.2f}): {lead['title'] if lead else 'n/a'}. “{s['name']}” was approved by {next((a['decidedBy'] for a in approvals if a['id'] == ex['approvalId']), 'n/a')} and executed in the simulated environment; verification passed. {ex['verification']['summary']}"
    elif ex:
        summary = f"{inc['title']}. Root cause hypothesis: {lead['title'] if lead else 'n/a'}. Execution {ex['status'].replace('_', ' ')}: {ex.get('failureReason')} A human must decide next steps."
    else:
        summary = f"{inc['title']}. Status: {inc['status']}. " + (f"Leading hypothesis ({conf['overall']:.2f}): {lead['title']}." if lead else "")

    timeline = [dict(ts=d["createdAt"], source="system", kind="detect", message=f"Incident {iid} opened from an alert on {SERVICES[d['alert']['service']]['name']}.")]
    for aid, run in d["runs"].items():
        for t in run["trace"]:
            timeline.append(dict(ts=t["at"], source=aid, kind=t["kind"], message=t["message"]))
        for e in run["errors"]:
            timeline.append(dict(ts=e["at"], source=aid, kind="error", message=e["message"] + (" (recovered)" if e["recovered"] else "")))
    for a in audit:
        if a["event"].startswith(("approval.", "execution.", "incident.")) and a["event"] != "incident.created":
            timeline.append(dict(ts=a["ts"], source=a["actor"], kind="audit", message=f"{a['event']}" + (f" ({a['data'].get('reason')})" if a["data"].get("reason") else "")))
    timeline.sort(key=lambda x: x["ts"])

    lessons = plat._lessons(d, ex)
    out = dict(
        id=iid, incidentId=iid, generatedAt=now_ms(), mode="synthetic-simulation", provenance=PROVENANCE, outcome=outcome, executiveSummary=summary, timeline=timeline,
        rootCause=dict(abstained=inc["status"] == "abstained", statement=lead["title"] if lead else None, confidence=conf["overall"], threshold=conf["threshold"], decision=conf["decision"],
                       explanation=conf["explanation"], abstainReason=conf.get("abstainReason"), requiredEvidence=conf.get("requiredEvidence", []), factors=conf["factors"], hypotheses=ev["hypotheses"]),
        evidence=dict(supporting=by("supporting"), contradicting=by("contradicting"), missing=by("missing")),
        affectedServices=[dict(id=s, name=SERVICES[s]["name"], state=state_of(d["model"]["observed"].get(s)) if d["model"] else "unknown") for s in inc["affectedServices"]],
        blastRadius=d["analysis"]["blast"] if d["analysis"] else None, businessImpact=d["analysis"]["businessImpact"] if d["analysis"] else None,
        strategies=[dict(id=s["id"], name=s["name"], recommended=s["recommended"], safety=s["safety"], residualBlastPct=s["remainingBlastPct"], recovers=s.get("recovers"), operationalRisk=s["operationalRisk"],
                         businessImpact=s["businessImpact"], reversibility=s["reversibility"], rollbackAvailable=s["rollbackAvailable"], modelConfidence=s.get("modelConfidence")) for s in d["strategies"]],
        recommendationRationale=d["recommendation"],
        approvals=[dict(id=a["id"], strategyId=a["strategyId"], status=a["status"], requestedBy=a["requestedBy"], decidedBy=a["decidedBy"], decidedAt=a["decidedAt"], note=a["note"], backend=a["backend"], authenticated=a.get("decidedAuth") == "token") for a in approvals],
        execution=None if not ex else dict(id=ex["id"], strategyId=ex["strategyId"], status=ex["status"], mode=ex["mode"], notice=ex["notice"], startedAt=ex["startedAt"], completedAt=ex["completedAt"], steps=ex["steps"], rollback=ex["rollback"], failureReason=ex["failureReason"]),
        verification=ex["verification"] if ex else None, lessons=lessons,
        similarIncidents=[dict(id=m["id"], title=m["title"], outcome=m["outcome"], note="Context only; not evidence that an action is safe here.") for m in plat.store.list("memory") if m["id"] != iid and set(m["tags"]) & set(SCENARIOS[d["scenarioId"]].tags)][:3],
    )
    return out


def build_ops_report(plat, rng: dict) -> dict:
    start = datetime.fromisoformat(rng["from"]).replace(tzinfo=timezone.utc)
    end = datetime.fromisoformat(rng["to"]).replace(tzinfo=timezone.utc)
    days = max(1, min(366, (end - start).days + 1))
    dates = [(start + timedelta(days=i)).strftime("%Y-%m-%d") for i in range(days)]
    lo, hi = int(start.timestamp() * 1000), int((end + timedelta(days=1)).timestamp() * 1000)
    docs = [d for d in plat.store.list("incidents") if lo <= d["createdAt"] < hi]
    freq = {x: 0 for x in dates}
    mttd: dict[str, list[float]] = {x: [] for x in dates}
    mttr: dict[str, list[float]] = {x: [] for x in dates}
    evaluated = correct = 0
    for d in docs:
        day = _iso(d["createdAt"])
        freq[day] += 1
        # time to diagnosis: detection -> confidence decision
        c = d["runs"]["confidence"]
        if c["completedAt"]:
            mttd[day].append((c["completedAt"] - d["createdAt"]) / 60000)
        if d["incident"]["resolvedAt"]:
            mttr[day].append((d["incident"]["resolvedAt"] - d["createdAt"]) / 60000)
        truth = SCENARIOS[d["scenarioId"]].truth
        if d["incident"]["status"] not in ("investigating",):
            evaluated += 1
            if (truth["abstain"] and d["incident"]["abstained"]) or (not truth["abstain"] and not d["incident"]["abstained"] and d["incident"]["rootCauseId"] == truth["root"]):
                correct += 1
    avg = lambda xs: round(sum(xs) / len(xs), 1) if xs else 0
    sims: dict[str, dict] = {}
    for d in docs:
        for s in d["strategies"]:
            k = s["name"].split(" on ")[0].split(" and ")[0]
            e = sims.setdefault(k, dict(strategy=k, runs=0, recovered=0))
            e["runs"] += 1
            e["recovered"] += int(bool(s.get("recovers")))
    blocks = {x: 0 for x in dates}
    reasons: dict[str, int] = {}
    names = {"P1-prohibited": "Prohibited operation", "P1-unknown": "Operation not on allow-list", "P2-params": "Invalid parameters", "P2-target": "Unknown target", "P4-symptom-only": "Treats symptom, not root cause",
             "P5-irreversible": "Irreversible outside simulation", "P6-abstained": "No diagnosis (abstained)"}
    for d in docs:
        for c in d["strategies"]:
            if c["safety"]["status"] == "blocked":
                day = _iso(d["createdAt"])
                blocks[day] += 1
                for r in c.get("policyRules", []) or ["P4-symptom-only"]:
                    reasons[names.get(r, r)] = reasons.get(names.get(r, r), 0) + 1
    for a in plat.store.audit_rows(event_prefix="execution.blocked") + plat.store.audit_rows(event_prefix="approval.refused_blocked"):
        if lo <= a["ts"] < hi:
            blocks[_iso(a["ts"])] += 1
            for r in a["data"].get("rules", []):
                reasons[names.get(r, r)] = reasons.get(names.get(r, r), 0) + 1
    tools: dict[str, dict] = {}
    for t in plat.store.tool_calls():
        if lo <= t["ts"] < hi and (t["attempts"] > 1 or not t["ok"]):
            e = tools.setdefault(t["tool"], dict(tool=t["tool"], attempts=0, recovered=0))
            e["attempts"] += 1
            e["recovered"] += int(t["ok"])
    perf = []
    for a in AGENTS:
        rs = [d["runs"][a["id"]] for d in docs if d["runs"][a["id"]]["startedAt"]]
        dur = [(r["completedAt"] - r["startedAt"]) / 1000 for r in rs if r["completedAt"]]
        perf.append(dict(agentId=a["id"], name=a["name"], runs=len(rs), avgSec=round(sum(dur) / len(dur), 1) if dur else 0, failures=sum(1 for r in rs if r["status"] == "failed")))
    return dict(id="operations", range=rng, generatedAt=now_ms(), incidentFrequency=[dict(date=x, count=freq[x]) for x in dates], mttd=[dict(date=x, minutes=avg(mttd[x])) for x in dates],
                mttr=[dict(date=x, minutes=avg(mttr[x])) for x in dates], rootCauseAccuracy=dict(evaluated=evaluated, correct=correct), simulationResults=list(sims.values()),
                unsafeBlocks=[dict(date=x, count=blocks[x]) for x in dates], unsafeBlockReasons=[dict(reason=k, count=v) for k, v in sorted(reasons.items(), key=lambda kv: -kv[1])],
                toolRecovery=list(tools.values()), agentPerformance=perf,
                provenance=PROVENANCE + ["Root-cause accuracy is measured against the known ground truth of the synthetic scenarios; it says nothing about production accuracy.",
                                         "“Time to diagnosis” is wall-clock from detection to the confidence decision, including pacing delays."])
