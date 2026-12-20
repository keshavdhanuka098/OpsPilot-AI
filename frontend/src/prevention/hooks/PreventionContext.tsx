import { useReducedMotion } from "framer-motion";
import {
  createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode,
} from "react";
import { preventionApi, type PreventionApi } from "../services";
import type {
  CreateReportRequest, ResilienceReport, ScanResponse, ScoreCategoryId, ScoreConfigOverride, SimulationResult,
} from "../types";
import { fingerprint, maxHop } from "../utils/graph";

type Status = "loading" | "ready" | "error";

interface PreventionState {
  api: PreventionApi;
  status: Status;
  error: string | null;
  reload: () => void;
  scan: ScanResponse;
  baseline: Record<string, SimulationResult>;
  /** True if the original graph still has the fingerprint it had when loaded. */
  graphUnchanged: boolean;
  loadedFingerprint: string;

  scoreConfig: ScoreConfigOverride;
  setWeight: (id: ScoreCategoryId, value: number) => void;
  setScoreParam: (patch: Omit<ScoreConfigOverride, "weights">) => void;
  resetScoreConfig: () => void;
  rescanning: boolean;

  activeScenarioId: string | null;
  activeResult: SimulationResult | null;
  /** null = fully revealed, -1 = nothing revealed yet. */
  revealHop: number | null;
  running: boolean;
  runScenario: (id: string) => Promise<void>;
  resetSimulation: () => void;

  selectedNodeId: string | null;
  selectNode: (id: string | null) => void;

  whatIfSelection: string[];
  setWhatIfSelection: (ids: string[]) => void;
  whatIfAutoRun: boolean;
  startWhatIf: (ids: string[]) => void;
  consumeAutoRun: () => void;

  report: ResilienceReport | null;
  setReport: (r: ResilienceReport | null) => void;
  generateReport: (req: CreateReportRequest) => Promise<ResilienceReport>;
}

const Ctx = createContext<PreventionState | null>(null);

