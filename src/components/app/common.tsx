import { AnimatePresence, motion } from "framer-motion";
import { AlertTriangle, CircleDashed, DatabaseZap, PlugZap, RefreshCw } from "lucide-react";
import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import type { UseQueryResult } from "@tanstack/react-query";
import { ease } from "../../lib/motion";
import { AGENT_STATUS_META, INCIDENT_STATUS_META, SEVERITY_META, STATE_META } from "../../lib/status";
import { cn } from "../../lib/utils";
import { ApiError, NotConnectedError, errorMessage } from "../../services/errors";
import { useAppStore } from "../../stores/appStore";
import type { AgentStatus, DataSource, Envelope, IncidentStatus, NodeState, Severity } from "../../types";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Skeleton } from "../ui/skeleton";

/* ------------------------------- badges ------------------------------------ */

export function StateBadge({ state, className }: { state: NodeState; className?: string }) {
  const m = STATE_META[state];
  return (
    <Badge tone={m.tone} className={className}>
      <span className="h-1.5 w-1.5 rounded-full" style={{ background: m.hex }} aria-hidden="true" />
      {m.label}
    </Badge>
  );
}
export const SeverityBadge = ({ severity }: { severity: Severity }) => (
  <Badge tone={SEVERITY_META[severity].tone}>{SEVERITY_META[severity].label}</Badge>
);
export const IncidentStatusBadge = ({ status }: { status: IncidentStatus | "historical" }) => (
  <Badge tone={INCIDENT_STATUS_META[status].tone}>{INCIDENT_STATUS_META[status].label}</Badge>
);
export function AgentStatusBadge({ status }: { status: AgentStatus }) {
  const m = AGENT_STATUS_META[status];
  return (
    <Badge tone={m.tone}>
      {status === "running" && <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-gold" aria-hidden="true" />}
      {m.label}
    </Badge>
  );
}

/** Always visible wherever data is shown, so nothing simulated can pass as live. */
export function SourceBadge({ source, className }: { source?: DataSource; className?: string }) {
  if (!source) return null;
  const live = source.kind === "live";
  return (
    <Badge tone={live ? "success" : "gold"} className={className} title={source.label}>
      {live ? <PlugZap size={11} /> : <DatabaseZap size={11} />}
      {live ? "Live" : "Demo data"}
    </Badge>
  );
}

/* ------------------------------- layout ------------------------------------ */

export function PageHeader({
  eyebrow,
  title,
  subtitle,
  actions,
  source,
}: {
  eyebrow: string;
  title: string;
  subtitle?: ReactNode;
  actions?: ReactNode;
  source?: DataSource;
}) {
  return (
    <header className="mb-8 flex flex-col gap-5 md:flex-row md:items-end md:justify-between">
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-3">
          <p className="eyebrow">{eyebrow}</p>
          <SourceBadge source={source} />
        </div>
        <h1 className="display mt-3 text-[clamp(28px,3.4vw,44px)] text-ivory">{title}</h1>
        {subtitle && <p className="mt-3 max-w-3xl text-[15px] leading-relaxed text-mute">{subtitle}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-3">{actions}</div>}
    </header>
  );
}

export function Panel({
  title,
  subtitle,
  actions,
  children,
  className,
  bodyClassName,
  id,
}: {
  title?: ReactNode;
  subtitle?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
  bodyClassName?: string;
  id?: string;
}) {
  return (
    <section id={id} className={cn("panel flex min-w-0 flex-col", className)}>
      {(title || actions) && (
        <div className="flex items-start justify-between gap-3 border-b border-line/80 px-5 py-4">
          <div className="min-w-0">
            <h2 className="font-mono text-[11px] uppercase tracking-label text-gold">{title}</h2>
            {subtitle && <p className="mt-1 text-[12.5px] text-mute">{subtitle}</p>}
          </div>
          {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
        </div>
      )}
      <div className={cn("min-h-0 flex-1 p-5", bodyClassName)}>{children}</div>
    </section>
  );
}

export function MetricCard({
  label,
  value,
  hint,
  tone = "default",
  icon,
  index = 0,
}: {
  label: string;
  value: ReactNode;
  hint?: ReactNode;
  tone?: "default" | "critical" | "warning" | "success";
  icon?: ReactNode;
  index?: number;
}) {
  const color = { default: "text-ivory", critical: "text-critical", warning: "text-warning", success: "text-success" }[tone];
  return (
    <motion.div
      initial={{ opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.5, ease, delay: index * 0.05 }}
      whileHover={{ y: -2 }}
      className="panel group relative overflow-hidden p-5 transition-colors hover:border-gold/40"
    >
      <span aria-hidden="true" className="absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-gold/50 to-transparent opacity-0 transition-opacity group-hover:opacity-100" />
      <div className="flex items-start justify-between gap-2">
        <p className="font-mono text-[10.5px] uppercase tracking-label text-mute">{label}</p>
        <span className="text-gold/70">{icon}</span>
      </div>
      <p className={cn("mt-4 font-display text-[40px] font-semibold leading-none tabular-nums", color)}>{value}</p>
      {hint && <p className="mt-3 text-[12px] text-mute">{hint}</p>}
    </motion.div>
  );
}

/* ----------------------------- empty / error ------------------------------- */

export function EmptyState({
  icon,
  title,
  body,
  action,
  className,
}: {
  icon?: ReactNode;
  title: string;
  body?: ReactNode;
  action?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("flex flex-col items-center justify-center gap-3 px-6 py-12 text-center", className)}>
      <span className="grid h-12 w-12 place-items-center rounded-full border border-gold/25 bg-gold/5 text-gold">
        {icon ?? <CircleDashed size={20} />}
      </span>
      <h3 className="font-display text-[22px] font-semibold uppercase tracking-[0.04em] text-ivory">{title}</h3>
      {body && <p className="max-w-md text-[13.5px] leading-relaxed text-mute">{body}</p>}
      {action && <div className="mt-2">{action}</div>}
    </div>
  );
}

export function ErrorState({ error, onRetry, className }: { error: unknown; onRetry?: () => void; className?: string }) {
  return (
    <div role="alert" className={cn("flex flex-col items-center gap-3 px-6 py-12 text-center", className)}>
      <span className="grid h-12 w-12 place-items-center rounded-full border border-critical/40 bg-critical/10 text-critical">
        <AlertTriangle size={20} />
      </span>
      <h3 className="font-display text-[22px] font-semibold uppercase tracking-[0.04em] text-ivory">Could not load data</h3>
      <p className="max-w-md text-[13.5px] leading-relaxed text-mute">
        {errorMessage(error)}
        {error instanceof ApiError && error.status ? ` (HTTP ${error.status})` : ""}
      </p>
      <p className="max-w-md text-[12px] text-mute/80">
        OpsPilot will not substitute demo data for a failing live connection.
      </p>
      {onRetry && (
        <Button size="sm" variant="outline" onClick={onRetry}>
          <RefreshCw size={13} /> Retry
        </Button>
      )}
    </div>
  );
}

export function NotConnected({ environment }: { environment: string }) {
  const setEnv = useAppStore((s) => s.setEnvironment);
  return (
    <div className="panel mx-auto mt-6 max-w-2xl">
      <EmptyState
        icon={<PlugZap size={20} />}
        title={`${environment[0]!.toUpperCase()}${environment.slice(1)} is not connected`}
        body="No OpsPilot backend is configured for this environment, so there is nothing real to show. Nothing here is simulated or implied. Switch to Simulation to explore with clearly labelled demo data, or configure a backend."
        action={
          <div className="flex flex-wrap justify-center gap-3">
            <Button variant="gold" onClick={() => setEnv("simulation")}>
              Switch to Simulation
            </Button>
            <Button variant="outline" asChild>
              <Link to="/settings">Connection settings</Link>
            </Button>
          </div>
        }
      />
    </div>
  );
}

/** One place that decides loading / not-connected / error / content for a query. */
export function QueryBoundary<T>({
  query,
  skeleton,
  children,
}: {
  query: UseQueryResult<Envelope<T>, unknown>;
  skeleton?: ReactNode;
  children: (data: T, source: DataSource) => ReactNode;
}) {
  const environment = useAppStore((s) => s.environment);
  if (query.error instanceof NotConnectedError) return <NotConnected environment={environment} />;
  if (query.isPending) return <>{skeleton ?? <DefaultSkeleton />}</>;
  if (query.isError) return <ErrorState error={query.error} onRetry={() => void query.refetch()} />;
  return <>{children(query.data.data, query.data.source)}</>;
}

export function DefaultSkeleton() {
  return (
    <div className="space-y-4" aria-busy="true" aria-label="Loading">
      <Skeleton className="h-24" />
      <Skeleton className="h-64" />
    </div>
  );
}

/* --------------------------------- bits ------------------------------------ */

export function Sparkline({ values, color = "#C9A96E", height = 28, width = 96 }: { values: number[]; color?: string; height?: number; width?: number }) {
  if (values.length < 2) return null;
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;
  const pts = values.map((v, i) => `${(i / (values.length - 1)) * width},${height - 2 - ((v - min) / span) * (height - 4)}`).join(" ");
  return (
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} aria-hidden="true">
      <polyline points={pts} fill="none" stroke={color} strokeWidth="1.5" strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  );
}

export function ConfidenceBar({ value, threshold, className }: { value: number; threshold?: number; className?: string }) {
  const below = threshold != null && value < threshold;
  return (
    <div className={cn("relative h-2 w-full overflow-hidden rounded-full bg-elevated", className)} role="meter" aria-valuenow={Math.round(value * 100)} aria-valuemin={0} aria-valuemax={100}>
      <motion.div
        className={cn("h-full rounded-full", below ? "bg-warning" : "bg-gradient-to-r from-gold-muted to-gold-pale")}
        initial={{ width: 0 }}
        animate={{ width: `${value * 100}%` }}
        transition={{ duration: 0.9, ease }}
      />
      {threshold != null && <span aria-hidden="true" className="absolute inset-y-0 w-px bg-ivory/70" style={{ left: `${threshold * 100}%` }} />}
    </div>
  );
}

export function Fade({ children, k }: { children: ReactNode; k: string }) {
  return (
    <AnimatePresence mode="wait" initial={false}>
      <motion.div key={k} initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} transition={{ duration: 0.25, ease }}>
        {children}
      </motion.div>
    </AnimatePresence>
  );
}

export function KV({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="font-mono text-[10px] uppercase tracking-label text-mute">{label}</dt>
      <dd className="mt-1 text-[14px] text-ivory">{children}</dd>
    </div>
  );
}
