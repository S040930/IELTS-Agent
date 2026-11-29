import { useState } from "react";
import { useReducedMotion } from "./use-reduced-motion.js";

type Message = { text: string; error: boolean };

export function useToastPresence(error: string, toast: string) {
  const text = error || toast;
  const isError = Boolean(error);
  const reduce = useReducedMotion();
  const [last, setLast] = useState<Message>();
  if (text && (last?.text !== text || last.error !== isError)) setLast({ text, error: isError });
  if (!text && reduce && last) setLast(undefined);
  return {
    message: text ? { text, error: isError } : reduce ? undefined : last,
    leaving: !text && Boolean(last),
    finish: () => { if (!text) setLast(undefined); },
  };
}
