import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from "react";

/**
 * Boot state for the application.
 *
 * - `loaderDone`: the seven-second brand loader has finished. It runs once per boot
 *   (module-level flag below), never on route changes or API calls.
 * - `essentialReady`: essential backend data is available. Data layers call
 *   `holdEssential()` while they are fetching must-have data and the returned
 *   release function once it lands. If the loader finishes while something is
 *   still held, the app shows a proper loading state instead of empty UI.
 */
type BootState = {
  loaderDone: boolean;
  essentialReady: boolean;
  completeLoader: () => void;
  holdEssential: () => () => void;
};

const Ctx = createContext<BootState | null>(null);

/** Module scope = once per page load (application boot), not once per mount. */
let loaderHasRun = false;

export function BootProvider({ children }: { children: ReactNode }) {
  const [loaderDone, setLoaderDone] = useState(loaderHasRun);
  const [holds, setHolds] = useState(0);

  const completeLoader = useCallback(() => {
    loaderHasRun = true;
    setLoaderDone(true);
  }, []);

  const holdEssential = useCallback(() => {
    setHolds((n) => n + 1);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      setHolds((n) => Math.max(0, n - 1));
    };
  }, []);

  const value = useMemo<BootState>(
    () => ({ loaderDone, essentialReady: holds === 0, completeLoader, holdEssential }),
    [loaderDone, holds, completeLoader, holdEssential],
  );

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useBoot() {
  const v = useContext(Ctx);
  if (!v) throw new Error("useBoot must be used inside <BootProvider>");
  return v;
}
