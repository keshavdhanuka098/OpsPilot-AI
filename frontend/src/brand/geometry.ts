/**
 * OP monogram construction. Kept in sync with public/logo/*.svg.
 * An O ring is threaded by the stem of a P: the stem passes over the ring at both
 * crossings, while the ring passes over the bowl's lower rail.
 */
export const EMBLEM = {
  cx: 52,
  cy: 60,
  r: 30,
  stemX: 62,
  stemTop: 21,
  stemBottom: 100,
  bowl: "M62 24 H80 A18 18 0 0 1 80 60 H62",
  viewBox: "10 10.5 100 100",
  strokeWidth: 6,
  gap: 3,
  gradient: { x1: 19, y1: 21, x2: 101, y2: 100 },
} as const;

export const GOLD_STOPS: ReadonlyArray<readonly [number, string]> = [
  [0, "#E5D2A8"],
  [0.3, "#C9A96E"],
  [0.56, "#A88952"],
  [0.8, "#C9A96E"],
  [1, "#E5D2A8"],
];
