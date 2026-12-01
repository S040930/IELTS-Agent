import { useLayoutEffect, useRef, useState } from "react";
import { t, useI18n } from "../i18n/index.js";
import { motionDuration } from "../services/motion.js";
import { useReducedMotion } from "./use-reduced-motion.js";

export type CompletedTask = { taskId: string; date: string; from: number };
type Feedback = { taskId?: string; nextTaskId?: string; progress?: { from: number; startedAt: number } };

function inViewport(element: Element | null | undefined) {
  if (!element) return false;
  const box = element.getBoundingClientRect();
  return box.width > 0 && box.height > 0 && box.bottom > 0 && box.top < innerHeight && box.right > 0 && box.left < innerWidth;
}

export function useCompletionFeedback(
  completion: CompletedTask | undefined,
  nextTaskId: string | undefined,
  pageMoving: boolean,
  onCompletion: (completion: CompletedTask) => void,
) {
  const root = useRef<HTMLDivElement>(null);
  const reduce = useReducedMotion();
  const [feedback, setFeedback] = useState<Feedback>();
  useLayoutEffect(() => {
    if (!completion || pageMoving) return;
    if (reduce) {
      onCompletion(completion);
      return;
    }

    let frame = 0;
    const start = () => {
      cancelAnimationFrame(frame);
      if (document.hidden) return;
      frame = requestAnimationFrame((startedAt) => {
        const taskRow = (id: string) => root.current?.querySelector(`[data-task-id="${CSS.escape(id)}"]`);
        const taskVisible = inViewport(taskRow(completion.taskId));
        const nextVisible = nextTaskId && inViewport(taskRow(nextTaskId)?.querySelector(".task-next-badge"));
        const progressVisible = inViewport(root.current?.querySelector(".hero-ring"));
        if (taskVisible || nextVisible || progressVisible) setFeedback({
          taskId: taskVisible ? completion.taskId : undefined,
          nextTaskId: nextVisible ? nextTaskId : undefined,
          progress: progressVisible ? { from: completion.from, startedAt } : undefined,
        });
        onCompletion(completion);
      });
    };
    start();
    document.addEventListener("visibilitychange", start);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener("visibilitychange", start);
    };
  }, [completion, nextTaskId, onCompletion, pageMoving, reduce]);

  useLayoutEffect(() => {
    if (!feedback) return;
    if (reduce) {
      setFeedback(undefined);
      return;
    }
    const timer = window.setTimeout(() => setFeedback(undefined), motionDuration("--motion-completion"));
    return () => window.clearTimeout(timer);
  }, [feedback, reduce]);

  return { root, feedback: reduce ? undefined : feedback, pendingProgress: reduce ? undefined : completion?.from };
}

export function HomeProgress({ complete, total, target, pending, animation }: {
  complete: number; total: number; target: number; pending?: number; animation?: Feedback["progress"];
}) {
  useI18n();
  const [frame, setFrame] = useState<{ startedAt: number; value: number }>();
  useLayoutEffect(() => {
    if (!animation || target <= animation.from) return;
    const duration = motionDuration("--motion-progress");
    const delay = motionDuration("--motion-progress-delay");
    const easing = getComputedStyle(document.documentElement).getPropertyValue("--ease-out").trim();
    const clock = new Animation(new KeyframeEffect(null, [], { duration, delay, easing, fill: "both" }));
    let id = requestAnimationFrame(function tick(now) {
      clock.currentTime = Math.max(0, now - animation.startedAt);
      const progress = clock.effect!.getComputedTiming().progress ?? 0;
      setFrame({ startedAt: animation.startedAt, value: animation.from + (target - animation.from) * progress });
      if (progress < 1) id = requestAnimationFrame(tick);
    });
    return () => cancelAnimationFrame(id);
  }, [animation, target]);

  const shown = animation && target > animation.from
    ? frame?.startedAt === animation.startedAt ? frame.value : animation.from
    : Math.min(pending ?? target, target);
  return <div className="hero-progress">
    <div className="hero-ring">
      <svg viewBox="0 0 96 96" aria-hidden="true">
        <circle className="hero-ring-track" cx="48" cy="48" r="41" />
        <circle className="hero-ring-value" cx="48" cy="48" r="41" pathLength={100}
          strokeDasharray="100" strokeDashoffset={100 - shown} strokeOpacity={shown > 0 ? 1 : 0} />
      </svg>
      <strong aria-hidden="true">{Math.round(shown)}%</strong>
    </div>
    <small>{t("common.doneOf", { done: complete, total })}</small>
  </div>;
}
