import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { useEffect, useState } from "react";
import { Route, Routes, useLocation } from "react-router-dom";
import { AppLoading } from "./boot/AppLoading";
import { BootProvider, useBoot } from "./boot/BootContext";
import { LoadingScreen } from "./boot/LoadingScreen";
import { ease } from "./lib/motion";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { lazy } from "react";
import { Navigate } from "react-router-dom";
import { AppLayout } from "./components/app/AppLayout";
import { PAGE_LOADERS } from "./app/pages";
import { Landing } from "./pages/Landing";

const lazyNamed = <T extends string>(load: () => Promise<Record<T, React.ComponentType>>, name: T) =>
  lazy(async () => ({ default: (await load())[name] }));
const CommandCentre = lazyNamed(PAGE_LOADERS["/command-centre"], "CommandCentre");
const Investigation = lazyNamed(PAGE_LOADERS["/incidents"], "Investigation");
const Dependencies = lazyNamed(PAGE_LOADERS["/dependencies"], "Dependencies");
const Recovery = lazyNamed(PAGE_LOADERS["/recovery"], "Recovery");
const Agents = lazyNamed(PAGE_LOADERS["/agents"], "Agents");
const Memory = lazyNamed(PAGE_LOADERS["/memory"], "Memory");
const Reports = lazyNamed(PAGE_LOADERS["/reports"], "Reports");
const Settings = lazyNamed(PAGE_LOADERS["/settings"], "Settings");

// Prevention Mode (and its engine) load only when visited.
const PreventionRoutes = lazy(PAGE_LOADERS["/prevention"]);

const queryClient = new QueryClient({ defaultOptions: { queries: { staleTime: 1000, refetchOnWindowFocus: false } } });

const APP_PREFIXES = ["command-centre", "incidents", "dependencies", "recovery", "prevention", "agents", "memory", "reports", "settings"];

function ScrollToTop() {
  const { pathname, hash } = useLocation();
  useEffect(() => {
    if (!hash) window.scrollTo(0, 0);
  }, [pathname, hash]);
  return null;
}

function AnimatedRoutes() {
  const location = useLocation();
  const reduce = useReducedMotion();
  return (
    <AnimatePresence mode="wait" initial={false}>
      <motion.div
        key={APP_PREFIXES.includes(location.pathname.split("/")[1] ?? "") ? "app" : location.pathname}
        initial={reduce ? false : { opacity: 0, y: 14 }}
        animate={{ opacity: 1, y: 0 }}
        exit={reduce ? { opacity: 0 } : { opacity: 0, y: -10 }}
        transition={{ duration: 0.5, ease }}
      >
        <Routes location={location}>
          <Route path="/" element={<Landing />} />
          <Route element={<AppLayout />}>
            <Route path="/command-centre" element={<CommandCentre />} />
            <Route path="/incidents" element={<Investigation />} />
            <Route path="/incidents/:id" element={<Investigation />} />
            <Route path="/dependencies" element={<Dependencies />} />
            <Route path="/recovery" element={<Recovery />} />
            <Route path="/prevention/*" element={<PreventionRoutes />} />
            <Route path="/agents" element={<Agents />} />
            <Route path="/memory" element={<Memory />} />
            <Route path="/reports" element={<Reports />} />
            <Route path="/settings" element={<Settings />} />
          </Route>
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </motion.div>
    </AnimatePresence>
  );
}

function Shell() {
  const { loaderDone, essentialReady, completeLoader } = useBoot();
  // The loader stays mounted through its own fade-out; it never reappears after that.
  const [loaderVisible, setLoaderVisible] = useState(!loaderDone);

  return (
    <>
      {loaderDone && (
        <>
          <ScrollToTop />
          <AnimatedRoutes />
        </>
      )}
      {/* Seven seconds passed but essential data is still missing: proper loading state. */}
      {loaderDone && !essentialReady && <AppLoading />}
      {loaderVisible && <LoadingScreen onHandoff={completeLoader} onExited={() => setLoaderVisible(false)} />}
    </>
  );
}

export default function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <BootProvider>
        <Shell />
      </BootProvider>
    </QueryClientProvider>
  );
}
