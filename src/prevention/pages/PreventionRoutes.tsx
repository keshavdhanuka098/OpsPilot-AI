import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { useEffect } from "react";
import { NavLink, Navigate, Route, Routes, useLocation } from "react-router-dom";
import { ease } from "../../lib/motion";
import { PreventionProvider, usePrevention } from "../hooks/PreventionContext";
import { SimulatedTag } from "../components/ui";
import { CascadeForecast } from "./CascadeForecast";
import { DigitalTwin } from "./DigitalTwin";
import { Overview } from "./Overview";
import { Recommendations } from "./Recommendations";
import { Rehearsal } from "./Rehearsal";
import { ReportPage } from "./ReportPage";
import { ResilienceScorePage } from "./ResilienceScorePage";
import { ScenarioLab } from "./ScenarioLab";
import { Weaknesses } from "./Weaknesses";
import { WhatIf } from "./WhatIf";

/** Mounted inside the app layout at `/prevention/*`. */
export const BASE = "/prevention";

const SECTIONS = [
  { to: "", label: "Overview" },
  { to: "resilience-score", label: "Resilience score" },
  { to: "scenario-lab", label: "Scenario lab" },
  { to: "digital-twin", label: "Digital twin" },
  { to: "weaknesses", label: "Weaknesses" },
  { to: "cascade-forecast", label: "Cascade forecast" },
  { to: "recommendations", label: "Recommendations" },
  { to: "what-if", label: "What-if" },
  { to: "rehearsal", label: "Disaster rehearsal", signature: true },
  { to: "report", label: "Report" },
];

function Chrome() {
  const { api } = usePrevention();
  const location = useLocation();
  const reduce = useReducedMotion();
  const section = location.pathname.replace(BASE, "").split("/")[1] ?? "";

  // The app layout scrolls inside <main id="main">, not the window.
  useEffect(() => { document.getElementById("main")?.scrollTo?.({ top: 0 }); }, [section]);

  return (
    <div>
      <div className="sticky top-0 z-20 -mx-4 border-b border-line bg-obsidian/92 px-4 backdrop-blur md:-mx-8 md:px-8">
        <div className="flex items-center gap-4">
          <nav className="-mb-px flex flex-1 gap-1 overflow-x-auto" aria-label="Prevention Mode sections">
            {SECTIONS.map((s) => (
              <NavLink key={s.to} to={`${BASE}/${s.to}`} end={s.to === ""}
                className={({ isActive }) => `relative shrink-0 whitespace-nowrap px-3 py-3.5 text-[13px] transition-colors ${isActive ? "text-gold-pale" : s.signature ? "text-gold hover:text-gold-pale" : "text-mute hover:text-ivory"}`}>
                {({ isActive }) => (
                  <>
                    {s.label}
                    {isActive && <motion.span layoutId="prevention-tab" className="absolute inset-x-3 bottom-0 h-px bg-gold" transition={{ duration: reduce ? 0 : 0.4, ease }} />}
                  </>
                )}
              </NavLink>
            ))}
          </nav>
          <span className="hidden shrink-0 xl:block"><SimulatedTag>{api.label}</SimulatedTag></span>
        </div>
      </div>
      <div className="pt-8 md:pt-10">
        <AnimatePresence mode="wait" initial={false}>
          <motion.div key={section} initial={reduce ? false : { opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} exit={reduce ? { opacity: 0 } : { opacity: 0, y: -8 }} transition={{ duration: 0.35, ease }}>
            <Routes location={location}>
              <Route index element={<Overview />} />
              <Route path="resilience-score" element={<ResilienceScorePage />} />
              <Route path="scenario-lab" element={<ScenarioLab />} />
              <Route path="digital-twin" element={<DigitalTwin />} />
              <Route path="weaknesses" element={<Weaknesses />} />
              <Route path="cascade-forecast" element={<CascadeForecast />} />
              <Route path="recommendations" element={<Recommendations />} />
              <Route path="what-if" element={<WhatIf />} />
              <Route path="rehearsal" element={<Rehearsal />} />
              <Route path="report" element={<ReportPage />} />
              <Route path="*" element={<Navigate to={BASE} replace />} />
            </Routes>
          </motion.div>
        </AnimatePresence>
      </div>
    </div>
  );
}

export default function PreventionRoutes() {
  return (
    <PreventionProvider>
      <Chrome />
    </PreventionProvider>
  );
}
