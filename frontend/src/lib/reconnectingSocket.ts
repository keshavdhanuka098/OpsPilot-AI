/**
 * WebSocket with a defined lifecycle: connecting → open → closed → (jittered exponential backoff) → connecting…
 *
 * - Auto-reconnects until `close()` is called.
 * - Does NOT reconnect on 4401 (auth) / 4404 (unknown incident): retrying cannot succeed.
 * - Treats the server's 15 s ping as a heartbeat; if nothing arrives within `staleMs` the socket is recycled
 *   (covers half-open connections where onclose never fires).
 * - `onOpen` fires on every (re)connect so callers can resync state missed while disconnected.
 */
export type SocketState = "connecting" | "open" | "closed";

export type SocketOptions = {
  url: () => string;
  onMessage: (data: unknown) => void;
  onState?: (s: SocketState, info: { attempt: number; code?: number; fatal?: boolean }) => void;
  onOpen?: (isReconnect: boolean) => void;
  baseDelayMs?: number;
  maxDelayMs?: number;
  staleMs?: number;
  random?: () => number;
  factory?: (url: string) => WebSocket;
};

const FATAL_CODES = new Set([4401, 4404]);

export class ReconnectingSocket {
  private ws: WebSocket | null = null;
  private attempt = 0;
  private everOpened = false;
  private stopped = false;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private staleTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(private o: SocketOptions) {}

  start() {
    this.stopped = false;
    this.connect();
  }

  close() {
    this.stopped = true;
    clearTimeout(this.retryTimer);
    clearTimeout(this.staleTimer);
    const ws = this.ws;
    this.ws = null;
    if (ws) {
      ws.onopen = ws.onmessage = ws.onclose = ws.onerror = null;
      try {
        ws.close();
      } catch {
        /* already closed */
      }
    }
  }

  /** Delay for the n-th retry: base·2^n capped, with ±25 % jitter so many clients do not reconnect in lockstep. */
  delayFor(attempt: number) {
    const base = this.o.baseDelayMs ?? 800;
    const max = this.o.maxDelayMs ?? 15000;
    const raw = Math.min(max, base * 2 ** Math.max(0, attempt - 1));
    const rnd = (this.o.random ?? Math.random)();
    return Math.round(raw * (0.75 + rnd * 0.5));
  }

  private arm() {
    clearTimeout(this.staleTimer);
    const stale = this.o.staleMs ?? 40000;
    this.staleTimer = setTimeout(() => this.ws?.close(), stale);
  }

  private connect() {
    if (this.stopped) return;
    this.o.onState?.("connecting", { attempt: this.attempt });
    let ws: WebSocket;
    try {
      ws = (this.o.factory ?? ((u) => new WebSocket(u)))(this.o.url());
    } catch {
      this.scheduleRetry();
      return;
    }
    this.ws = ws;
    ws.onopen = () => {
      const re = this.everOpened;
      this.everOpened = true;
      this.attempt = 0;
      this.arm();
      this.o.onState?.("open", { attempt: 0 });
      this.o.onOpen?.(re);
    };
    ws.onmessage = (ev) => {
      this.arm();
      try {
        this.o.onMessage(JSON.parse(String(ev.data)));
      } catch {
        /* malformed frame: ignore */
      }
    };
    ws.onerror = () => {
      /* onclose always follows; handled there */
    };
    ws.onclose = (ev) => {
      clearTimeout(this.staleTimer);
      if (this.ws !== ws) return;
      this.ws = null;
      const fatal = FATAL_CODES.has(ev.code);
      this.o.onState?.("closed", { attempt: this.attempt, code: ev.code, fatal });
      if (!fatal) this.scheduleRetry();
    };
  }

  private scheduleRetry() {
    if (this.stopped) return;
    this.attempt += 1;
    this.retryTimer = setTimeout(() => this.connect(), this.delayFor(this.attempt));
  }
}
