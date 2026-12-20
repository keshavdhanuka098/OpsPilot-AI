import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { useLocation } from "react-router-dom";
import { PAGE_LOADERS, appPathOf } from "../app/pages";
import { currentProvider } from "../services/ops";
import { ops } from "../services/ops";

/**
 * Real readiness of what the first screen needs. The cinematic runs for seven seconds regardless,
 * but it may only say "ready" once every task here has actually settled.
 */
export type BootTaskState = "pending" | "ready" | "failed";
export type BootTask = { id: string; label: string; state: BootTaskState };

const withTimeout = <T,>(p: PromiseLike<T>, ms: number) =>
  Promise.race([p, new Promise<never>((_, rej) => setTimeout(() => rej(new Error("timeout")), ms))]);

export function useBootReadiness() {
  const qc = useQueryClient();
  const { pathname } = useLocation();
  const startPath = useRef(pathname).current;

  const [tasks, setTasks] = useState<BootTask[]>(() => initialTasks(startPath));

  useEffect(() => {
    let alive = true;
    const set = (id: string, state: BootTaskState) =>
      alive && setTasks((ts) => ts.map((t) => (t.id === id ? { ...t, state } : t)));
    const run = (id: string, job: () => Promise<unknown>) =>
      job().then(
        () => set(id, "ready"),
        () => set(id, "failed"),
      );

    void run("fonts", () =>
      withTimeout(
        Promise.all([
          document.fonts.load('600 32px "Bodoni Moda"'),
          document.fonts.load('400 12px "IBM Plex Mono"'),
          document.fonts.load('400 14px "Plus Jakarta Sans Variable"'),
        ]).then(() => document.fonts.ready),
        5000,
      ),
    );

    const appPath = appPathOf(startPath);
    if (appPath) {
      void run("modules", () => withTimeout<unknown>(PAGE_LOADERS[appPath](), 12000));
      const { kind, environment } = currentProvider();
      if (kind !== "disconnected" && appPath !== "/prevention") {
        void run("data", () =>
          withTimeout(
            qc.fetchQuery({ queryKey: ["dashboard", `${environment}:${kind}`], queryFn: () => ops.getDashboard(), staleTime: 10_000 }),
            12000,
          ),
        );
      }
    }
    return () => {
      alive = false;
    };
  }, [qc, startPath]);

  const pending = tasks.filter((t) => t.state === "pending");
  const failed = tasks.filter((t) => t.state === "failed");
  return { tasks, settled: pending.length === 0, pending, failed };
}

function initialTasks(path: string): BootTask[] {
  const t: BootTask[] = [{ id: "fonts", label: "Typography", state: "pending" }];
  if (appPathOf(path)) {
    t.push({ id: "modules", label: "Interface", state: "pending" });
    if (currentProvider().kind !== "disconnected" && appPathOf(path) !== "/prevention") t.push({ id: "data", label: "Dashboard data", state: "pending" });
  }
  return t;
}
