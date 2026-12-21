import { animate, useReducedMotion } from "framer-motion";
import { useLayoutEffect, useRef } from "react";
import { ease } from "../lib/motion";

/** Tweens the first number in a label ("3/6", "14m") when it changes. Mounts at the true value. */
export function AnimatedValue({ value }: { value: string | number }) {
  const ref = useRef<HTMLSpanElement>(null);
  const text = String(value);
  const prev = useRef(parseFloat(text));
  const reduce = useReducedMotion();
  useLayoutEffect(() => {
    const el = ref.current!;
    const to = parseFloat(text);
    const from = prev.current;
    prev.current = to;
    el.textContent = text;
    if (reduce || !Number.isFinite(from) || !Number.isFinite(to) || from === to) return;
    const match = /^-?\d+(\.(\d+))?/.exec(text);
    if (!match) return;
    const digits = match[2]?.length ?? 0;
    const controls = animate(from, to, {
      duration: 0.6,
      ease,
      onUpdate: (v) => {
        prev.current = v;
        el.textContent = v.toFixed(digits) + text.slice(match[0].length);
      },
    });
    return () => controls.stop();
  }, [text, reduce]);
  return <span ref={ref} className="tabular-nums" />;
}
