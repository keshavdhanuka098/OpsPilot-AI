import { Bell, ChevronDown, Menu, ShieldAlert } from "lucide-react";
import { Link, useNavigate } from "react-router-dom";
import { ENVIRONMENTS } from "../../services/config";
import { useDashboard } from "../../hooks/queries";
import { useProvider } from "../../hooks/useProvider";
import { cn } from "../../lib/utils";
import { fmtAgo } from "../../lib/utils";
import { TONE_TEXT } from "../../lib/status";
import { useAppStore } from "../../stores/appStore";
import type { EnvironmentId } from "../../types";
import { Button } from "../ui/button";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger,
} from "../ui/dropdown-menu";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../ui/select";
import { Tooltip } from "../ui/tooltip";
import { GlobalSearch } from "./GlobalSearch";
import { NotConnectedError } from "../../services/errors";
import { resolveProvider } from "../../services/ops";

function isConnected(env: EnvironmentId) {
  return resolveProvider(env, useAppStore.getState().dataMode) !== "disconnected";
}

const ENV_DOT: Record<EnvironmentId, string> = { simulation: "bg-gold", staging: "bg-warning", production: "bg-critical" };

function EnvironmentSelector() {
  const { environment, kind } = useProvider();
  const setEnv = useAppStore((s) => s.setEnvironment);
  const toast = useAppStore((s) => s.toast);
  return (
    <Select
      value={environment}
      onValueChange={(v) => {
        const id = v as EnvironmentId;
        setEnv(id);
        const next = ENVIRONMENTS.find((e) => e.id === id)!;
        const connected = isConnected(id);
        toast({
          tone: connected ? (id === "production" ? "warning" : "info") : "info",
          title: `${next.label} selected`,
          description: connected ? (id === "production" ? "Connected backend. Actions here can affect real systems." : "Connected backend.") : id === "simulation" ? "Simulation uses labelled demo data." : "No backend is connected for this environment.",
        });
      }}
    >
      <SelectTrigger aria-label="Environment" className="w-[148px] sm:w-[190px]">
        <span className="flex min-w-0 items-center gap-2">
          <span className={cn("h-2 w-2 shrink-0 rounded-full", ENV_DOT[environment])} />
          <SelectValue />
        </span>
      </SelectTrigger>
      <SelectContent>
        {ENVIRONMENTS.map((e) => {
          const connected = isConnected(e.id);
          return (
            <SelectItem key={e.id} value={e.id}>
              <span className="flex items-center gap-2">
                {e.label}
                <span className="font-mono text-[9.5px] uppercase tracking-label text-mute">
                  {e.id === "simulation" && kind !== "live" ? "demo" : connected ? "live" : "not connected"}
                </span>
              </span>
            </SelectItem>
          );
        })}
      </SelectContent>
    </Select>
  );
}

function SystemHealth() {
  const q = useDashboard();
  const { kind } = useProvider();
  let label = "Checking…";
  let dot = "bg-mute";
  if (q.error instanceof NotConnectedError) {
    label = "Not connected";
  } else if (q.isError) {
    label = "Backend unreachable";
    dot = "bg-critical";
  } else if (q.data) {
    const h = q.data.data.metrics.infrastructureHealthPct;
    label = `Estate health ${h}%`;
    dot = h >= 90 ? "bg-success" : h >= 60 ? "bg-warning" : "bg-critical";
  }
  return (
    <Tooltip content={kind === "demo" ? "Computed from demo data. Not live infrastructure." : kind === "live" ? "From the connected backend." : "No data source."}>
      <Link to="/command-centre" aria-label={`System health: ${label}`} className="hidden h-10 items-center gap-2.5 rounded-md border border-line px-3 font-mono text-[10.5px] uppercase tracking-label text-ivory transition-colors hover:border-gold/40 md:flex">
        <span className={cn("h-2 w-2 rounded-full", dot, q.data && "animate-pulse")} />
        {label}
        {kind === "demo" && <span className="text-gold">· demo</span>}
      </Link>
    </Tooltip>
  );
}

