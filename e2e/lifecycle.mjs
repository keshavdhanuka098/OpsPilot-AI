// E2E: real browser → built frontend → real FastAPI backend. Run: node e2e/lifecycle.mjs
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { chromium } = require("playwright");
const APP = process.env.APP_URL ?? "http://localhost:4173";
const API = process.env.API_URL ?? "http://localhost:8077";
const SHOTS = process.env.SHOTS ?? path.join(os.tmpdir(), "opspilot-shots");
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
fs.mkdirSync(SHOTS, { recursive: true });

let failed = 0;
const ok = (c, m) => { console.log(`${c ? "PASS" : "FAIL"}  ${m}`); if (!c) failed++; };

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
const page = await ctx.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
page.on("console", (m) => m.type() === "error" && errors.push(m.text()));

const nav = (name) => page.getByRole("link", { name: new RegExp(name, "i") }).first().click();
const startIncident = async (titleRe) => {
  await page.goto(`${APP}/command-centre`);
  await page.getByRole("button", { name: /Simulate new incident/i }).first().click();
  await page.getByRole("radio", { name: titleRe }).click();
  await page.getByRole("button", { name: /Start simulation/i }).click();
  await page.waitForURL(/\/incidents\/INC-\d+/);
  return page.url().match(/INC-\d+/)[0];
};

// --- 1. empty DB renders honestly
await page.goto(`${APP}/command-centre`);
await page.waitForSelector("text=Synthetic telemetry", { timeout: 40000 });
ok(true, "banner states telemetry is synthetic (live backend connected)");
await page.screenshot({ path: `${SHOTS}/01-empty.png` });

// --- 2. simulate (first scenario) → investigation
const scenarios = await (await fetch(`${API}/api/incidents/scenarios`)).json();
ok(scenarios.length >= 9, `scenario list served by backend (${scenarios.length})`);
const first = scenarios.find((s) => s.id === "pool-exhaustion");
const id = await startIncident(new RegExp(first.title.slice(0, 20), "i"));
ok(!!id, `incident created: ${id}`);
await page.waitForSelector("text=/WebSocket connected/i", { timeout: 15000 });
ok(true, "WebSocket connected on Investigation page");
await page.screenshot({ path: `${SHOTS}/02-investigation.png` });

// --- 3. recovery: simulate, approve, execute
await nav("Recovery Simulator");
await page.waitForSelector("text=Why this recommendation", { timeout: 20000 });
ok(true, "recommendation rationale shown");
const executeBtn = page.getByRole("button", { name: /Execute…/ });
ok(await executeBtn.isDisabled(), "Execute is locked before approval");
await page.getByRole("button", { name: /Compare strategies/ }).click();
await page.waitForSelector("text=/simulations? complete/i");
await page.waitForSelector("text=/Pending a human decision/");
ok(await page.getByRole("button", { name: /Request human approval/ }).isDisabled(), "agent already filed the approval request for the recommended strategy");
ok(await executeBtn.isDisabled(), "Execute stays locked while approval is pending");

// backend-enforced: calling execute directly with a pending approval must be refused
const inc = await (await fetch(`${API}/api/incidents/${id}`)).json();
const apr = inc.approvals[0];
const bypass = await fetch(`${API}/api/recovery/execute`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ incidentId: id, strategyId: apr.strategyId, approvalId: apr.id }) });
ok(bypass.status >= 400 && bypass.status < 500, `direct API execute without approval refused (HTTP ${bypass.status})`);
await page.screenshot({ path: `${SHOTS}/03-pending.png` });

await page.getByRole("button", { name: /^Approve$/ }).click();
await page.waitForSelector("text=/Approved by/");
ok(true, "approval recorded with an identity");
await executeBtn.click();
await page.getByRole("textbox", { name: /Type EXECUTE/ }).fill("EXECUTE");
await page.getByRole("button", { name: /Execute recovery/ }).click();
await page.waitForSelector("text=/Recovery complete · verified/", { timeout: 30000 });
ok(true, "execution completed and verified against post-change telemetry");
ok(await page.locator("text=Simulated · no real infrastructure changed").first().isVisible(), "UI labels execution as simulated");
await page.screenshot({ path: `${SHOTS}/04-executed.png`, fullPage: true });
ok(await page.locator("text=Hash chain verified").first().isVisible(), "audit trail visible and chain verified");

