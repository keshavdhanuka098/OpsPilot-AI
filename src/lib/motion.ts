export const ease = [0.22, 1, 0.36, 1] as const;

export const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

/** 0 → 1 between a and b (clamped). */
export const ramp = (t: number, a: number, b: number) => clamp01((t - a) / (b - a));

/** Smoothstep. */
export const smooth = (x: number) => x * x * (3 - 2 * x);
