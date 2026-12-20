import type { HealthState, ImpactSeverity, Severity } from "../types";

export const STATE_META: Record<HealthState, { label: string; color: string; hint: string }> = {
  healthy: { label: "Healthy", color: "#42B883", hint: "Operating normally" },
  at_risk: { label: "At risk", color: "#E5AE55", hint: "Not impaired yet, but exposed" },
  degraded: { label: "Degraded", color: "#D98A4E", hint: "Reduced capacity or slow" },
  failed: { label: "Failed", color: "#E16D69", hint: "Not serving requests" },
  isolated: { label: "Isolated", color: "#7F8894", hint: "Running but cut off from every serving entry point" },
};
export const STATE_ORDER: HealthState[] = ["healthy", "at_risk", "degraded", "failed", "isolated"];

export const SEVERITY_META: Record<Severity, { label: string; color: string; rank: number }> = {
  critical: { label: "Critical", color: "#E16D69", rank: 3 },
  high: { label: "High", color: "#D98A4E", rank: 2 },
  medium: { label: "Medium", color: "#E5AE55", rank: 1 },
  low: { label: "Low", color: "#93979D", rank: 0 },
};

export const IMPACT_META: Record<ImpactSeverity, { label: string; color: string }> = {
  critical: { label: "Critical", color: "#E16D69" },
  major: { label: "Major", color: "#D98A4E" },
  moderate: { label: "Moderate", color: "#E5AE55" },
  minor: { label: "Minor", color: "#42B883" },
};

export const money = (v: number, currency = "USD") =>
  new Intl.NumberFormat("en-US", { style: "currency", currency, maximumFractionDigits: 0 }).format(v);
export const pct = (v: number, digits = 0) => `${(v * 100).toFixed(digits)}%`;
export const signed = (v: number, digits = 1) => `${v > 0 ? "+" : v < 0 ? "−" : ""}${Math.abs(v).toFixed(digits)}`;
export const titleCase = (s: string) => s.replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase());
export const formatDateTime = (iso: string) =>
  new Date(iso).toLocaleString("en-GB", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "UTC", timeZoneName: "short" });

export const WEAKNESS_TYPE_LABEL: Record<string, string> = {
  single_point_of_failure: "Single point of failure",
  database_no_failover: "No database failover",
  dependency_concentration: "Dependency concentration",
  missing_redundancy: "Missing redundancy",
  external_no_fallback: "External dependency, no fallback",
  cascade_amplifier: "Cascade amplifier",
  missing_circuit_breaker: "No circuit breaker",
  unbounded_load: "Unbounded load",
  connection_exhaustion: "Connection exhaustion",
  shared_queue_coupling: "Shared queue coupling",
};
