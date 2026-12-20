import { useMemo, useState } from "react";
import { InfraGraph } from "../components/InfraGraph";
import { NodeInspector } from "../components/NodeInspector";
import { ImpactStrip, WaveTimeline } from "../components/domain";
import { Btn, Legend, PageHeader, Panel, SimulatedTag } from "../components/ui";
import { usePrevention } from "../hooks/PreventionContext";
import { useActiveViz } from "../hooks/useActiveViz";
import { fingerprint, weaknessCountByNode } from "../utils/graph";

export function DigitalTwin() {
  const { scan, activeScenarioId, activeResult, revealHop, running, runScenario, resetSimulation, selectedNodeId, selectNode, graphUnchanged, loadedFingerprint } = usePrevention();
  const [pick, setPick] = useState(activeScenarioId ?? scan.scenarios[0].id);
  const viz = useActiveViz();
  const counts = useMemo(() => weaknessCountByNode(scan.weaknesses), [scan.weaknesses]);
  const simNode = activeResult?.nodes.find((n) => n.nodeId === selectedNodeId);

  return (
    <>
      <PageHeader title="Infrastructure digital twin" lead="A live dependency graph of the synthetic platform. Arrows point from caller to dependency; failures travel the other way. Running a scenario applies it to a copy and highlights the cascade."
        right={<SimulatedTag />} />
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <label className="flex items-center gap-2 text-[13px] text-mute">Scenario
          <select value={pick} onChange={(e) => setPick(e.target.value)} className="h-11 rounded-[6px] border border-line bg-charcoal px-3 text-[13.5px] text-ivory focus:border-gold" aria-label="Scenario to run">
            {scan.scenarios.map((s) => <option key={s.id} value={s.id}>{s.title}</option>)}
          </select>
        </label>
        <Btn variant="primary" onClick={() => runScenario(pick)} disabled={running}>{running ? "Propagating…" : "Run on twin"}</Btn>
        <Btn onClick={resetSimulation} disabled={!activeResult}>Reset</Btn>
        <div className="ml-auto"><Legend /></div>
      </div>

      <div className="grid gap-6 xl:grid-cols-[1fr_340px]">
        <div className="min-w-0">
          <InfraGraph graph={scan.graph} states={viz.states} highlightEdgeIds={viz.edges} selectedId={selectedNodeId} onSelect={selectNode} weaknessCounts={counts} height={520}
            title={activeResult ? activeResult.scenarioTitle : "Baseline infrastructure"} caption={activeResult ? (running ? "Failure propagating…" : "Final simulated state") : "All components operational (fixture state)"} />
          <p className={`mt-3 text-[12px] leading-relaxed ${graphUnchanged ? "text-mute" : "text-critical"}`}>
            Original graph fingerprint <span className="font-mono text-gold-pale">{fingerprint(scan.graph).slice(0, 10)}</span>
            {graphUnchanged ? ` matches the value at load (${loadedFingerprint.slice(0, 10)}): no simulation has modified it.` : " DIFFERS from load. The original was modified."}
            {activeResult && <> The simulation ran on a separate copy (<span className="font-mono text-gold-pale">{activeResult.graphFingerprint.slice(0, 10)}</span>).</>}
          </p>
        </div>
        <div>
          {selectedNodeId ? (
            <NodeInspector graph={scan.graph} nodeId={selectedNodeId} sim={simNode} weaknesses={scan.weaknesses} onClose={() => selectNode(null)} />
          ) : activeResult && !running ? (
            <Panel title="Simulation result"><p className="mb-4 text-[13px] leading-relaxed text-mute">{activeResult.summary}</p><ImpactStrip r={activeResult} /><p className="mt-4 text-[12px] text-mute">Select any node to inspect it.</p></Panel>
          ) : (
            <Panel title="Inspect a component"><p className="text-[13.5px] leading-relaxed text-mute">Select a node to see its resilience configuration, dependencies, assumptions and detected weaknesses. Run a scenario to see its simulated state too.</p></Panel>
          )}
        </div>
      </div>

      {activeResult && (
        <Panel className="mt-6" title="Failure propagation" subtitle="Each hop is one dependency step away from the injected fault.">
          <WaveTimeline r={activeResult} graph={scan.graph} upTo={revealHop} />
        </Panel>
      )}
    </>
  );
}
