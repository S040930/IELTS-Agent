import { flushSync } from "react-dom";

export type MotionOrigin = { x: number; y: number };
type TransitionStyle = "page" | "screen" | "theme";
type TransitionKind = "navigation" | "theme";

export function reducedMotion() {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

export function motionDuration(token: string) {
  const value = getComputedStyle(document.documentElement).getPropertyValue(token).trim();
  return Number.parseFloat(value) * (value.endsWith("ms") ? 1 : 1000);
}

export function buttonOrigin(event: { detail: number; clientX: number; clientY: number; currentTarget: HTMLElement }): MotionOrigin {
  if (event.detail > 0) return { x: event.clientX, y: event.clientY };
  const { left, top, width, height } = event.currentTarget.getBoundingClientRect();
  return { x: left + width / 2, y: top + height / 2 };
}

/** Stable, CSS-ident-safe name for sharing an element across a View Transition. */
export function sharedElementName(id: string) {
  return "activity-" + id.replace(/[^a-zA-Z0-9_-]/g, "-").slice(0, 80);
}

/** Name the clicked source element just before navigation; released automatically. */
export function shareElement(element: Element | null, name: string) {
  clearSharedElements();
  if (!(element instanceof HTMLElement)) return;
  element.dataset.sharedElement = "";
  element.style.setProperty("view-transition-name", name);
  window.setTimeout(() => releaseSharedElement(element), 600);
}

/** Remove any pending source/destination names before leaving a shared transition. */
export function clearSharedElements() {
  for (const element of document.querySelectorAll<HTMLElement>("[data-shared-element]")) releaseSharedElement(element);
}

function releaseSharedElement(element: HTMLElement) {
  element.style.removeProperty("view-transition-name");
  delete element.dataset.sharedElement;
}

export function createMotionController() {
  let active: {
    kind: TransitionKind;
    transition: ViewTransition;
    commit: (animated: boolean) => void;
    settled?: () => void;
  } | undefined;

  function clearStyles() {
    const root = document.documentElement;
    delete root.dataset.transition;
    for (const name of ["--reveal-x", "--reveal-y", "--reveal-radius"]) root.style.removeProperty(name);
  }

  function cancel(nextKind?: TransitionKind) {
    if (!active) return;
    const previous = active;
    active = undefined;
    previous.transition.skipTransition();
    clearStyles();
    // Themes and routes have independent outcomes even when they share the visual transition.
    if (nextKind && previous.kind !== nextKind) previous.commit(false);
    if (nextKind) previous.settled?.();
  }

  function run(kind: TransitionKind, style: TransitionStyle | undefined, update: (animated: boolean) => void | (() => void), settled?: () => void, origin?: MotionOrigin) {
    cancel(kind);
    if (!style || !document.startViewTransition || reducedMotion() || document.hidden) {
      update(false)?.();
      return;
    }

    const root = document.documentElement;
    root.dataset.transition = style;
    if (origin) {
      const { x, y } = origin;
      const radius = Math.hypot(Math.max(x, window.innerWidth - x), Math.max(y, window.innerHeight - y));
      root.style.setProperty("--reveal-x", `${x}px`);
      root.style.setProperty("--reveal-y", `${y}px`);
      root.style.setProperty("--reveal-radius", `${radius}px`);
    }
    let committed = false;
    const commit = (animated: boolean) => {
      if (committed) return;
      committed = true;
      flushSync(() => update(animated))?.();
    };

    let transition: ViewTransition;
    try {
      transition = document.startViewTransition(() => {
        if (active?.transition === transition) commit(true);
      });
    } catch {
      clearStyles();
      update(false)?.();
      return;
    }
    active = { kind, transition, commit, settled };
    const finish = () => {
      if (active?.transition !== transition) return;
      active = undefined;
      clearStyles();
      settled?.();
    };
    void transition.ready.catch(() => { /* The browser can skip the animation. */ });
    void transition.updateCallbackDone.catch((reason) => console.error("View transition update failed", reason));
    void transition.finished.then(finish, finish);
  }

  return { run, cancel };
}
