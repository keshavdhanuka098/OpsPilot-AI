import { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { InfraGraph } from "../components/InfraGraph";
import { WeaknessCard } from "../components/domain";
import { Chip, EmptyNote, PageHeader, Panel, SimulatedTag, Stat } from "../components/ui";
import { usePrevention } from "../hooks/PreventionContext";
import type { Severity } from "../types";
import { SEVERITY_META, WEAKNESS_TYPE_LABEL } from "../utils/format";
import { isSpof, weaknessCountByNode } from "../utils/graph";
import { BASE } from "./PreventionRoutes";

export function Weaknesses() {
  const { scan, selectNode } = usePrevention();
  const go = useNavigate();
  const [sev, setSev] = useState<Severity | "all">("all");
  const [type, setType] = useState<string>("all");
  const [onlySpof, setOnlySpof] = useState(false);
  const [node, setNode] = useState<string | null>(null);
  const counts = useMemo(() => weaknessCountByNode(scan.weaknesses), [scan.weaknesses]);
  const types = [...new Set(scan.weaknesses.map((w) => w.type))];
  const shown = scan.weaknesses.filter((w) => (sev === "all" || w.severity === sev) && (type === "all" || w.type === type) && (!onlySpof || isSpof(w)));

  return (
    <>
      <PageHeader title="Single point of failure detector" lead="Deterministic graph analysis: components with no alternative, critical databases without failover, concentrated dependencies, unprotected external calls and blast-radius amplifiers."
        right={<SimulatedTag />} />
      <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
        {(["critical", "high", "medium", "low"] as Severity[]).map((s) => (
          <Stat key={s} label={`${SEVERITY_META[s].label} severity`} value={scan.weaknesses.filter((w) => w.severity === s).length} color={SEVERITY_META[s].color} />
        ))}
      </div>
      <Panel className="mt-6" title="Where the weaknesses sit" subtitle="Counts on each node are detected weaknesses. Select a node to filter the list below to it; select it again to clear.">
        <InfraGraph graph={scan.graph} weaknessCounts={counts} height={340} selectedId={node} onSelect={setNode} />
      </Panel>

      <div className="mb-4 mt-8 flex flex-wrap items-center gap-2" role="group" aria-label="Filters">
        <Chip active={sev === "all"} onClick={() => setSev("all")}>All severities</Chip>
        {(["critical", "high", "medium", "low"] as Severity[]).map((s) => <Chip key={s} active={sev === s} onClick={() => setSev(s)}>{SEVERITY_META[s].label}</Chip>)}
        <span className="mx-2 h-4 w-px bg-line" />
        <Chip active={onlySpof} onClick={() => setOnlySpof((v) => !v)}>Single points of failure only</Chip>
        <select value={type} onChange={(e) => setType(e.target.value)} aria-label="Weakness type" className="h-8 rounded-full border border-line bg-charcoal px-3 text-[12px] text-mute">
          <option value="all">All types</option>
          {types.map((t) => <option key={t} value={t}>{WEAKNESS_TYPE_LABEL[t] ?? t}</option>)}
        </select>
        <span className="ml-auto text-[12px] text-mute">{shown.length} of {scan.weaknesses.length}</span>
      </div>
      <div className="space-y-3">
        {shown.length ? shown.map((w) => (
          <WeaknessCard key={w.id} w={w} graph={scan.graph} onInspect={() => { selectNode(w.componentId); go(`${BASE}/digital-twin`); }} />
        )) : <EmptyNote>No weaknesses match these filters.</EmptyNote>}
      </div>
    </>
  );
}