// --- 4. report
await nav("Reports");
await page.waitForSelector("text=Incident report", { timeout: 15000 });
await page.waitForSelector("text=/Root-cause confidence/", { timeout: 15000 });
ok(true, "incident report rendered from backend");
await page.screenshot({ path: `${SHOTS}/05-report.png`, fullPage: true });

// --- 5. abstention scenario
const abst = scenarios.find((s) => s.expectsAbstention);
const id2 = await startIncident(new RegExp(abst.title.slice(0, 20), "i"));
await nav("Recovery Simulator");
await page.waitForSelector("text=No recovery proposed", { timeout: 25000 });
ok(true, `abstained incident ${id2}: no recovery proposed`);

// --- 6. failed recovery → rolled back
const failSc = scenarios.find((s) => s.id === "pool-drain-fails");
if (failSc) {
  const id3 = await startIncident(new RegExp(failSc.title.slice(0, 20), "i"));
  await nav("Recovery Simulator");
  await page.waitForSelector("text=Why this recommendation", { timeout: 25000 });
  await page.waitForSelector("text=/Pending a human decision/");
  await page.getByRole("button", { name: /^Approve$/ }).click();
  await page.waitForSelector("text=/Approved by/");
  await page.getByRole("button", { name: /Compare strategies/ }).click();
  await page.waitForSelector("text=/simulations? complete/i");
  await page.getByRole("button", { name: /Execute…/ }).click();
  await page.getByRole("textbox", { name: /Type EXECUTE/ }).fill("EXECUTE");
  await page.getByRole("button", { name: /Execute recovery/ }).click();
  await page.waitForSelector("text=/Recovery failed/", { timeout: 30000 });
  ok(await page.locator("text=/Rollback verified|Rollback could NOT/").first().isVisible(), "failed recovery is shown as failed and rolled back, not as success");
  await page.screenshot({ path: `${SHOTS}/06-rolled-back.png`, fullPage: true });
}

// --- 7. WebSocket drop + backend downtime (route abort simulates an outage)
await page.goto(`${APP}/incidents/${id}`);
await page.waitForSelector("text=/WebSocket connected/i", { timeout: 15000 });
// Real downtime: kill the backend process, then bring it back on the same DB.
import { execSync, spawn } from "node:child_process";
const BACKEND_DIR = process.env.BACKEND_DIR ?? new URL("../backend", import.meta.url).pathname;
const backendEnv = { ...process.env, OPSPILOT_DB: process.env.OPSPILOT_DB ?? path.join(os.tmpdir(), "opspilot-e2e.db"), OPSPILOT_STEP_DELAY: "0.3" };
// kill by listening port (never by command-line pattern, which can match unrelated shells)
const pids = execSync("lsof -ti tcp:8077 -sTCP:LISTEN || true").toString().split(/\s+/).filter(Boolean);
for (const pid of pids) process.kill(Number(pid), "SIGKILL");
await page.waitForSelector("text=/backend is unreachable/i", { timeout: 30000 });
ok(true, "backend downtime shown as an explicit banner (no silent mock data)");
ok(await page.locator("text=/WebSocket connected/i").count() === 0, "WebSocket status no longer claims to be connected");
await page.screenshot({ path: `${SHOTS}/07-offline.png` });
spawn("python3", ["-m", "uvicorn", "app.main:app_factory", "--factory", "--port", "8077"], { cwd: BACKEND_DIR, env: backendEnv, detached: true, stdio: "ignore" }).unref();
await page.waitForSelector("text=/Synthetic telemetry/", { timeout: 40000 });
ok(true, "banner clears when the backend returns");
await page.waitForSelector("text=/WebSocket connected/i", { timeout: 40000 });
ok(true, "WebSocket auto-reconnected after the outage");
const again = await (await fetch(`${API}/api/incidents/${id}`)).json();
ok(again.execution?.status === "completed", "incident state persisted across the backend restart");

ok(errors.filter((e) => !/Failed to load resource|net::ERR|WebSocket/i.test(e)).length === 0, `no unexpected console/page errors ${JSON.stringify(errors.slice(0, 3))}`);
await browser.close();
console.log(failed ? `\n${failed} FAILED` : "\nALL PASSED");
process.exit(failed ? 1 : 0);
