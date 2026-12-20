import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { getAuthToken } from "../services/auth";
import { WS_BASE_URL } from "../services/config";
import { ReconnectingSocket } from "../lib/reconnectingSocket";
import type { IncidentStreamMessage } from "../types";
import { useProvider } from "./useProvider";

export type StreamState = "demo" | "connecting" | "open" | "closed" | "off";

const ALL = ["dashboard", "incident", "workflow", "evidence", "dependencies", "incident-report", "audit"];

/** Which cached queries a stream message makes stale. Targeted so one frame does not refetch the whole app. */
export function keysForMessage(msg: IncidentStreamMessage): string[] {
  switch (msg.type) {
    case "agent":
      return ["workflow", "evidence", "dashboard"];
    case "incident":
      return ["incident", "dashboard", "workflow", "evidence", "dependencies"];
    case "graph":
      return ["dependencies", "incident", "dashboard"];
    case "approval":
      return ["incident", "dashboard", "audit"];
    case "execution":
      return ["incident", "dependencies", "dashboard", "audit", "workflow"];
    case "report":
      return ["incident-report", "dashboard"];
    case "activity":
      return ["dashboard"];
    default:
      return []; // hello / ping: heartbeat only
  }
}

export function handleStreamMessage(qc: QueryClient, msg: IncidentStreamMessage) {
  for (const k of keysForMessage(msg)) void qc.invalidateQueries({ queryKey: [k] });
}

/**
 * WS /ws/incidents/{id}. With a live backend this opens a real socket (auto-reconnect, heartbeat, resync on every
 * reconnect). With the demo provider there is no socket: state is "demo" and pages poll. It never pretends to be live.
 * Queries keep polling as a safety net, so a dead socket degrades to slower updates rather than a frozen page.
 */
export function useIncidentStream(incidentId: string | null): StreamState {
  const p = useProvider();
  const qc = useQueryClient();
  const [state, setState] = useState<StreamState>("off");

  useEffect(() => {
    if (!incidentId || p.kind === "disconnected") {
      setState("off");
      return;
    }
    if (p.kind === "demo") {
      setState("demo");
      return;
    }
    const sock = new ReconnectingSocket({
      url: () => {
        const t = getAuthToken();
        return `${WS_BASE_URL || location.origin.replace(/^http/, "ws")}/ws/incidents/${encodeURIComponent(incidentId)}${t ? `?token=${encodeURIComponent(t)}` : ""}`;
      },
      onState: (s) => setState(s),
      onOpen: () => {
        // Anything that happened while disconnected is missed by the socket: resync from REST.
        for (const k of ALL) void qc.invalidateQueries({ queryKey: [k] });
      },
      onMessage: (m) => handleStreamMessage(qc, m as IncidentStreamMessage),
    });
    sock.start();
    return () => sock.close();
  }, [incidentId, p.kind, qc]);

  return state;
}
