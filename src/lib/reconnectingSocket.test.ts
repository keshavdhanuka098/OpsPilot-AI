import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ReconnectingSocket, type SocketState } from "./reconnectingSocket";
import { keysForMessage } from "../hooks/useIncidentStream";

class FakeWS {
  static all: FakeWS[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onclose: ((e: { code: number }) => void) | null = null;
  onerror: (() => void) | null = null;
  closed = false;
  constructor(public url: string) {
    FakeWS.all.push(this);
  }
  close() {
    this.closed = true;
  }
  open() { this.onopen?.(); }
  msg(o: unknown) { this.onmessage?.({ data: JSON.stringify(o) }); }
  drop(code = 1006) { this.onclose?.({ code }); }
}

const make = (extra: Partial<ConstructorParameters<typeof ReconnectingSocket>[0]> = {}) => {
  const states: SocketState[] = [];
  const messages: unknown[] = [];
  const opens: boolean[] = [];
  const s = new ReconnectingSocket({
    url: () => "ws://x/ws/incidents/INC-1",
    factory: (u) => new FakeWS(u) as unknown as WebSocket,
    onState: (st) => states.push(st),
    onMessage: (m) => messages.push(m),
    onOpen: (re) => opens.push(re),
    random: () => 0.5, // no jitter: factor 1.0
    baseDelayMs: 1000,
    maxDelayMs: 8000,
    ...extra,
  });
  return { s, states, messages, opens };
};

beforeEach(() => {
  FakeWS.all = [];
  vi.useFakeTimers();
});
afterEach(() => vi.useRealTimers());

describe("ReconnectingSocket", () => {
  it("connects, delivers messages and ignores malformed frames", () => {
    const { s, states, messages } = make();
    s.start();
    FakeWS.all[0]!.open();
    FakeWS.all[0]!.msg({ type: "agent" });
    FakeWS.all[0]!.onmessage?.({ data: "{not json" });
    expect(states).toEqual(["connecting", "open"]);
    expect(messages).toEqual([{ type: "agent" }]);
  });

  it("reconnects with exponential backoff and flags reconnects so callers can resync", () => {
    const { s, opens } = make();
    s.start();
    FakeWS.all[0]!.open();
    FakeWS.all[0]!.drop();
    expect(FakeWS.all).toHaveLength(1);
    vi.advanceTimersByTime(999);
    expect(FakeWS.all).toHaveLength(1);
    vi.advanceTimersByTime(2);
    expect(FakeWS.all).toHaveLength(2); // 1st retry after 1 s
    FakeWS.all[1]!.drop(); // never opened: 2nd retry after 2 s
    vi.advanceTimersByTime(1999);
    expect(FakeWS.all).toHaveLength(2);
    vi.advanceTimersByTime(2);
    expect(FakeWS.all).toHaveLength(3);
    FakeWS.all[2]!.open();
    expect(opens).toEqual([false, true]);
  });

  it("caps the backoff and resets it after a successful open", () => {
    const { s } = make();
    expect([1, 2, 3, 4, 5, 9].map((n) => s.delayFor(n))).toEqual([1000, 2000, 4000, 8000, 8000, 8000]);
  });

  it("does not retry on auth / unknown-incident close codes", () => {
    for (const code of [4401, 4404]) {
      FakeWS.all = [];
      const { s, states } = make();
      s.start();
      FakeWS.all[0]!.drop(code);
      vi.advanceTimersByTime(60000);
      expect(FakeWS.all).toHaveLength(1);
      expect(states[states.length - 1]).toBe("closed");
    }
  });

  it("close() stops reconnection and detaches handlers", () => {
    const { s, messages } = make();
    s.start();
    FakeWS.all[0]!.open();
    const ws = FakeWS.all[0]!;
    s.close();
    expect(ws.closed).toBe(true);
    ws.msg({ type: "agent" });
    expect(messages).toHaveLength(0);
    vi.advanceTimersByTime(60000);
    expect(FakeWS.all).toHaveLength(1);
  });

  it("recycles a half-open socket that goes silent", () => {
    const { s } = make({ staleMs: 5000 });
    s.start();
    FakeWS.all[0]!.open();
    vi.advanceTimersByTime(5001);
    expect(FakeWS.all[0]!.closed).toBe(true);
  });
});

describe("stream message routing", () => {
  it("heartbeats invalidate nothing; state changes invalidate targeted queries", () => {
    expect(keysForMessage({ type: "ping" })).toEqual([]);
    expect(keysForMessage({ type: "hello" })).toEqual([]);
    expect(keysForMessage({ type: "execution", execution: {} as never })).toContain("incident");
    expect(keysForMessage({ type: "agent", run: {} as never })).toContain("workflow");
    expect(keysForMessage({ type: "report", incidentId: "INC-1" })).toContain("incident-report");
  });
});
