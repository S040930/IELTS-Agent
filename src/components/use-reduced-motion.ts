import { useSyncExternalStore } from "react";
import { reducedMotion } from "../services/motion.js";

function subscribe(change: () => void) {
  const media = window.matchMedia("(prefers-reduced-motion: reduce)");
  media.addEventListener("change", change);
  return () => media.removeEventListener("change", change);
}

export function useReducedMotion() {
  return useSyncExternalStore(subscribe, reducedMotion);
}
