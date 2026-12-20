import { CornerDownLeft, Search } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { NAV } from "../../app/nav";
import { useDashboard, useMemoryRecords } from "../../hooks/queries";
import { cn } from "../../lib/utils";

type Result = { id: string; group: string; label: string; hint?: string; to: string };

export function GlobalSearch({ className }: { className?: string }) {
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const nav = useNavigate();
  const dash = useDashboard();
  const mem = useMemoryRecords();

  const results = useMemo<Result[]>(() => {
    const term = q.trim().toLowerCase();
    const all: Result[] = [
      ...NAV.map((n) => ({ id: n.to, group: "Pages", label: n.label, hint: n.keywords, to: n.to })),
      ...(dash.data?.data.incidents ?? []).map((i) => ({ id: i.id, group: "Incidents", label: `${i.id} · ${i.title}`, hint: i.summary, to: `/incidents/${i.id}` })),
      ...(dash.data?.data.services ?? []).map((s) => ({ id: s.id, group: "Services", label: s.name, hint: `${s.kind} ${s.owner}`, to: `/dependencies?service=${s.id}` })),
      ...(mem.data?.data ?? []).map((r) => ({ id: r.id, group: "Incident memory", label: `${r.id} · ${r.title}`, hint: `${r.rootCause} ${r.tags.join(" ")}`, to: `/memory?record=${r.id}` })),
    ];
    if (!term) return all.filter((r) => r.group === "Pages").slice(0, 8);
    return all.filter((r) => `${r.label} ${r.hint ?? ""}`.toLowerCase().includes(term)).slice(0, 10);
  }, [q, dash.data, mem.data]);

  useEffect(() => setActive(0), [q]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        input.current?.focus();
        setOpen(true);
      }
    };
    const onDown = (e: MouseEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("mousedown", onDown);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("mousedown", onDown);
    };
  }, []);

  const go = (r: Result) => {
    nav(r.to);
    setOpen(false);
    setQ("");
    input.current?.blur();
  };

  let lastGroup = "";
  return (
    <div ref={box} className={cn("relative", className)}>
      <Search size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-mute" />
      <input
        ref={input}
        value={q}
        onChange={(e) => {
          setQ(e.target.value);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") {
            e.preventDefault();
            setActive((a) => Math.min(results.length - 1, a + 1));
          } else if (e.key === "ArrowUp") {
            e.preventDefault();
            setActive((a) => Math.max(0, a - 1));
          } else if (e.key === "Enter" && results[active]) go(results[active]!);
          else if (e.key === "Escape") {
            setOpen(false);
            input.current?.blur();
          }
        }}
        role="combobox"
        aria-expanded={open}
        aria-controls="global-search-list"
        aria-label="Global search"
        placeholder="Search incidents, services, pages"
        className="h-10 w-full rounded-md border border-line bg-deep pl-9 pr-14 text-[13px] text-ivory placeholder:text-mute/70 transition-colors hover:border-gold/30 focus:border-gold/60 focus:outline-none"
      />
      <kbd className="pointer-events-none absolute right-3 top-1/2 hidden -translate-y-1/2 rounded border border-line px-1.5 py-0.5 font-mono text-[10px] text-mute sm:block">⌘K</kbd>
      {open && (
        <ul id="global-search-list" role="listbox" className="absolute left-0 right-0 top-12 z-[75] max-h-[60vh] overflow-y-auto rounded-lg border border-gold/25 bg-charcoal p-1.5 shadow-card animate-pop-in">
          {results.length === 0 && <li className="px-3 py-6 text-center text-[13px] text-mute">No results for “{q}”.</li>}
          {results.map((r, i) => {
            const header = r.group !== lastGroup ? r.group : null;
            lastGroup = r.group;
            return (
              <li key={`${r.group}-${r.id}`} role="presentation">
                {header && <p className="px-3 pb-1 pt-2 font-mono text-[10px] uppercase tracking-label text-mute">{header}</p>}
                <button
                  role="option"
                  aria-selected={i === active}
                  onMouseEnter={() => setActive(i)}
                  onClick={() => go(r)}
                  className={cn("flex w-full items-center justify-between gap-3 rounded-md px-3 py-2 text-left text-[13px]", i === active ? "bg-gold/10 text-gold" : "text-ivory")}
                >
                  <span className="truncate">{r.label}</span>
                  {i === active && <CornerDownLeft size={13} />}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
