import type { AgentStatus, IncidentStatus, NodeState, Severity } from "../types";
import type { Tone } from "../components/ui/badge";

export const STATE_META: Record<NodeState, { label: string; tone: Tone; hex: string; text: string; ring: string }> = {
  healthy: { label: "Healthy", tone: "success", hex: "#42B883", text: "text-success", ring: "border-success/50" },
  degraded: { label: "Degraded", tone: "warning", hex: "#E5AE55", text: "text-warning", ring: "border-warning/60" },
  critical: { label: "Critical", tone: "critical", hex: "#E16D69", text: "text-critical", ring: "border-critical/70" },
  unknown: { label: "Unknown", tone: "neutral", hex: "#93979D", text: "text-mute", ring: "border-mute/50" },
};

export const SEVERITY_META: Record<Severity, { label: string; tone: Tone; rank: number }> = {
  critical: { label: "SEV-1 Critical", tone: "critical", rank: 0 },
  high: { label: "SEV-2 High", tone: "warning", rank: 1 },
  medium: { label: "SEV-3 Medium", tone: "gold", rank: 2 },
  low: { label: "SEV-4 Low", tone: "neutral", rank: 3 },
};

export const INCIDENT_STATUS_META: Record<IncidentStatus | "historical", { label: string; tone: Tone }> = {
  investigating: { label: "Investigating", tone: "gold" },
  awaiting_approval: { label: "Awaiting approval", tone: "warning" },
  executing: { label: "Executing", tone: "info" },
  resolved: { label: "Resolved", tone: "success" },
  abstained: { label: "AI abstained", tone: "warning" },
  failed: { label: "Recovery failed · rolled back", tone: "critical" },
  escalated: { label: "Escalated to human", tone: "critical" },
  historical: { label: "Historical", tone: "neutral" },
};

export const AGENT_STATUS_META: Record<AgentStatus, { label: string; tone: Tone }> = {
  idle: { label: "Idle", tone: "neutral" },
  queued: { label: "Queued", tone: "info" },
  running: { label: "Running", tone: "gold" },
  completed: { label: "Completed", tone: "success" },
  failed: { label: "Failed", tone: "critical" },
  awaiting_approval: { label: "Awaiting approval", tone: "warning" },
};

export const TONE_TEXT: Record<"critical" | "warning" | "info" | "success", string> = {
  critical: "text-critical",
  warning: "text-warning",
  info: "text-gold",
  success: "text-success",
};
