import { useAppStore } from "../stores/appStore";
import { resolveProvider } from "../services/ops";

/** Reactive provider kind. Query keys include this so cached demo data can never be shown as live. */
export function useProvider() {
  const environment = useAppStore((s) => s.environment);
  const dataMode = useAppStore((s) => s.dataMode);
  const kind = resolveProvider(environment, dataMode);
  return { environment, dataMode, kind, key: `${environment}:${kind}` };
}
