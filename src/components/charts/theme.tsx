export const AXIS = { stroke: "#292d32", tick: { fill: "#93979D", fontSize: 11, fontFamily: "IBM Plex Mono, monospace" }, tickLine: false } as const;
export const GRID = { stroke: "#292d32", strokeDasharray: "3 6", vertical: false } as const;
export const COLORS = {
  gold: "#C9A96E",
  goldPale: "#E5D2A8",
  success: "#42B883",
  warning: "#E5AE55",
  critical: "#E16D69",
  mute: "#93979D",
  ivory: "#F4F1EA",
  steel: "#6F8FA8",
};

type TipProps = {
  active?: boolean;
  payload?: { name?: string; value?: number | string; color?: string; dataKey?: string | number }[];
  label?: string | number;
  unit?: string;
  format?: (v: number | string, name: string) => string;
};

export function DarkTooltip({ active, payload, label, unit, format }: TipProps) {
  if (!active || !payload?.length) return null;
  return (
    <div className="rounded-md border border-gold/30 bg-charcoal px-3 py-2 font-mono text-[11px] shadow-card">
      {label != null && <p className="mb-1 text-mute">{label}</p>}
      {payload.map((p) => (
        <p key={String(p.dataKey ?? p.name)} className="flex items-center gap-2 text-ivory">
          <span className="h-2 w-2 rounded-full" style={{ background: p.color }} />
          {p.name}: {format ? format(p.value ?? "", String(p.name)) : `${p.value}${unit ?? ""}`}
        </p>
      ))}
    </div>
  );
}

export function Legend({ items }: { items: [string, string][] }) {
  return (
    <ul className="mt-3 flex flex-wrap gap-x-5 gap-y-1.5 font-mono text-[10.5px] uppercase tracking-label text-mute">
      {items.map(([l, c]) => <li key={l} className="flex items-center gap-2"><span className="h-2 w-2 rounded-full" style={{ background: c }} />{l}</li>)}
    </ul>
  );
}

