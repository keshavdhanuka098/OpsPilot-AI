import { AnimatePresence, MotionConfig, motion, useReducedMotion } from "framer-motion";
import { Suspense, useEffect } from "react";
import { Outlet, useLocation } from "react-router-dom";
import { useBoot } from "../../boot/BootContext";
import { useDashboard } from "../../hooks/queries";
import { useMediaQuery } from "../../hooks/useMedia";
import { ease } from "../../lib/motion";
import { useAppStore } from "../../stores/appStore";
import { HorizontalLogo } from "../../brand/Logo";
import { Sheet, SheetContent, SheetTitle } from "../ui/sheet";
import { TooltipProvider } from "../ui/tooltip";
import { Toaster } from "../ui/toaster";
import { Skeleton } from "../ui/skeleton";
import { BackendBanner } from "./BackendBanner";
import { NavList, Sidebar } from "./Sidebar";
import { TopNav } from "./TopNav";

function PageFallback() {
  return (
    <div className="space-y-4" aria-busy="true" aria-label="Loading page">
      <Skeleton className="h-10 w-72" />
      <Skeleton className="h-28" />
      <Skeleton className="h-80" />
    </div>
  );
}

export function AppLayout() {
  const location = useLocation();
  const reduce = useReducedMotion();
  const { holdEssential } = useBoot();
  const dash = useDashboard();
  const mobileOpen = useAppStore((s) => s.mobileNavOpen);
  const setMobile = useAppStore((s) => s.setMobileNav);
  const desktop = useMediaQuery("(min-width: 1024px)");

  // Hold the boot gate only for the very first fetch of essential data.
  useEffect(() => {
    if (!dash.isPending) return;
    return holdEssential();
  }, [dash.isPending, holdEssential]);

  useEffect(() => {
    if (desktop) setMobile(false);
  }, [desktop, setMobile]);

  useEffect(() => setMobile(false), [location.pathname, setMobile]);

  return (
    <MotionConfig reducedMotion="user">
    <TooltipProvider>
      <div className="flex h-screen overflow-hidden bg-obsidian">
        <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-[100] focus:rounded focus:bg-gold focus:px-3 focus:py-2 focus:text-obsidian">
          Skip to content
        </a>
        <Sidebar />
        <Sheet open={mobileOpen && !desktop} onOpenChange={setMobile}>
          <SheetContent side="left" width="max-w-[300px]" aria-describedby={undefined}>
            <SheetTitle className="sr-only">Navigation</SheetTitle>
            <div className="flex h-[72px] items-center border-b border-line px-6">
              <HorizontalLogo height={26} />
            </div>
            <div className="flex-1 overflow-y-auto py-5">
              <NavList collapsed={false} onNavigate={() => setMobile(false)} />
            </div>
          </SheetContent>
        </Sheet>
        <div className="flex min-w-0 flex-1 flex-col">
          <TopNav />
          <BackendBanner />
          <main id="main" className="relative min-h-0 flex-1 overflow-y-auto overflow-x-hidden">
            <div aria-hidden="true" className="animate-fade-in pointer-events-none absolute inset-x-0 top-0 h-80 bg-[radial-gradient(ellipse_60%_100%_at_50%_0%,rgba(201,169,110,0.06),transparent)]" />
            <AnimatePresence mode="wait" initial={false}>
              <motion.div
                key={location.pathname.split("/")[1]}
                initial={reduce ? false : { opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.3, ease }}
                className="relative mx-auto w-full max-w-[1680px] px-4 py-7 md:px-8 md:py-9"
              >
                <Suspense fallback={<PageFallback />}>
                  <Outlet />
                </Suspense>
              </motion.div>
            </AnimatePresence>
          </main>
        </div>
        <Toaster />
      </div>
    </TooltipProvider>
    </MotionConfig>
  );
}