export function PreventionProvider({ children }: { children: ReactNode }) {
  const api = preventionApi;
  const reduce = useReducedMotion();
  const [status, setStatus] = useState<Status>("loading");
  const [error, setError] = useState<string | null>(null);
  const [scan, setScan] = useState<ScanResponse | null>(null);
  const [baseline, setBaseline] = useState<Record<string, SimulationResult>>({});
  const [loadedFingerprint, setLoadedFingerprint] = useState("");
  const [nonce, setNonce] = useState(0);

  const [scoreConfig, setScoreConfig] = useState<ScoreConfigOverride>({});
  const [rescanning, setRescanning] = useState(false);
  const rescanSeq = useRef(0);
  const debounce = useRef<number>();

  const [activeScenarioId, setActiveScenarioId] = useState<string | null>(null);
  const [activeResult, setActiveResult] = useState<SimulationResult | null>(null);
  const [revealHop, setRevealHop] = useState<number | null>(null);
  const [running, setRunning] = useState(false);
  const timer = useRef<number>();

  const [selectedNodeId, selectNode] = useState<string | null>(null);
  const [whatIfSelection, setWhatIfSelection] = useState<string[]>([]);
  const [whatIfAutoRun, setWhatIfAutoRun] = useState(false);
  const [report, setReport] = useState<ResilienceReport | null>(null);

  useEffect(() => {
    let cancelled = false;
    setStatus("loading");
    (async () => {
      try {
        const s = await api.scan();
        const sims = await Promise.all(s.scenarios.map((sc) => api.simulate({ scenarioId: sc.id })));
        if (cancelled) return;
        setScan(s);
        setBaseline(Object.fromEntries(sims.map((r) => [r.scenarioId, r])));
        setLoadedFingerprint(fingerprint(s.graph));
        setStatus("ready");
      } catch (e) {
        if (cancelled) return;
        setError(e instanceof Error ? e.message : "Unable to load Prevention Mode data.");
        setStatus("error");
      }
    })();
    return () => { cancelled = true; };
  }, [api, nonce]);

  useEffect(() => () => { window.clearInterval(timer.current); window.clearTimeout(debounce.current); }, []);

  const queueRescan = useCallback((next: ScoreConfigOverride) => {
    setScoreConfig(next);
    window.clearTimeout(debounce.current);
    debounce.current = window.setTimeout(async () => {
      const seq = ++rescanSeq.current;
      setRescanning(true);
      try {
        const s = await api.scan({ scoreConfig: next });
        if (seq === rescanSeq.current) setScan(s);
      } catch (e) {
        if (seq === rescanSeq.current) setError(e instanceof Error ? e.message : "Re-scan failed.");
      } finally {
        if (seq === rescanSeq.current) setRescanning(false);
      }
    }, 220);
  }, [api]);

  const setWeight = useCallback((id: ScoreCategoryId, v: number) => queueRescan({ ...scoreConfig, weights: { ...scoreConfig.weights, [id]: v } }), [queueRescan, scoreConfig]);
  const setScoreParam = useCallback((p: Omit<ScoreConfigOverride, "weights">) => queueRescan({ ...scoreConfig, ...p }), [queueRescan, scoreConfig]);
  const resetScoreConfig = useCallback(() => queueRescan({}), [queueRescan]);

  const resetSimulation = useCallback(() => {
    window.clearInterval(timer.current);
    setActiveScenarioId(null); setActiveResult(null); setRevealHop(null); setRunning(false);
  }, []);

  const runScenario = useCallback(async (id: string) => {
    window.clearInterval(timer.current);
    const result = baseline[id] ?? (await api.simulate({ scenarioId: id }));
    setActiveScenarioId(id);
    setActiveResult(result);
    if (reduce) { setRevealHop(null); setRunning(false); return; }
    const last = maxHop(result);
    let hop = -1;
    setRevealHop(-1);
    setRunning(true);
    timer.current = window.setInterval(() => {
      hop += 1;
      if (hop > last) {
        window.clearInterval(timer.current);
        setRevealHop(null);
        setRunning(false);
      } else setRevealHop(hop);
    }, 850);
  }, [api, baseline, reduce]);

  const startWhatIf = useCallback((ids: string[]) => { setWhatIfSelection(ids); setWhatIfAutoRun(true); }, []);
  const consumeAutoRun = useCallback(() => setWhatIfAutoRun(false), []);

  const generateReport = useCallback(async (req: CreateReportRequest) => {
    const r = await api.createReport({ ...req, scoreConfig: scoreConfig });
    setReport(r);
    return r;
  }, [api, scoreConfig]);

  const value = useMemo<PreventionState | null>(() => {
    if (!scan) return null;
    return {
      api, status, error, reload: () => setNonce((n) => n + 1), scan, baseline, loadedFingerprint,
      graphUnchanged: fingerprint(scan.graph) === loadedFingerprint,
      scoreConfig, setWeight, setScoreParam, resetScoreConfig, rescanning,
      activeScenarioId, activeResult, revealHop, running, runScenario, resetSimulation,
      selectedNodeId, selectNode, whatIfSelection, setWhatIfSelection, whatIfAutoRun, startWhatIf, consumeAutoRun,
      report, setReport, generateReport,
    };
  }, [api, status, error, scan, baseline, loadedFingerprint, scoreConfig, setWeight, setScoreParam, resetScoreConfig, rescanning,
    activeScenarioId, activeResult, revealHop, running, runScenario, resetSimulation, selectedNodeId, whatIfSelection, whatIfAutoRun,
    startWhatIf, consumeAutoRun, report, generateReport]);

  return (
    <Ctx.Provider value={value}>
      {value ? children : <LoadGate status={status} error={error} onRetry={() => setNonce((n) => n + 1)} />}
    </Ctx.Provider>
  );
}

function LoadGate({ status, error, onRetry }: { status: Status; error: string | null; onRetry: () => void }) {
  return (
    <div className="flex min-h-[60vh] items-center justify-center px-6 text-center">
      {status === "error" ? (
        <div className="max-w-md">
          <p className="font-display text-3xl text-ivory">Prevention data could not be loaded</p>
          <p className="mt-3 text-sm text-mute">{error}</p>
          <button type="button" onClick={onRetry} className="mt-6 h-10 rounded-[6px] border border-gold/40 px-5 font-mono text-[12px] uppercase tracking-label text-ivory hover:border-gold">
            Retry
          </button>
        </div>
      ) : (
        <p className="font-mono text-[12px] uppercase tracking-label text-gold" role="status">Analysing infrastructure…</p>
      )}
    </div>
  );
}

export function usePrevention(): PreventionState {
  const v = useContext(Ctx);
  if (!v) throw new Error("usePrevention must be used inside <PreventionProvider> once data has loaded");
  return v;
}
