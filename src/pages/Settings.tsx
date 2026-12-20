import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Check, Loader2, PlugZap } from "lucide-react";
import { KV, PageHeader, Panel } from "../components/app/common";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { Switch } from "../components/ui/switch";
import { useProvider } from "../hooks/useProvider";
import { API_BASE_URL, BACKEND_CONFIGURED, ENVIRONMENTS, WS_BASE_URL } from "../services/config";
import { getAuthToken, setAuthToken } from "../services/auth";
import { errorMessage } from "../services/errors";
import { ops } from "../services/ops";
import { useAppStore } from "../stores/appStore";
import { cn } from "../lib/utils";

export function Settings() {
  const { kind, environment, dataMode } = useProvider();
  const setDataMode = useAppStore((s) => s.setDataMode);
  const setEnv = useAppStore((s) => s.setEnvironment);
  const collapsed = useAppStore((s) => s.sidebarCollapsed);
  const toggleSidebar = useAppStore((s) => s.toggleSidebar);
  const toast = useAppStore((s) => s.toast);
  const test = useMutation({ mutationFn: () => ops.ping() });
  const qc = useQueryClient();
  const [token, setToken] = useState(getAuthToken() ?? "");

  const status = kind === "live" ? { tone: "success" as const, label: "Live backend" } : kind === "demo" ? { tone: "gold" as const, label: "Demo provider" } : { tone: "neutral" as const, label: "Not connected" };

  return (
    <>
      <PageHeader eyebrow="Settings" title="Connection and preferences" subtitle="Control where OpsPilot gets its data. Nothing is ever swapped silently: the active source is always labelled." />
      <div className="grid gap-5 xl:grid-cols-2">
        <Panel title="Data source" actions={<Badge tone={status.tone}>{status.label}</Badge>}>
          <dl className="grid gap-5 sm:grid-cols-2">
            <KV label="Environment"><span className="capitalize">{environment}</span></KV>
            <KV label="Backend API">{BACKEND_CONFIGURED ? <span className="break-all font-mono text-[12.5px]">{API_BASE_URL}</span> : <span className="text-mute">Not configured</span>}</KV>
            <KV label="WebSocket">{BACKEND_CONFIGURED ? <span className="break-all font-mono text-[12.5px]">{WS_BASE_URL}</span> : <span className="text-mute">Not configured</span>}</KV>
            <KV label="Behaviour">{kind === "live" ? "Requests go to your backend. Failures are shown as errors." : kind === "demo" ? "Labelled demo scenarios. No real infrastructure." : "No data is shown for this environment."}</KV>
          </dl>
          <p className="mt-5 text-[12.5px] leading-relaxed text-mute">
            Set <code className="font-mono text-gold">VITE_API_BASE_URL</code> (and optionally <code className="font-mono text-gold">VITE_WS_BASE_URL</code>) at build time to connect a backend.
          </p>
          <div className="mt-5 flex items-center justify-between gap-4 rounded-lg border border-line bg-deep p-4">
            <div>
              <p className="text-[13.5px] text-ivory">Force the demo provider</p>
              <p className="text-[12px] text-mute">{BACKEND_CONFIGURED ? "Use demo data even though a backend is configured. Only available in Simulation." : "No backend is configured, so demo data is already the only option in Simulation."}</p>
            </div>
            <Switch aria-label="Force demo provider" checked={dataMode === "demo" || !BACKEND_CONFIGURED} disabled={!BACKEND_CONFIGURED} onCheckedChange={(v) => { setDataMode(v ? "demo" : "auto"); if (v) setEnv("simulation"); toast({ tone: "info", title: v ? "Demo provider forced" : "Using the configured backend" }); }} />
          </div>
          <div className="mt-5 flex flex-wrap items-center gap-3">
            <Button variant="outline" disabled={test.isPending || kind === "disconnected"} onClick={() => test.mutate()}>
              {test.isPending ? <Loader2 size={14} className="animate-spin" /> : <PlugZap size={14} />} Test connection
            </Button>
            {test.data && <span role="status" className="flex items-center gap-2 text-[13px] text-success"><Check size={15} /> {test.data.source.kind === "demo" ? "Demo provider responded. This is not a real backend." : `Backend healthy${test.data.data.version ? ` (${test.data.data.version})` : ""}.`}</span>}
            {test.isError && <span role="alert" className="text-[13px] text-critical">{errorMessage(test.error)}</span>}
            {kind === "disconnected" && <span className="text-[12.5px] text-mute">Nothing to test for this environment.</span>}
          </div>
          {test.data && test.data.source.kind === "live" && (
            <p className="mt-3 text-[12px] leading-relaxed text-mute">
              Telemetry: {test.data.data.telemetryMode ?? "unknown"} · auth: {test.data.data.authMode ?? "unknown"} · approvals: {test.data.data.approvalBackend ?? "unknown"} · audit chain: {test.data.data.auditChainOk === false ? "BROKEN" : "ok"}
            </p>
          )}
          {kind === "live" && (
            <form
              className="mt-5 rounded-lg border border-line bg-deep p-4"
              onSubmit={(e) => {
                e.preventDefault();
                setAuthToken(token.trim() || null);
                void qc.invalidateQueries();
                toast({ tone: "info", title: token.trim() ? "Access token saved for this tab" : "Access token cleared" });
              }}
            >
              <label className="block text-[13.5px] text-ivory" htmlFor="tok">Access token</label>
              <p className="mt-1 text-[12px] text-mute">Only needed when the backend runs with token auth. The backend decides your role and identity from it; the UI cannot grant itself approval rights. Kept in this tab&apos;s session storage only.</p>
              <div className="mt-3 flex gap-2">
                <Input id="tok" type="password" autoComplete="off" value={token} onChange={(e) => setToken(e.target.value)} placeholder="Bearer token" />
                <Button type="submit" variant="outline">Save</Button>
              </div>
            </form>
          )}
        </Panel>

        <Panel title="Environments">
          <ul className="space-y-3">
            {ENVIRONMENTS.map((e) => {
              const active = e.id === environment;
              const connected = BACKEND_CONFIGURED && dataMode === "auto";
              const state = e.id === "simulation" ? (connected ? "Backend (simulation)" : "Demo data") : connected ? "Backend" : "Not connected";
              return (
                <li key={e.id}>
                  <button onClick={() => { setEnv(e.id); toast({ tone: "info", title: `${e.label} selected` }); }} aria-pressed={active} className={cn("flex w-full items-center justify-between gap-3 rounded-lg border p-4 text-left transition-colors", active ? "border-gold bg-gold/10" : "border-line hover:border-gold/40")}>
                    <span><span className="block text-[14px] text-ivory">{e.label}</span><span className="block text-[12px] text-mute">{e.hint}</span></span>
                    <Badge tone={state === "Not connected" ? "neutral" : state === "Demo data" ? "gold" : "success"}>{state}</Badge>
                  </button>
                </li>
              );
            })}
          </ul>
        </Panel>

        <Panel title="Safety policy" subtitle="Enforced by the backend. Shown here for reference.">
          <ul className="space-y-3 text-[13.5px] text-ivory">
            {["Risky recovery actions need an approved backend approval before they can execute.", "Strategies that treat symptoms, drop in-flight work or exceed blast-radius limits are blocked.", "When confidence is below 60%, agents abstain instead of guessing.", "Simulations never change infrastructure."].map((t) => (
              <li key={t} className="flex gap-3"><Check size={16} className="mt-0.5 shrink-0 text-gold" />{t}</li>
            ))}
          </ul>
        </Panel>

        <Panel title="Preferences">
          <div className="flex items-center justify-between gap-4">
            <div><p className="text-[13.5px] text-ivory">Collapse sidebar</p><p className="text-[12px] text-mute">Applies on large screens.</p></div>
            <Switch aria-label="Collapse sidebar" checked={collapsed} onCheckedChange={toggleSidebar} />
          </div>
          <div className="mt-5 flex items-center justify-between gap-4 border-t border-line/70 pt-5">
            <div><p className="text-[13.5px] text-ivory">Clear read notifications</p><p className="text-[12px] text-mute">Mark everything unread again.</p></div>
            <Button variant="outline" size="sm" onClick={() => { useAppStore.setState({ readNotifications: [] }); toast({ tone: "success", title: "Notifications reset" }); }}>Reset</Button>
          </div>
        </Panel>
      </div>
    </>
  );
}
