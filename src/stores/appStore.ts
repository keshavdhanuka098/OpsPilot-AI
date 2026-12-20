import { create } from "zustand";
import { persist } from "zustand/middleware";
import type { EnvironmentId } from "../types";

export type DataMode = "auto" | "demo";
export type Toast = { id: number; title: string; description?: string; tone: "info" | "success" | "warning" | "critical" };

type AppState = {
  /** Never persisted: a reload always lands in Simulation so nobody lands in Production by accident. */
  environment: EnvironmentId;
  setEnvironment: (e: EnvironmentId) => void;

  sidebarCollapsed: boolean;
  toggleSidebar: () => void;
  mobileNavOpen: boolean;
  setMobileNav: (v: boolean) => void;

  /** auto = use the configured backend when there is one; demo = force the labelled demo provider. */
  dataMode: DataMode;
  setDataMode: (m: DataMode) => void;

  activeIncidentId: string | null;
  setActiveIncident: (id: string | null) => void;

  readNotifications: string[];
  markRead: (ids: string[]) => void;

  toasts: Toast[];
  toast: (t: Omit<Toast, "id">) => void;
  dismissToast: (id: number) => void;
};

let toastSeq = 0;

export const useAppStore = create<AppState>()(
  persist(
    (set) => ({
      environment: "simulation",
      setEnvironment: (environment) => set({ environment, activeIncidentId: null }),

      sidebarCollapsed: false,
      toggleSidebar: () => set((s) => ({ sidebarCollapsed: !s.sidebarCollapsed })),
      mobileNavOpen: false,
      setMobileNav: (mobileNavOpen) => set({ mobileNavOpen }),

      dataMode: "auto",
      setDataMode: (dataMode) => set({ dataMode, activeIncidentId: null }),

      activeIncidentId: null,
      setActiveIncident: (activeIncidentId) => set({ activeIncidentId }),

      readNotifications: [],
      markRead: (ids) => set((s) => ({ readNotifications: [...new Set([...s.readNotifications, ...ids])] })),

      toasts: [],
      toast: (t) => {
        const id = ++toastSeq;
        set((s) => ({ toasts: [...s.toasts.slice(-3), { ...t, id }] }));
        setTimeout(() => set((s) => ({ toasts: s.toasts.filter((x) => x.id !== id) })), 5200);
      },
      dismissToast: (id) => set((s) => ({ toasts: s.toasts.filter((x) => x.id !== id) })),
    }),
    {
      name: "opspilot-app",
      partialize: (s) => ({ sidebarCollapsed: s.sidebarCollapsed, dataMode: s.dataMode, readNotifications: s.readNotifications }),
    },
  ),
);
