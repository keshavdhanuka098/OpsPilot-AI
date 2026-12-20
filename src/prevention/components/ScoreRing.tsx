import { animate, useReducedMotion } from "framer-motion";
import { useEffect, useRef, useState } from "react";
import { ease } from "../../lib/motion";

function colorFor(v: number) {
  return v >= 85 ? "#42B883" : v >= 70 ? "#A8C97E" : v >= 55 ? "#C9A96E" : v >= 40 ? "#D98A4E" : "#E16D69";
}

/** Animated 0–100 ring. Re-animates from its previous value whenever `value` changes. */
export function ScoreRing({ value, size = 220, label, caption, stroke = 10 }: { value: number; size?: number; label?: string; caption?: string; stroke?: number }) {
  const reduce = useReducedMotion();
  const [shown, setShown] = useState(reduce ? value : 0);
  const prev = useRef(reduce ? value : 0);

  useEffect(() => {
    if (reduce) { setShown(value); prev.current = value; return; }
    const c = animate(prev.current, value, { duration: 1.4, ease, onUpdate: (v) => { setShown(v); prev.current = v; } });
    return () => c.stop();
  }, [value, reduce]);

  const r = (size - stroke) / 2 - 6;
  const circ = 2 * Math.PI * r;
  const frac = shown / 100;
  const color = colorFor(shown);
  const ticks = Array.from({ length: 40 }, (_, i) => i);

  return (
    <div className="relative shrink-0" style={{ width: size, height: size }} role="img" aria-label={`${label ?? "Score"} ${value} out of 100`}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
        {ticks.map((i) => {
          const a = (i / 40) * Math.PI * 2 - Math.PI / 2;
          const r1 = size / 2 - 1;
          const r2 = r1 - (i % 5 === 0 ? 6 : 3);
          return <line key={i} x1={size / 2 + r1 * Math.cos(a)} y1={size / 2 + r1 * Math.sin(a)} x2={size / 2 + r2 * Math.cos(a)} y2={size / 2 + r2 * Math.sin(a)} stroke="#C9A96E" strokeOpacity={i / 40 <= frac ? 0.55 : 0.15} strokeWidth={1} />;
        })}
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="#292D32" strokeWidth={stroke} />
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={color} strokeWidth={stroke} strokeLinecap="round" strokeDasharray={circ} strokeDashoffset={circ * (1 - frac)} transform={`rotate(-90 ${size / 2} ${size / 2})`} />
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center text-center">
        <span className="font-display font-semibold leading-none text-ivory" style={{ fontSize: size * 0.27, fontVariantNumeric: "tabular-nums" }}>{shown.toFixed(0)}</span>
        {label && <span className="mt-1.5 text-[12px] text-mute">{label}</span>}
        {caption && <span className="mt-0.5 text-[13px] font-medium" style={{ color }}>{caption}</span>}
      </div>
    </div>
  );
}