function Notifications() {
  const q = useDashboard();
  const nav = useNavigate();
  const read = useAppStore((s) => s.readNotifications);
  const markRead = useAppStore((s) => s.markRead);
  const items = q.data?.data.notifications ?? [];
  const unread = items.filter((n) => !read.includes(n.id));
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="subtle" size="icon" aria-label={`Notifications, ${unread.length} unread`} className="relative">
          <Bell size={16} />
          {unread.length > 0 && (
            <span className="absolute -right-1 -top-1 grid h-4 min-w-4 place-items-center rounded-full bg-gold px-1 font-mono text-[9px] font-medium text-obsidian">{unread.length}</span>
          )}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-[min(380px,calc(100vw-2rem))]">
        <div className="flex items-center justify-between pr-2">
          <DropdownMenuLabel>Notifications</DropdownMenuLabel>
          <button
            disabled={unread.length === 0}
            onClick={() => markRead(items.map((n) => n.id))}
            className="rounded px-2 py-1 font-mono text-[10px] uppercase tracking-label text-gold hover:bg-gold/10 disabled:text-mute disabled:opacity-60"
          >
            Mark all read
          </button>
        </div>
        <DropdownMenuSeparator />
        {items.length === 0 && <p className="px-3 py-6 text-center text-[13px] text-mute">You are all caught up.</p>}
        <div className="max-h-[50vh] overflow-y-auto">
          {items.map((n) => (
            <DropdownMenuItem
              key={n.id}
              onSelect={() => {
                markRead([n.id]);
                nav(n.href);
              }}
              className="items-start"
            >
              <span className={cn("mt-1 h-2 w-2 shrink-0 rounded-full", read.includes(n.id) ? "bg-line" : "bg-gold")} />
              <span className="min-w-0 flex-1">
                <span className={cn("block text-[13px] font-medium", TONE_TEXT[n.tone])}>{n.title}</span>
                <span className="block text-[12px] leading-snug text-mute">{n.body}</span>
                <span className="mt-1 block font-mono text-[9.5px] uppercase tracking-label text-mute/70">{fmtAgo(n.ts)}</span>
              </span>
            </DropdownMenuItem>
          ))}
        </div>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function Profile() {
  const { kind } = useProvider();
  const nav = useNavigate();
  const name = kind === "live" ? "Operator" : "Demo operator";
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button aria-label="User menu" className="flex h-10 items-center gap-2 rounded-md border border-line bg-elevated pl-1.5 pr-2.5 transition-colors hover:border-gold/40">
          <span className="grid h-7 w-7 place-items-center rounded-full bg-gradient-to-br from-gold-pale to-gold-muted font-mono text-[11px] font-medium text-obsidian">{name[0]}</span>
          <ChevronDown size={13} className="text-mute" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-64">
        <DropdownMenuLabel>{name}</DropdownMenuLabel>
        <p className="px-3 pb-2 text-[12px] leading-snug text-mute">
          {kind === "live" ? "Identity is provided by your OpsPilot backend." : "Placeholder identity. No authentication is configured in the demo."}
        </p>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => nav("/settings")}>Settings</DropdownMenuItem>
        <DropdownMenuItem onSelect={() => nav("/")}>OpsPilot website</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function TopNav() {
  const setMobile = useAppStore((s) => s.setMobileNav);
  const { environment, kind } = useProvider();
  return (
    <>
      <header className="relative z-20 flex min-h-[72px] shrink-0 flex-wrap items-center gap-x-3 gap-y-2.5 border-b border-line bg-obsidian/90 px-4 py-3 backdrop-blur md:flex-nowrap md:px-6 md:py-0">
        <Button variant="subtle" size="icon" className="lg:hidden" aria-label="Open navigation" onClick={() => setMobile(true)}>
          <Menu size={17} />
        </Button>
        <EnvironmentSelector />
        <GlobalSearch className="order-last w-full min-w-0 md:order-none md:w-auto md:max-w-xl md:flex-1" />
        <div className="ml-auto flex items-center gap-2.5">
          <SystemHealth />
          <Notifications />
          <Profile />
        </div>
      </header>
      {kind === "demo" && (
        <div role="note" className="flex items-center justify-center gap-2 border-b border-gold/20 bg-gold/[0.07] px-4 py-1.5 text-center font-mono text-[10.5px] uppercase tracking-label text-gold">
          <ShieldAlert size={12} className="shrink-0" /> Demo data · simulated scenarios · not connected to live infrastructure
        </div>
      )}
      {kind === "disconnected" && (
        <div role="note" className="flex items-center justify-center gap-2 border-b border-line bg-elevated px-4 py-1.5 text-center font-mono text-[10.5px] uppercase tracking-label text-mute">
          <ShieldAlert size={12} className="shrink-0" /> {environment} has no backend connected
        </div>
      )}
    </>
  );
}
