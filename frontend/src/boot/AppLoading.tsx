import { motion } from "framer-motion";
import { Emblem } from "../brand/Logo";

/**
 * Shown when the brand loader has finished but essential backend data is still
 * unavailable. Not a second splash: it is an honest, indeterminate state.
 */
export function AppLoading() {
  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="app-loading"
      className="fixed inset-0 z-[90] flex flex-col items-center justify-center gap-8 bg-obsidian"
    >
      <Emblem size={64} />
      <div className="h-px w-56 overflow-hidden bg-line">
        <motion.span
          className="block h-full w-1/3 bg-gradient-to-r from-transparent via-gold to-transparent"
          animate={{ x: ["-100%", "320%"] }}
          transition={{ duration: 1.6, repeat: Infinity, ease: "easeInOut" }}
        />
      </div>
      <p className="font-mono text-[11px] uppercase tracking-label text-mute">
        Connecting to command centre data
      </p>
    </div>
  );
}
