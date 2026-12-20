import { useActiveIncidentId } from "../../hooks/queries";
import { useAppStore } from "../../stores/appStore";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../ui/select";

/** Chooses which incident the workspace is looking at. Remembered across pages. */
export function IncidentSwitcherBar({ onChange }: { onChange?: (id: string) => void }) {
  const { id, incidents } = useActiveIncidentId();
  const setActive = useAppStore((s) => s.setActiveIncident);
  if (incidents.length === 0) return null;
  return (
    <Select
      value={id ?? undefined}
      onValueChange={(v) => {
        setActive(v);
        onChange?.(v);
      }}
    >
      <SelectTrigger aria-label="Select incident" className="w-[260px]">
        <SelectValue placeholder="Select incident" />
      </SelectTrigger>
      <SelectContent>
        {incidents.map((i) => (
          <SelectItem key={i.id} value={i.id}>
            {i.id} · {i.title.length > 34 ? i.title.slice(0, 33) + "…" : i.title}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
