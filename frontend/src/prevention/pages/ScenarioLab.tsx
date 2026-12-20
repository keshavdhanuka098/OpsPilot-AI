import { motion } from "framer-motion";
import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { ease } from "../../lib/motion";
import { InfraGraph } from "../components/InfraGraph";
import { ImpactStrip, JourneyBars, WaveTimeline } from "../components/domain";
import { Btn, Legend, PageHeader, Panel, SimulatedTag, Tag } from "../components/ui";
import { usePrevention } from "../hooks/PreventionContext";
import { useActiveViz } from "../hooks/useActiveViz";
import { titleCase } from "../utils/format";
import { BASE } from "./PreventionRoutes";

const MAG_COLOR = { moderate: "#E5AE55", severe: "#D98A4E", critical: "#E16D69" } as const;

export function ScenarioLab() {
  const { scan, activeScenarioId, activeResult, revealHop, running, runScenario, resetSimulation } = usePrevention();
  const [selected, setSelected] = useState(activeScenarioId ?? scan.scenarios[0].id);
  const [busy, setBusy] = useState(false);
  const viz = useActiveViz();
  const go = useNavigate();
  const sc = scan.scenarios.find((s) => s.id === selected)!;
  const showing = activeResult && activeScenarioId === selected ? activeResult : null;

  const run = async () => { setBusy(true); try { await runScenario(selected); } finally { setBusy(false); } };

  return (
    <>
      <PageHeader title="Failure scenario laboratory" lead="Pick a scenario, inspect its starting conditions, and run it on an independent copy of the infrastructure. The original graph is never modified." right={<SimulatedTag />} />
      <div className="grid gap-6 lg:grid-cols-[320px_1fr]">
        <ul className="space-y-2" aria-label="Scenarios">
          {scan.scenarios.map((s) => {
            const on = s.id === selected;
            return (
              <li key={s.id}>
                <button type="button" onClick={() => setSelected(s.id)} aria-pressed={on}
                  className={`w-full rounded-lg border p-4 text-left transition-colors ${on ? "border-gold bg-gold/10" : "border-line bg-charcoal/70 hover:border-gold/40"}`}>
                  <div className="flex items-center justify-between gap-2"><span className="text-[14.5px] text-ivory">{s.title}</span><span className="h-2 w-2 shrink-0 rounded-full" style={{ background: MAG_COLOR[s.magnitude] }} title={`${s.magnitude} magnitude`} /></div>
                  <p className="mt-1 text-[12px] text-mute">{titleCase(s.category)} · {s.targetLabel}</p>
                </button>
              </li>
            );
          })}
        </ul>

        <div className="space-y-6">
          <Panel title={sc.title} subtitle={sc.description}
            action={<div className="flex gap-2"><Btn variant="primary" onClick={run} disabled={busy || running}>{running ? "Simulating…" : showing ? "Run again" : "Run simulation"}</Btn><Btn onClick={resetSimulation} disabled={!activeResult}>Reset</Btn></div>}>
            <div className="grid gap-5 md:grid-cols-2">
              <div>
                <p className="text-[12px] font-medium text-gold">Initial conditions</p>
                <ul className="mt-2 list-disc space-y-1 pl-4 text-[13.5px] text-ivory/90">{sc.initialConditions.map((c) => <li key={c}>{c}</li>)}</ul>
                <p className="mt-4 text-[12px] font-medium text-gold">Affected infrastructure component</p>
                <p className="mt-1 text-[13.5px] text-ivory/90">{sc.targetLabel}</p>
                <p className="mt-4 text-[12px] font-medium text-gold">Failure severity</p>
                <div className="mt-1"><Tag color={MAG_COLOR[sc.magnitude]}>{titleCase(sc.magnitude)}</Tag></div>
              </div>
              <div>
                <p className="text-[12px] font-medium text-gold">Expected consequences</p>
                <ul className="mt-2 list-disc space-y-1 pl-4 text-[13.5px] text-ivory/90">{sc.expectedConsequences.map((c) => <li key={c}>{c}</li>)}</ul>
                <p className="mt-3 text-[11.5px] leading-relaxed text-mute">Expected consequences are the scenario author’s hypothesis. The simulation below shows what the model actually produces.</p>
              </div>
            </div>
          </Panel>

          {showing ? (
            <motion.div initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.5, ease }} className="space-y-6">
              <Panel title="Simulated cascading effects" subtitle={showing.summary}
                action={<Btn size="sm" variant="quiet" onClick={() => go(`${BASE}/digital-twin`)}>Open in digital twin</Btn>}>
                <div className="mb-4"><Legend /></div>
                <InfraGraph graph={scan.graph} states={viz.states} highlightEdgeIds={viz.edges} height={400} />
                <div className="mt-5"><WaveTimeline r={showing} graph={scan.graph} upTo={revealHop} /></div>
              </Panel>
              {!running && (
                <div className="grid gap-6 md:grid-cols-2">
                  <Panel title="Business impact (simulated)"><ImpactStrip r={showing} /></Panel>
                  <Panel title="Journeys affected"><JourneyBars r={showing} />
                    {showing.mitigations.length > 0 && <><p className="mb-1.5 mt-5 text-[12px] font-medium text-gold">Protections that engaged</p><ul className="list-disc space-y-1 pl-4 text-[12.5px] text-ivory/85">{showing.mitigations.map((m) => <li key={m}>{m}</li>)}</ul></>}
                  </Panel>
                </div>
              )}
            </motion.div>
          ) : (
            <p className="rounded-lg border border-dashed border-line p-8 text-center text-[14px] text-mute">Run the simulation to see how this failure spreads. Nothing is pre-computed for display: the result comes from the propagation engine when you press the button.</p>
          )}
        </div>
      </div>
    </>
  );
}
