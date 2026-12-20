import { useReducedMotion } from "framer-motion";
import { useCallback, useEffect, useRef, useState } from "react";

/** Steps a reveal counter through propagation hops. null means "fully revealed". */
export function useHopPlayer(intervalMs = 800) {
  const reduce = useReducedMotion();
  const [hop, setHop] = useState<number | null>(null);
  const [running, setRunning] = useState(false);
  const timer = useRef<number>();
  const stop = useCallback(() => window.clearInterval(timer.current), []);
  useEffect(() => stop, [stop]);

  const play = useCallback((last: number) => {
    stop();
    if (reduce) { setHop(null); setRunning(false); return; }
    let h = -1;
    setHop(-1);
    setRunning(true);
    timer.current = window.setInterval(() => {
      h += 1;
      if (h > last) { stop(); setHop(null); setRunning(false); } else setHop(h);
    }, intervalMs);
  }, [intervalMs, reduce, stop]);

  const showAll = useCallback(() => { stop(); setHop(null); setRunning(false); }, [stop]);
  return { hop, running, play, showAll };
}
