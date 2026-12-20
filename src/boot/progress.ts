/** Total loader duration, ms. Progress reaches exactly 100 at this instant. */
export const LOADER_MS = 7000;

/** Hold on the finished state before handing over to the application, ms. */
export const HOLD_MS = 650;

/**
 * Keyframes of (seconds, percent). Piecewise-linear and strictly increasing, so
 * progress is deterministic, monotonic and never jumps. The bar becomes visible
 * at 2.5s (spec), which is why the first segment is deliberately shallow.
 */
const KEYS: ReadonlyArray<readonly [number, number]> = [
  [0, 0],
  [2.5, 6],
  [4, 38],
  [5.5, 71],
  [6.5, 93],
  [7, 100],
];

/** Percent (0–100) for an elapsed time in ms. No randomness anywhere. */
export function progressAt(elapsedMs: number): number {
  const t = Math.max(0, elapsedMs) / 1000;
  if (t >= 7) return 100;
  for (let i = 1; i < KEYS.length; i++) {
    const [t1, p1] = KEYS[i];
    if (t <= t1) {
      const [t0, p0] = KEYS[i - 1];
      return p0 + ((p1 - p0) * (t - t0)) / (t1 - t0);
    }
  }
  return 100;
}
