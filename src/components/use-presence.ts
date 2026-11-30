import { useEffect, useState } from "react";
import { motionDuration } from "../services/motion.js";
import { useReducedMotion } from "./use-reduced-motion.js";

/** Keep a component mounted long enough to play its exit animation. */
export function usePresence(open: boolean, token = "--motion-quick") {
  const reduce = useReducedMotion();
  const [mounted, setMounted] = useState(open);
  if (open && !mounted) setMounted(true);
  useEffect(() => {
    if (open || !mounted) return;
    if (reduce) {
      setMounted(false);
      return;
    }
    const timer = window.setTimeout(() => setMounted(false), motionDuration(token));
    return () => window.clearTimeout(timer);
  }, [open, mounted, reduce, token]);
  return { mounted, leaving: mounted && !open };
}
