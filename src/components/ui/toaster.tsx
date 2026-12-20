import { AnimatePresence, motion } from "framer-motion";
import { AlertTriangle, CheckCircle2, Info, OctagonAlert, X } from "lucide-react";
import { useAppStore } from "../../stores/appStore";
import { cn } from "../../lib/utils";

const ICON = { info: Info, success: CheckCircle2, warning: AlertTriangle, critical: OctagonAlert } as const;
const COLOR = { info: "text-gold", success: "text-success", warning: "text-warning", critical: "text-critical" } as const;

export function Toaster() {
  const toasts = useAppStore((s) => s.toasts);
  const dismiss = useAppStore((s) => s.dismissToast);
  return (
    <div role="region" aria-label="Notifications" className="pointer-events-none fixed bottom-4 right-4 z-[95] flex w-[min(380px,calc(100vw-2rem))] flex-col gap-2">
      <AnimatePresence initial={false}>
        {toasts.map((t) => {
          const Icon = ICON[t.tone];
          return (
            <motion.div
              key={t.id}
              layout
              role="status"
              initial={{ opacity: 0, y: 16, scale: 0.97 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, x: 40 }}
              transition={{ duration: 0.28, ease: [0.22, 1, 0.36, 1] }}
              className="pointer-events-auto flex items-start gap-3 rounded-lg border border-gold/25 bg-charcoal p-4 shadow-card"
            >
              <Icon size={18} className={cn("mt-0.5 shrink-0", COLOR[t.tone])} />
              <div className="min-w-0 flex-1">
                <p className="text-[13.5px] font-medium text-ivory">{t.title}</p>
                {t.description && <p className="mt-0.5 text-[12.5px] leading-snug text-mute">{t.description}</p>}
              </div>
              <button aria-label="Dismiss notification" onClick={() => dismiss(t.id)} className="rounded p-1 text-mute hover:text-ivory">
                <X size={14} />
              </button>
            </motion.div>
          );
        })}
      </AnimatePresence>
    </div>
  );
}
