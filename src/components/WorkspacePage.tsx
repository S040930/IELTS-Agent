import { useCallback, useEffect, useRef, useState } from "react";
import { t, useI18n } from "../i18n/index.js";
import { causeOptions, skillName } from "../i18n/labels.js";
import { prepareAudio, localAudioActivity, type PreparedAudio } from "../services/audio-cache.js";
import { api, errorMessage } from "../services/api.js";
import type { AnswerDraft, AttemptResult, BootstrapData, PublicActivity } from "../shared/domain.js";
import { Icon } from "./Icon.js";
import { usePresence } from "./use-presence.js";

export type Session = { activity: PublicActivity; draft: AnswerDraft; result?: AttemptResult };

type ExamViewSnapshot = {
  attemptId: string;
  currentQuestionId?: string;
  passageScrollTop: number;
  questionScrollTop: number;
  splitScrollTop: number;
  splitHeight: number;
  expandedPassage: boolean;
  audioSource: string;
  audioTime: number;
  audioPaused: boolean;
  audioVolume: number;
};

function captureExamView(root: HTMLElement | null, attemptId: string, currentQuestionId?: string): ExamViewSnapshot | null {
  if (!root) return null;
  const current = [...root.querySelectorAll<HTMLElement>("[data-question]")].find((node) => node.classList.contains("is-current") || node.closest(".exam-q")?.classList.contains("is-current"));
  const audio = root.querySelector<HTMLAudioElement>("[data-audio]");
  return {
    attemptId,
    currentQuestionId: currentQuestionId ?? current?.dataset.question,
    passageScrollTop: root.querySelector<HTMLElement>(".exam-passage-scroll")?.scrollTop ?? 0,
    questionScrollTop: root.querySelector<HTMLElement>(".exam-questions")?.scrollTop ?? 0,
    splitScrollTop: root.querySelector<HTMLElement>(".exam-split")?.scrollTop ?? 0,
    splitHeight: root.querySelector<HTMLElement>(".exam-split")?.getBoundingClientRect().height ?? 0,
    expandedPassage: Boolean(root.querySelector(".exam-split.is-expanded")),
    audioSource: audio?.currentSrc || audio?.src || "",
    audioTime: audio?.currentTime ?? 0,
    audioPaused: audio?.paused ?? true,
    audioVolume: audio?.volume ?? 1,
  };
}

function restoreExamView(root: HTMLElement, snapshot: ExamViewSnapshot): () => void {
  const split = root.querySelector<HTMLElement>(".exam-split");
  if (split && snapshot.splitHeight > 0) split.style.setProperty("--exam-result-split-height", `${snapshot.splitHeight}px`);
  root.querySelector<HTMLElement>(".exam-passage-scroll")?.scrollTo({ top: snapshot.passageScrollTop });
  root.querySelector<HTMLElement>(".exam-questions")?.scrollTo({ top: snapshot.questionScrollTop });
  split?.scrollTo({ top: snapshot.splitScrollTop });
  const expand = root.querySelector<HTMLButtonElement>("[data-expand-passage]");
  split?.classList.toggle("is-expanded", snapshot.expandedPassage);
  if (expand) {
    expand.classList.toggle("is-on", snapshot.expandedPassage);
    expand.setAttribute("aria-pressed", String(snapshot.expandedPassage));
    expand.setAttribute("aria-label", snapshot.expandedPassage ? "Collapse passage" : "Expand passage");
  }
  for (const node of root.querySelectorAll(".is-current")) node.classList.remove("is-current");
  if (snapshot.currentQuestionId) {
    const question = [...root.querySelectorAll<HTMLElement>("[data-question]")].find((node) => node.dataset.question === snapshot.currentQuestionId);
    question?.closest(".exam-q")?.classList.add("is-current");
    question?.classList.add("is-current");
    [...root.querySelectorAll<HTMLButtonElement>(".exam-cell[data-cell]")].find((node) => node.dataset.cell === snapshot.currentQuestionId)?.classList.add("is-current");
  }
  const audio = root.querySelector<HTMLAudioElement>("[data-audio]");
  if (!audio) return () => undefined;
  if (snapshot.audioSource && audio.src !== snapshot.audioSource) audio.src = snapshot.audioSource;
  audio.volume = snapshot.audioVolume;
  for (const tab of root.querySelectorAll<HTMLButtonElement>("[data-audio-tab]")) {
    const source = tab.dataset.audioSrc ? new URL(tab.dataset.audioSrc, document.baseURI).href : "";
    const active = source === (snapshot.audioSource || audio.src);
    tab.classList.toggle("is-active", active);
    tab.setAttribute("aria-selected", String(active));
  }
  let cancelled = false;
  const restorePlayback = () => {
    if (cancelled) return;
    try { audio.currentTime = snapshot.audioTime; } catch { /* wait for usable media metadata */ }
    if (snapshot.audioPaused) audio.pause();
    else void audio.play().catch(() => undefined);
  };
  if (audio.readyState >= 1) restorePlayback();
  else audio.addEventListener("loadedmetadata", restorePlayback, { once: true });
  return () => {
    cancelled = true;
    audio.removeEventListener("loadedmetadata", restorePlayback);
  };
}

