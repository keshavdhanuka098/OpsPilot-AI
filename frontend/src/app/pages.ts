/**
 * Route → lazy module loaders. App.tsx builds its lazy components from these, and the boot loader
 * calls the same functions to warm the chunk for the page the visitor is actually opening.
 * (A dynamic import is cached by the module system, so preloading is free of duplicate fetches.)
 */
export const PAGE_LOADERS = {
  "/command-centre": () => import("../pages/CommandCentre"),
  "/incidents": () => import("../pages/Investigation"),
  "/dependencies": () => import("../pages/Dependencies"),
  "/recovery": () => import("../pages/Recovery"),
  "/prevention": () => import("../prevention/pages/PreventionRoutes"),
  "/agents": () => import("../pages/Agents"),
  "/memory": () => import("../pages/Memory"),
  "/reports": () => import("../pages/Reports"),
  "/settings": () => import("../pages/Settings"),
} as const;

export type AppPath = keyof typeof PAGE_LOADERS;

export function appPathOf(pathname: string): AppPath | null {
  const hit = (Object.keys(PAGE_LOADERS) as AppPath[]).find((p) => pathname === p || pathname.startsWith(p + "/"));
  return hit ?? null;
}