export function WorkspacePage({ activeAttemptKey, session, plugin, skillLabels, busy, submitting, error, onBack, onAnswer, onQuestion, onSubmit, onCoach, onCause, onAudioInterrupted, exitPromptToken }: {
  activeAttemptKey: string; session: Session; plugin?: BootstrapData["plugins"][number]; skillLabels: Record<string, string>; busy: boolean; submitting: boolean; error: string; onBack: () => void; onAnswer: (answers: Record<string, string>) => void;
  onQuestion: (id: string) => void; onSubmit: (answers: Record<string, string>, questionTimeSeconds: Record<string, number>) => Promise<boolean>;
  onCoach: () => void; onCause: (qid: string, tag: string, cause: string) => Promise<boolean>; onAudioInterrupted: (reason: string) => void; exitPromptToken: number;
}) {
  const { locale } = useI18n();
  const host = useRef<HTMLDivElement>(null);
  const callbacks = useRef({ onAnswer, onQuestion, onSubmit });
  callbacks.current = { onAnswer, onQuestion, onSubmit };
  const { activity, draft, result } = session;
  const answerKey = JSON.stringify(draft.answers);
  const timerState = useRef({ attemptId: draft.attemptId, seconds: { ...(draft.questionTimeSeconds ?? {}) } });
  if (timerState.current.attemptId !== draft.attemptId) timerState.current = { attemptId: draft.attemptId, seconds: { ...(draft.questionTimeSeconds ?? {}) } };
  const latestAnswers = useRef(draft.answers);
  latestAnswers.current = draft.answers;
  const saveQueue = useRef<Promise<unknown>>(Promise.resolve());
  const abandoningAttempt = useRef(false);
  const revisionRef = useRef(draft.saveRevision ?? 0);
  useEffect(() => { revisionRef.current = draft.saveRevision ?? 0; }, [draft.attemptId]);
  const nextRevision = useCallback(() => {
    revisionRef.current = Math.max(revisionRef.current + 1, Date.now());
    return revisionRef.current;
  }, []);
  const activeQuestion = useRef<string | undefined>(undefined);
  const submittedView = useRef<ExamViewSnapshot | null>(null);
  const resultRef = useRef(result);
  resultRef.current = result;
  const enqueueDraftSave = useCallback((keepalive = false) => {
    if (abandoningAttempt.current) return Promise.resolve();
    const attemptId = timerState.current.attemptId;
    const answers = { ...latestAnswers.current };
    const seconds = { ...timerState.current.seconds };
    const revision = nextRevision();
    const request = saveQueue.current.catch(() => undefined).then(() => api.saveDraft(attemptId, answers, seconds, revision, keepalive));
    saveQueue.current = request.then(() => undefined, () => undefined);
    return request;
  }, [nextRevision]);
  const flushDraftOnExit = useCallback(() => {
    if (abandoningAttempt.current || resultRef.current) return;
    const attemptId = timerState.current.attemptId;
    const answers = { ...latestAnswers.current };
    const seconds = { ...timerState.current.seconds };
    void api.saveDraft(attemptId, answers, seconds, nextRevision(), true).catch((reason) => console.error("Final draft save failed", reason));
  }, [nextRevision]);
  const submitInFlight = useRef(false);
  const autoSubmit = useRef({ attemptId: draft.attemptId, started: false });
  const [timeoutState, setTimeoutState] = useState<"idle" | "submitting" | "failed">("idle");
  const [mountError, setMountError] = useState("");
  const [materialLoading, setMaterialLoading] = useState(false);
  const [mountVersion, setMountVersion] = useState(0);
  const [saveError, setSaveError] = useState("");
  const [saving, setSaving] = useState(false);
  const [exitOpen, setExitOpen] = useState(false);
  const [exitPending, setExitPending] = useState(false);
  const [exitError, setExitError] = useState("");
  const cancelExit = useCallback(() => {
    if (abandoningAttempt.current) return;
    setExitOpen(false);
    setExitError("");
  }, []);
  /* App 层拦截后退时发出新的退出确认，同一次确认不会传给下次练习。 */
  const lastExitPrompt = useRef(exitPromptToken);
  useEffect(() => {
    if (lastExitPrompt.current === exitPromptToken) return;
    lastExitPrompt.current = exitPromptToken;
    if (!resultRef.current) setExitOpen(true);
  }, [exitPromptToken]);
  const [noticeVisible, setNoticeVisible] = useState(true);
  useEffect(() => {
    setNoticeVisible(true);
    if (!draft.interruption || result) return;
    const timer = window.setTimeout(() => setNoticeVisible(false), 3500);
    return () => window.clearTimeout(timer);
  }, [draft.attemptId, draft.interruption, result]);
  const interruptionPresence = usePresence(Boolean(draft.interruption) && !result && noticeVisible, "--motion-base");
  const mock = draft.mode === "mock";
  const clockStorageKey = "ielts-exam-clock-" + draft.attemptId;
  const [clockStart, setClockStart] = useState(() => {
    try { return window.localStorage.getItem("ielts-exam-clock-" + draft.attemptId) ?? draft.startedAt; } catch { return draft.startedAt; }
  });
  useEffect(() => {
    let stored: string | null = null;
    try { stored = window.localStorage.getItem("ielts-exam-clock-" + draft.attemptId); } catch { /* storage unavailable */ }
    setClockStart(stored ?? draft.startedAt);
  }, [draft.attemptId, draft.startedAt]);
  const clock = useExamClock(mock ? draft.startedAt : clockStart, activity.minutes, mock, Boolean(result), draft.deadlineAt);
  useEffect(() => {
    const root = host.current;
    if (!root) return;
    root.inert = !result && (busy || (mock && clock.expired));
    if (mock && clock.expired) root.querySelector<HTMLDialogElement>("[data-submit-dialog]")?.close();
  }, [busy, clock.expired, mock, result]);
  const submitAttempt = useCallback(async (answers: Record<string, string>, questionTimeSeconds: Record<string, number>) => {
    if (resultRef.current || submitInFlight.current) return false;
    submitInFlight.current = true;
    try {
      if (activity.pluginId === "reading" || activity.pluginId === "listening") {
        submittedView.current = captureExamView(host.current, draft.attemptId, activeQuestion.current);
        if (draft.mode === "mock" && submittedView.current) submittedView.current.audioPaused = true;
      }
      await saveQueue.current.catch(() => undefined);
      const accepted = await callbacks.current.onSubmit(answers, questionTimeSeconds);
      return accepted !== false;
    } finally {
      submitInFlight.current = false;
    }
  }, [activity.pluginId, draft.attemptId]);
  const retryTimeoutSubmit = useCallback(() => {
    if (resultRef.current) return;
    setTimeoutState("submitting");
    void submitAttempt({ ...latestAnswers.current }, { ...timerState.current.seconds })
      .then((accepted) => setTimeoutState(accepted ? "idle" : "failed"))
      .catch(() => setTimeoutState("failed"));
  }, [submitAttempt]);
  useEffect(() => {
    autoSubmit.current = { attemptId: draft.attemptId, started: false };
    setTimeoutState("idle");
  }, [draft.attemptId]);
  useEffect(() => {
    if (result) setExitOpen(false);
  }, [result]);
  useEffect(() => {
    if (!mock || !clock.expired || result || busy || autoSubmit.current.started) return;
    autoSubmit.current.started = true;
    setExitOpen(false);
    setTimeoutState("submitting");
    void submitAttempt({ ...latestAnswers.current }, { ...timerState.current.seconds })
      .then((accepted) => setTimeoutState(accepted ? "idle" : "failed"))
      .catch(() => setTimeoutState("failed"));
  }, [busy, clock.expired, mock, result, submitAttempt]);
  useEffect(() => {
    if (!plugin || !host.current) return;
    let cleanup: void | (() => void);
    let disposed = false;
    const controller = new AbortController();
    let prepared: PreparedAudio | undefined;
    let restoreFrame = 0;
    let restoreFrameNext = 0;
    let cleanupViewRestore: (() => void) | undefined;
    setMountError("");
    setMaterialLoading(true);
    void (async () => {
      prepared = await prepareAudio(activity, controller.signal);
      if (disposed) { prepared.release(); return; }
      const module = await import(/* @vite-ignore */ plugin.browserUrl) as { mountPractice?: (root: HTMLElement, state: Record<string, unknown>) => void | (() => void) };
      if (disposed || !host.current) return;
      if (typeof module.mountPractice !== "function") throw new Error("Invalid practice entry");
      cleanup = module.mountPractice(host.current, { activity: localAudioActivity(activity, prepared), draft, result, skillLabels, now: api.serverNow,
        onAnswer: (answers: Record<string, string>) => {
          callbacks.current.onAnswer(answers);
        },
        onCurrentQuestion: (id: string) => { activeQuestion.current = id; callbacks.current.onQuestion(id); },
        onAudioInterrupted: (reason: string) => { if (draft.mode === "mock") setSessionInterrupted(reason); },
        onSubmit: async (answers: Record<string, string>) => {
          await submitAttempt(answers, { ...timerState.current.seconds });
        },
      });
      const snapshot = result ? submittedView.current : null;
      if (snapshot?.attemptId === draft.attemptId && (activity.pluginId === "reading" || activity.pluginId === "listening")) {
        restoreFrame = window.requestAnimationFrame(() => {
          restoreFrameNext = window.requestAnimationFrame(() => {
            if (disposed || !host.current || submittedView.current !== snapshot) return;
            cleanupViewRestore = restoreExamView(host.current, snapshot);
            if (snapshot.currentQuestionId) callbacks.current.onQuestion(snapshot.currentQuestionId);
            submittedView.current = null;
          });
        });
      }
    })().catch((reason: unknown) => { if (!disposed) setMountError(errorMessage(reason)); })
      .finally(() => { if (!disposed) setMaterialLoading(false); });
    return () => { disposed = true; controller.abort(); window.cancelAnimationFrame(restoreFrame); window.cancelAnimationFrame(restoreFrameNext); cleanupViewRestore?.(); cleanup?.(); prepared?.release(); };
  }, [activity.id, plugin?.browserUrl, draft.attemptId, result?.submittedAt, mountVersion]);

  useEffect(() => {
    if (result) return;
    const root = host.current;
    if (!root) return;
    let dirtySeconds = 0;
    let savingTimes = false;
    let remainder = 0;
    let lastTick = performance.now();
    let wasVisible = document.visibilityState === "visible";
    const observed = new Set<Element>();
    const visibleRatios = new Map<Element, number>();
    const saveTimes = () => {
      if (savingTimes || dirtySeconds <= 0 || resultRef.current || abandoningAttempt.current) return false;
      savingTimes = true;
      const savedSeconds = dirtySeconds;
      setSaving(true);
      void enqueueDraftSave()
        .then(() => { dirtySeconds = Math.max(0, dirtySeconds - savedSeconds); setSaving(false); setSaveError(""); })
        .catch((reason) => { setSaving(false); setSaveError("Could not save question timing: " + errorMessage(reason)); })
        .finally(() => { savingTimes = false; });
      return true;
    };
    const sampleTime = (now: number, visible = document.visibilityState === "visible") => {
      const elapsed = Math.max(0, (now - lastTick) / 1000);
      lastTick = now;
      if (abandoningAttempt.current) { remainder = 0; return; }
      const id = activeQuestion.current;
      if (!visible || !id || resultRef.current) { remainder = 0; return; }
      remainder += elapsed;
      const seconds = Math.floor(remainder);
      if (!seconds) return;
      remainder -= seconds;
      timerState.current.seconds[id] = (timerState.current.seconds[id] ?? 0) + seconds;
      dirtySeconds += seconds;
      if (dirtySeconds >= 5) saveTimes();
    };
    const saveOnExit = () => {
      if (resultRef.current || abandoningAttempt.current) return;
      flushDraftOnExit();
    };
    const intersection = typeof IntersectionObserver === "undefined" ? undefined : new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting && entry.intersectionRatio >= 0.15) visibleRatios.set(entry.target, entry.intersectionRatio);
        else visibleRatios.delete(entry.target);
      }
      const visible = [...visibleRatios.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] as HTMLElement | undefined;
      activeQuestion.current = visible?.dataset.question;
    }, { threshold: [0, 0.15, 0.35, 0.6, 0.85] });
    const observeQuestions = () => {
      for (const element of root.querySelectorAll("[data-question]")) {
        if (!observed.has(element)) { observed.add(element); intersection?.observe(element); }
      }
    };
    observeQuestions();
    const mutation = new MutationObserver(observeQuestions);
    mutation.observe(root, { childList: true, subtree: true });
    const interval = window.setInterval(() => sampleTime(performance.now()), 500);
    const onVisibility = () => {
      sampleTime(performance.now(), wasVisible);
      wasVisible = document.visibilityState === "visible";
      if (!wasVisible) saveOnExit();
    };
    const onPageHide = () => { sampleTime(performance.now(), wasVisible); saveOnExit(); };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", onPageHide);
    return () => {
      if (!resultRef.current && !abandoningAttempt.current) { sampleTime(performance.now(), wasVisible); saveOnExit(); }
      window.clearInterval(interval);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", onPageHide);
      mutation.disconnect();
      intersection?.disconnect();
    };
  }, [draft.attemptId, result?.submittedAt, enqueueDraftSave, flushDraftOnExit]);

  useEffect(() => {
    if (result || !Object.keys(draft.answers).length) return;
    const timer = window.setTimeout(() => {
      setSaving(true);
      void enqueueDraftSave()
        .then(() => { setSaving(false); setSaveError(""); })
        .catch((reason) => { setSaving(false); setSaveError("Autosave failed: " + errorMessage(reason)); });
    }, 400);
    return () => window.clearTimeout(timer);
  }, [answerKey, draft.attemptId, result, enqueueDraftSave]);

  useEffect(() => {
    if (result) return;
    const interrupt = () => api.markInterrupted(draft.attemptId, t("workspace.interruptReason"));
    window.addEventListener("beforeunload", interrupt);
    return () => window.removeEventListener("beforeunload", interrupt);
  }, [draft.attemptId, result]);

  function setSessionInterrupted(reason: string) {
    api.markInterrupted(draft.attemptId, reason);
    onAudioInterrupted(reason);
  }
  function resetClock() {
    if (!window.confirm("Reset the timer? This will restart the clock without changing your answers.")) return;
    const now = new Date().toISOString();
    try { window.localStorage.setItem(clockStorageKey, now); } catch { /* storage unavailable */ }
    setClockStart(now);
  }
  function requestExit() {
    if (result) { onBack(); return; }
    setExitOpen(true);
  }
  async function discardAttempt() {
    if (abandoningAttempt.current) return;
    abandoningAttempt.current = true;
    setExitError("");
    setExitPending(true);
    try {
      // The store only accepts draft saves while the attempt is in progress.
      await api.abandonAttempt(draft.attemptId);
      try {
        window.localStorage.removeItem(activeAttemptKey);
        window.localStorage.removeItem(clockStorageKey);
        window.localStorage.removeItem("ielts-exam-flags-" + draft.attemptId);
        window.localStorage.removeItem("ielts-exam-part-" + draft.attemptId);
        window.localStorage.removeItem("ielts-exam-annotations-v1:" + draft.attemptId);
      } catch { /* storage unavailable */ }
      setExitOpen(false);
      onBack();
    } catch (reason) {
      abandoningAttempt.current = false;
      setExitError("Could not exit this attempt: " + errorMessage(reason));
    } finally {
      setExitPending(false);
    }
  }
  function triggerPracticeControl(selector: string) {
    host.current?.querySelector<HTMLButtonElement>(selector)?.click();
  }
  const inlineFeedback = Boolean(result && (activity.pluginId === "reading" || activity.pluginId === "listening"));
  const showStudyTools = !result || inlineFeedback;

  useEffect(() => {
    if (!exitOpen) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") cancelExit(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [cancelExit, exitOpen]);

  return <div className="page-content workspace-content exam-mode">
    <header className="exam-bar">
      <div className="exam-bar-left">
        <div className="exam-section-nav" role="group" aria-label="Test section"><strong className="exam-test-brand">IELTS</strong><span className="exam-section-option is-active" aria-current="page">{activity.pluginId === "reading" ? "Academic Reading" : "Listening"}</span></div>
        <span className="exam-bar-title" title={activity.title}>{mock ? "Computer mock test · Combination paper" : draft.mode === "review" ? "Review practice" : "Computer practice"}</span>
      </div>
      <div className="exam-bar-right">
        {!result && <span className="exam-save-pill" data-state={saving ? "saving" : saveError ? "error" : "saved"}>{saving ? "Saving…" : saveError ? "Not saved" : "Saved"}</span>}
        <span className={"exam-clock" + (!result && clock.expired ? " is-expired" : !result && clock.urgent ? " is-urgent" : "")} role="timer" aria-live={!result && (clock.urgent || clock.expired) ? "polite" : "off"} aria-label={result ? "Test submitted" : mock ? "Time remaining" : "Time elapsed"}>{result ? "Submitted" : clock.label}</span>
        <details className="exam-tools-menu">
          <summary aria-label="Test tools"><Icon name="menu" size={23} /><span>Tools</span></summary>
          <div className="exam-tools-popover" role="menu">
            <details className="exam-help"><summary>Help</summary><p>Use the question numbers to move through the test. Select text to highlight it or add a note. Select a flag to mark a question for review. Select the tick button to review and submit your answers.</p></details>
            {activity.pluginId === "listening" && result && <button type="button" role="menuitem" onClick={(event) => { event.currentTarget.closest("details")?.removeAttribute("open"); triggerPracticeControl("[data-transcript-toggle]"); }}>Transcript</button>}
            {showStudyTools && <>
              <button type="button" role="menuitem" onClick={(event) => { event.currentTarget.closest("details")?.removeAttribute("open"); triggerPracticeControl("[data-notes-toggle]"); }}>Notes</button>
              <button type="button" role="menuitem" onClick={(event) => { event.currentTarget.closest("details")?.removeAttribute("open"); triggerPracticeControl("[data-font-toggle]"); }}>Text size</button>
              {(!mock || result) && <button type="button" role="menuitem" onClick={(event) => { event.currentTarget.closest("details")?.removeAttribute("open"); onCoach(); }}>AI tutor</button>}
              {!result && !mock && <button type="button" role="menuitem" onClick={(event) => { event.currentTarget.closest("details")?.removeAttribute("open"); resetClock(); }}>Reset timer</button>}
            </>}
            <button type="button" role="menuitem" onClick={(event) => { event.currentTarget.closest("details")?.removeAttribute("open"); requestExit(); }}>Exit test</button>
          </div>
        </details>
      </div>
    </header>
    {draft.interruption && interruptionPresence.mounted && <div className={"notice" + (interruptionPresence.leaving ? " is-leaving" : "")}><Icon name="time" />A previous session was interrupted. Your answer draft has been restored.</div>}
    {error && <div className="notice error"><Icon name="close" />{error}</div>}
    {materialLoading && <div className="notice" role="status">{t("audio.restoring")}</div>}
    {(mountError || !plugin) && <div className="notice error"><Icon name="close" />{mountError || "This practice could not be opened. Please try again later."} <button type="button" onClick={() => setMountVersion(value => value + 1)}>{t("audio.retry")}</button></div>}
    {saveError && <div className="notice error"><Icon name="close" />{saveError}</div>}
    <div className="practice-host" ref={host} />
    {timeoutState !== "idle" && !result && <div className="exam-exit-overlay" role="presentation">
      <div className="exam-exit-dialog" role="dialog" aria-modal="true" aria-label={timeoutState === "submitting" ? "Time expired" : "Automatic submission failed"}>
        <h2>{timeoutState === "submitting" ? "Time expired" : "Automatic submission failed"}</h2>
        <p>{timeoutState === "submitting" ? "Your test time has ended. Your answers are being saved and submitted…" : "Your answers were not submitted automatically and remain saved as a draft. Select Retry to submit them."}</p>
        {timeoutState === "failed" && error && <p className="exam-exit-detail" lang={locale === "zh" ? "zh-CN" : "en"}>{error}</p>}
        {timeoutState === "failed" && <div className="exam-exit-actions"><button type="button" className="button button-primary" onClick={retryTimeoutSubmit}>Retry submission</button></div>}
      </div>
    </div>}
    {submitting && !result && timeoutState === "idle" && <div className="exam-exit-overlay" role="presentation">
      <div className="exam-exit-dialog" role="dialog" aria-modal="true" aria-label="Submitting answers">
        <h2>Submitting your answers…</h2>
        <p>Your answers are being saved and submitted. Please wait.</p>
      </div>
    </div>}
    {result && <ResultCauses session={session} onCause={onCause} onBack={onBack} busy={busy} saving={saving} skillLabels={skillLabels} />}
    {exitOpen && <div className="exam-exit-overlay" role="presentation" onClick={cancelExit}>
      <div className="exam-exit-dialog" role="dialog" aria-modal="true" aria-busy={exitPending} aria-label={mock ? "Exit test" : "Exit practice"} onClick={(event) => event.stopPropagation()}>
        <h2>{mock ? "Exit test?" : "Exit practice?"}</h2>
        <p>Leaving now will discard this attempt’s answers and timer. You can continue the test or exit this attempt.</p>
        {exitPending && <p className="exam-exit-detail" role="status">Waiting for the server to confirm the exit…</p>}
        {exitError && <p className="exam-exit-detail" role="alert">{exitError}</p>}
        <div className="exam-exit-actions">
          <button type="button" className="button button-primary" autoFocus disabled={exitPending} onClick={cancelExit}>Continue test</button>
          <button type="button" className="button button-soft exam-exit-discard" disabled={exitPending} onClick={() => void discardAttempt()}>{exitPending ? "Exiting…" : exitError ? "Retry exit" : "Exit and discard"}</button>
        </div>
      </div>
    </div>}
  </div>;
}
function ResultCauses({ session, onCause, onBack, busy, saving, skillLabels }: { session: Session; onCause: (qid: string, tag: string, cause: string) => Promise<boolean>; onBack: () => void; busy: boolean; saving: boolean; skillLabels: Record<string, string> }) {
  const result = session.result!;
  const wrong = result.responses.filter((item) => !item.correct);
  return <section className="exam-causes cause-review"><h3>{t("causes.title")}</h3><p className="review-intro">{t("causes.intro")}</p>
    {wrong.map((response, index) => { const question = session.activity.questions.find((item) => item.id === response.questionId); return question ? <CausePicker key={question.id} response={response} question={question} index={index + 1} skillLabels={skillLabels} onConfirm={(tag, cause) => onCause(question.id, tag, cause)} /> : null; })}
    {!wrong.length && <div className="empty-callout"><Icon name="circle-check" /><div className="empty-callout-copy"><strong>{t("causes.allCorrect")}</strong><p>{result.responses.some((item) => !item.independent) ? t("causes.hintedNote") : t("causes.independentNote")}</p></div></div>}
    <button className="button button-outline button-small" onClick={onBack}>{t("causes.back")} <Icon name="arrow" size={14} /></button><span className="autosave-label">{busy ? t("causes.submitting") : saving ? t("causes.saving") : result.sample ? t("causes.savedDemo") : t("causes.saved")}</span>
  </section>;
}

function useExamClock(startedAt: string, minutes: number, countdown: boolean, stopped: boolean, deadlineAt?: string) {
  const [now, setNow] = useState(() => countdown ? api.serverNow() : Date.now());
  useEffect(() => { if (stopped) return; const tick = () => setNow(countdown ? api.serverNow() : Date.now()); tick(); const timer = window.setInterval(tick, 1000); return () => window.clearInterval(timer); }, [countdown, stopped]);
  const elapsed = Math.max(0, Math.floor((now - new Date(startedAt).getTime()) / 1000));
  const format = (seconds: number) => seconds >= 3600
    ? `${Math.floor(seconds / 3600)}:${String(Math.floor((seconds % 3600) / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`
    : `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
  if (!countdown) return { label: format(elapsed), urgent: false, expired: false };
  const remaining = Math.max(0, Math.ceil(((deadlineAt ? Date.parse(deadlineAt) : Date.parse(startedAt) + minutes * 60_000) - now) / 1000));
  const expired = remaining === 0;
  return { label: expired ? "Time expired" : format(remaining), expired, urgent: !expired && remaining <= 300 };
}
function CausePicker({ response, question, index, skillLabels, onConfirm }: { response: AttemptResult["responses"][number]; question: PublicActivity["questions"][number]; index: number; skillLabels: Record<string, string>; onConfirm: (tag: string, cause: string) => Promise<boolean> }) {
  const [tag, setTag] = useState(question.skillTags[0] ?? "");
  const [cause, setCause] = useState("");
  const [saved, setSaved] = useState(false);
  const [saving, setSaving] = useState(false);
  return <article className="cause-row"><div><strong>{t("causes.question", { number: index, prompt: question.prompt })}</strong><p>{t("causes.yourAnswer", { answer: response.selected || t("causes.unanswered"), correct: response.correctAnswer })}</p><p className="cause-evidence">{t("causes.evidence", { evidence: response.evidence })}</p></div><div className="cause-fields">
    <label className="field"><span>{t("causes.skill")}</span><select className="input" value={tag} onChange={(event) => setTag(event.target.value)}>{question.skillTags.map((item) => <option key={item} value={item}>{skillName(skillLabels, item)}</option>)}</select></label>
    <label className="field"><span>{t("causes.whereWentWrong")}</span><select className="input" value={cause} onChange={(event) => { setCause(event.target.value); setSaved(false); }}><option value="">{t("causes.choose")}</option>{causeOptions.map((item) => <option key={item.value} value={item.value}>{t(item.key)}</option>)}</select></label>
    <button className="button button-soft button-small" disabled={!cause || saved || saving} onClick={() => { setSaving(true); void onConfirm(tag, cause).then((ok) => { setSaving(false); if (ok) setSaved(true); }); }}>{saved ? t("causes.noted") : saving ? t("causes.savingButton") : t("causes.confirm")}</button>
  </div></article>;
}
