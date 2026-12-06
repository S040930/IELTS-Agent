import { MemoryPanel } from "./components/MemoryPanel.js";
import { lazy, Suspense, useCallback, useEffect, useMemo, useReducer, useRef, useState, type CSSProperties, type FormEvent, type ReactNode } from "react";
import { localeTag, t, useI18n } from "./i18n/index.js";
import { causeLabel, confidenceLabel, descriptionDetails, difficultyLabel, kindLabel, modeLabel, questionKindLabel, sectionLabel, skillName, taskReason } from "./i18n/labels.js";
import type { MessageKey } from "./i18n/types.js";
import type { Account } from "./shared/accounts.js";
import { activitySummary, type ActivityMode, type AnswerDraft, type AttemptResult, type BootstrapData, type PlanTask, type PublicActivity, type Section } from "./shared/domain.js";
import { coachMessageId, type CoachQuestion } from "./shared/coach.js";
import { api, ApiError, errorMessage, setRequestAccount, setUnauthorizedHandler } from "./services/api.js";
import { startPlanPolling } from "./services/plan-polling.js";
import { goalFormReducer, type GoalForm } from "./services/goal-form.js";
import { applyTheme, darkThemeQuery, isDarkTheme, readThemeMode, themeKey, type ThemeMode } from "./services/theme.js";
import { Icon, type IconName } from "./components/Icon.js";
import { WorkspacePage, type Session } from "./components/WorkspacePage.js";
import { LoginView } from "./components/LoginView.js";
import { AccountAvatar, AccountPanel } from "./components/AccountPanel.js";
import { UsagePanel } from "./components/UsagePanel.js";
import { ExamPreparation, type Preparation } from "./components/ExamPreparation.js";
import { buttonOrigin, clearSharedElements, createMotionController, reducedMotion, sharedElementName, shareElement, type MotionOrigin } from "./services/motion.js";
import { HomeProgress, useCompletionFeedback, type CompletedTask } from "./components/home-feedback.js";
import { usePresence } from "./components/use-presence.js";
import { useToastPresence } from "./components/use-toast-presence.js";
import { ConfirmDeleteDialog, type DeleteRecordRequest } from "./components/ConfirmDeleteDialog.js";
import { SectionRecordsPage } from "./components/ListeningRecordsPage.js";

const SpeakingPage = lazy(() => import("./components/SpeakingPage.js").then(({ SpeakingPage }) => ({ default: SpeakingPage })));
const SpeakingRecordsPage = lazy(() => import("./components/SpeakingRecordsPage.js").then(({ SpeakingRecordsPage }) => ({ default: SpeakingRecordsPage })));

type Page = "speaking" | "speaking-records" | "speaking-mock" | "home" | "listening" | "listening-records" | "reading" | "reading-records" | "mock" | "review" | "profile" | "settings" | "workspace" | "preparation";
type CoachLine = { role: "user" | "assistant"; text: string; id: string };
type NavTone = "accent" | "listening" | "reading" | "speaking" | "mock" | "review" | "neutral";
type NavItem = { page: Page; labelKey: MessageKey; icon: IconName; tone: NavTone };
const todayNav: NavItem = { page: "home", labelKey: "nav.today", icon: "home", tone: "accent" };
const navGroups: Array<{ id: string; labelKey: MessageKey; items: NavItem[] }> = [
  { id: "practice", labelKey: "nav.practice", items: [
    { page: "listening", labelKey: "nav.listening", icon: "headphones", tone: "listening" },
    { page: "reading", labelKey: "nav.reading", icon: "book", tone: "reading" },
    { page: "speaking", labelKey: "nav.speaking", icon: "mic", tone: "speaking" },
    { page: "mock", labelKey: "nav.mock", icon: "file", tone: "mock" },
    { page: "review", labelKey: "nav.review", icon: "repeat", tone: "review" },
  ] },
  { id: "mine", labelKey: "nav.mine", items: [
    { page: "profile", labelKey: "nav.profile", icon: "chart", tone: "neutral" },
    { page: "settings", labelKey: "nav.settings", icon: "settings", tone: "neutral" },
  ] },
];
const partLabel: Record<"reading" | "listening", Record<number, string>> = {
  listening: { 1: "Part 1", 2: "Part 2", 3: "Part 3", 4: "Part 4" },
  reading: { 1: "Passage 1", 2: "Passage 2", 3: "Passage 3" },
};
const partOptions = (section: "reading" | "listening") => section === "reading" ? [1, 2, 3] as const : [1, 2, 3, 4] as const;
const coachKey = (id: string) => "coach-" + id;
const railHiddenKey = "ielts-rail-hidden";
const percent = (value: number, total: number) => total ? Math.round(value / total * 100) : 0;
const taipeiToday = () => new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Taipei" });
const monthDay = (date: string) => new Intl.DateTimeFormat(localeTag(), { month: "long", day: "numeric", weekday: "long" }).format(new Date(date + "T12:00:00"));
const themeOptions: Array<{ value: ThemeMode; labelKey: MessageKey; icon: IconName }> = [
  { value: "system", labelKey: "theme.system", icon: "monitor" },
  { value: "light", labelKey: "theme.light", icon: "sun" },
  { value: "dark", labelKey: "theme.dark", icon: "moon" },
];

/* ===== hash 路由 =====
   应用内导航通过 navigate 更新状态，并写入不会触发 hashchange 的历史记录；
   hashchange 只作为浏览器侧（后退/前进/深链）的唯一入口。 */
const routablePages: ReadonlySet<string> = new Set(["home", "listening", "listening-records", "reading", "reading-records", "speaking", "speaking-records", "speaking-mock", "mock", "review", "profile", "settings", "workspace", "preparation"]);
const parseHash = (hash: string): Page | undefined => {
  const name = hash.replace(/^#\/?/, "").split("/")[0];
  return routablePages.has(name) ? name as Page : undefined;
};

const accountChangedKey = "ielts-account-changed";

function notifyAccountChange() {
  try { localStorage.setItem(accountChangedKey, String(Date.now())); } catch { /* Storage is optional. */ }
}

export function App() {
  useI18n();
  const [account, setAccount] = useState<Account | null>();
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    void api.authSession().then((session) => {
      if (!active) return;
      if (session.account) setRequestAccount(session.account.id);
      setAccount(session.account);
    }).catch((reason) => {
      if (active) { setError(errorMessage(reason)); setAccount(null); }
    });
    const reload = () => window.location.reload();
    const sync = (event: StorageEvent) => { if (event.key === accountChangedKey) reload(); };
    setUnauthorizedHandler(reload);
    window.addEventListener("storage", sync);
    return () => {
      active = false;
      setUnauthorizedHandler(undefined);
      window.removeEventListener("storage", sync);
    };
  }, []);

  if (account === undefined) return <div className="loading-shell" aria-busy="true"><main className="skeleton-main"><span className="skeleton skeleton-heading" /><p className="loading-caption">{t("loading.checkingSession")}</p></main></div>;
  if (!account) return <LoginView initialError={error} onSubmit={async (credentials) => {
    const session = credentials.mode === "register"
      ? await api.register(credentials.username, credentials.email, credentials.password)
      : await api.login(credentials.identifier, credentials.password);
    if (!session.account) throw new Error(t("error.sessionNotReady"));
    setRequestAccount(session.account.id);
    setAccount(session.account);
    notifyAccountChange();
  }} />;
  return <LearningApp account={account} onAvatarChange={(avatarVersion) => {
    setAccount((current) => current?.id === account.id ? { ...current, avatarVersion: avatarVersion ?? undefined } : current);
  }} />;
}

function LearningApp({ account, onAvatarChange }: { account: Account; onAvatarChange: (version: string | null) => void }) {
  const { locale } = useI18n();
  const activeAttemptKey = "ielts-active-attempt:" + account.id;
  const [page, setPage] = useState<Page>(() => parseHash(window.location.hash) ?? "home");
  const [workspaceReturnPage, setWorkspaceReturnPage] = useState<Page>("home");
  const [data, setData] = useState<BootstrapData>();
  const [motion] = useState(createMotionController);
  const [pageMoving, setPageMoving] = useState(false);
  const [transitionedPage, setTransitionedPage] = useState<Page>();
  const [completedTask, setCompletedTask] = useState<CompletedTask>();
  const [session, setSession] = useState<Session>();
  const [preparation, setPreparation] = useState<Preparation>();
  const [coachOpen, setCoachOpen] = useState(false);
  const coachPresence = usePresence(coachOpen, "--motion-base");
  const [railHidden, setRailHidden] = useState(() => localStorage.getItem(railHiddenKey) === "1");
  const [coachLines, setCoachLines] = useState<CoachLine[]>([]);
  const [coachLoading, setCoachLoading] = useState(false);
  const [coachError, setCoachError] = useState("");
  const [failedQuestion, setFailedQuestion] = useState<CoachQuestion>();
  const [questionId, setQuestionId] = useState("");
  const [toast, setToast] = useState("");
  const [error, setError] = useState("");
  const notice = useToastPresence(error, toast);
  const [busy, setBusy] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [pendingAttempt, setPendingAttempt] = useState("");
  const [deleteRequest, setDeleteRequest] = useState<DeleteRecordRequest>();
  const [deletingAttemptId, setDeletingAttemptId] = useState("");
  const [bootToken, setBootToken] = useState(0);
  const [exitPromptToken, setExitPromptToken] = useState(0);
  const speakingExit = useRef<(() => boolean) | null>(null);
  const [showScrollTop, setShowScrollTop] = useState(false);
  const scrollTopPresence = usePresence(showScrollTop && !coachOpen && page !== "workspace" && page !== "preparation");
  const [themeMode, setThemeMode] = useState(readThemeMode);
  const [resolvedDark, setResolvedDark] = useState(() => isDarkTheme(themeMode));
  const loaded = useRef(false);
  const performing = useRef(false);
  const coachRequest = useRef<{ attemptId: string } | null>(null);
  const bootstrapEpoch = useRef(0);
  const applyData = useCallback((value: BootstrapData) => {
    bootstrapEpoch.current++;
    setData(value);
  }, []);

  const refresh = useCallback(async (signal?: AbortSignal) => {
    const epoch = ++bootstrapEpoch.current;
    const value = await api.bootstrap(signal);
    if (epoch === bootstrapEpoch.current && !signal?.aborted && !performing.current) setData(value);
    return value;
  }, []);

  const requestedTheme = useRef(themeMode);
  const appliedTheme = useRef(themeMode);
  const localeRef = useRef(locale);
  useEffect(() => {
    if (localeRef.current === locale) return;
    localeRef.current = locale;
    void refresh().catch((reason) => setError(errorMessage(reason)));
  }, [locale, refresh]);
  useEffect(() => () => motion.cancel(), [motion]);

  useEffect(() => {
    const media = window.matchMedia(darkThemeQuery);
    const onSchemeChange = () => {
      if (appliedTheme.current === "system") setResolvedDark(applyTheme("system"));
    };
    setResolvedDark(applyTheme(appliedTheme.current));
    media.addEventListener("change", onSchemeChange);
    return () => media.removeEventListener("change", onSchemeChange);
  }, []);

  const selectTheme = useCallback((mode: ThemeMode, origin: MotionOrigin) => {
    requestedTheme.current = mode;
    const revealed = isDarkTheme(mode) !== (document.documentElement.dataset.theme === "dark");
    motion.run("theme", revealed ? "theme" : undefined, () => {
      appliedTheme.current = mode;
      setResolvedDark(applyTheme(mode));
      setThemeMode(mode);
      localStorage.setItem(themeKey, mode);
    }, undefined, origin);
  }, [motion]);

  const pageRef = useRef(page); pageRef.current = page;
  const sessionRef = useRef(session); sessionRef.current = session;
  const preparationRef = useRef(preparation); preparationRef.current = preparation;
  const showPage = useCallback((next: Page, fromHash: boolean, change?: () => void) => {
    const current = pageRef.current;
    const hash = window.location.hash;
    const fullScreen = current === "workspace" || current === "preparation" || next === "preparation";
    const style = !loaded.current || next === current || next === "workspace" ? undefined : fullScreen ? "screen" : "page";
    if (next !== "preparation") clearSharedElements();
    motion.run("navigation", style, (animated) => {
      // History traversal can change the destination before hashchange is delivered.
      if (window.location.hash !== hash) return;
      change?.();
      if (next !== pageRef.current) {
        setTransitionedPage(next);
        setPageMoving(animated);
        setPage(next);
      }
      if (!fromHash && parseHash(window.location.hash) !== next) {
        return () => window.history.pushState(null, "", "#/" + next);
      }
    }, () => setPageMoving(false));
  }, [motion]);

  /* 浏览器侧 hash 变化（后退/前进/深链）：未知 hash 归一化；离开未交卷的工作区时吞掉后退并弹退出确认。 */
  useEffect(() => {
    const onHashChange = () => {
      const next = parseHash(window.location.hash);
      if (next !== pageRef.current && speakingExit.current?.() === false) {
        window.history.pushState(null, "", "#/" + pageRef.current);
        return;
      }
      if (!next) { window.location.replace("#/home"); return; }
      if (next !== "workspace" && pageRef.current === "workspace" && sessionRef.current && !sessionRef.current.result) {
        setExitPromptToken((value) => value + 1);
        if (window.location.hash !== "#/workspace") window.location.hash = "#/workspace";
        return;
      }
      if (loaded.current && ((next === "workspace" && !sessionRef.current) || (next === "preparation" && !preparationRef.current))) {
        window.location.replace("#/home");
        return;
      }
      showPage(next, true);
    };
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, [showPage]);

  /* 会话守卫视图冷深链（#/workspace、#/preparation 无对应状态）：boot 完成仍无状态则归一回 home。 */
  useEffect(() => {
    if (page !== "workspace" && page !== "preparation") return;
    if (page === "workspace" ? session : preparation) return;
    if (!data) return;
    setPage("home");
    if (window.location.hash === "#/" + page) window.location.replace("#/home");
    else if (window.location.hash !== "#/home") window.location.hash = "#/home";
  }, [page, session, preparation, data]);

  useEffect(() => {
    if (loaded.current) return;
    let cancelled = false;
    void (async () => {
      try {
        // Restore an interrupted attempt while the catalog loads instead of after it.
        const saved = localStorage.getItem(activeAttemptKey);
        const resume = saved
          ? api.resumeAttempt(saved).then((value) => ({ value }), (reason: unknown) => ({ reason }))
          : Promise.resolve(undefined);
        const [boot, resumed] = await Promise.all([api.bootstrap(), resume]);
        if (cancelled) return;
        setData(boot);
        if (resumed && "reason" in resumed) {
          if (resumed.reason instanceof ApiError && (resumed.reason.status === 404 || resumed.reason.status === 410)) localStorage.removeItem(activeAttemptKey);
          else if (resumed.reason instanceof ApiError && resumed.reason.status === 401) return;
          else setError(t("error.restoreDraft", { message: errorMessage(resumed.reason) }));
        } else if (resumed?.value) {
          const { activity, draft, result } = resumed.value;
          if (!activity || (!draft && !result)) {
            localStorage.removeItem(activeAttemptKey);
          } else {
            motion.cancel();
            setPageMoving(false);
            const restored = draft ?? {
              attemptId: saved!, activityId: activity.id, mode: result!.mode, answers: result!.answers,
              saveRevision: result!.saveRevision ?? 0, hintedQuestionIds: result!.hintedQuestionIds, startedAt: result!.startedAt, updatedAt: result!.updatedAt,
            };
            setSession({ activity, draft: restored, result });
            setQuestionId(activity.questions[0]?.id ?? "");
            setPage("workspace");
            /* 启动恢复是纠偏不是用户导航：replace 语义压入 #/workspace，后退不会弹到开站 hash。 */
            if (window.location.hash !== "#/workspace") window.location.replace("#/workspace");
          }
        }
        if (!cancelled) loaded.current = true;
      } catch (reason) { if (!cancelled) setError(errorMessage(reason)); }
    })();
    return () => { cancelled = true; };
  }, [activeAttemptKey, bootToken, motion]);

  useEffect(() => {
    if (!data || data.planProposal.status !== "generating" || data.planProposal.recoverable || busy) return;
    return startPlanPolling({
      proposalId: data.planProposal.id,
      read: api.planProposalStatus,
      settled: refresh,
      error: (reason) => setError(errorMessage(reason)),
    });
  }, [data?.planProposal.id, data?.planProposal.status, data?.planProposal.recoverable, busy, refresh]);

  const logout = useCallback(async () => {
    if (speakingExit.current?.() === false) return;
    try {
      await api.logout();
      notifyAccountChange();
      window.location.reload();
    } catch (reason) {
      if (reason instanceof ApiError && reason.status === 401) window.location.reload();
      else setError(errorMessage(reason));
    }
  }, []);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(""), 3500);
    return () => window.clearTimeout(timer);
  }, [toast]);

  useEffect(() => {
    const update = () => setShowScrollTop(page !== "workspace" && page !== "preparation" && window.scrollY > 360);
    update();
    window.addEventListener("scroll", update, { passive: true });
    return () => window.removeEventListener("scroll", update);
  }, [page]);

  const perform = useCallback(async <T,>(action: () => Promise<T>, done?: (value: T) => void) => {
    if (performing.current) return undefined;
    performing.current = true;
    bootstrapEpoch.current++;
    setBusy(true);
    setError("");
    try { const value = await action(); done?.(value); return value; }
    catch (reason) { setError(errorMessage(reason)); return undefined; }
    finally { bootstrapEpoch.current++; performing.current = false; setBusy(false); }
  }, []);

  const prefetchPlugin = useCallback((section: Section) => {
    const browserUrl = data?.plugins.find((plugin) => plugin.section === section)?.browserUrl;
    if (!browserUrl) return;
    // Warm the practice module while the preparation screen is on screen.
    void import(/* @vite-ignore */ browserUrl).catch(() => undefined);
  }, [data?.plugins]);

  const navigate = useCallback((next: Page, options?: { bypassExitGuard?: boolean; change?: () => void }) => {
    /* 练习中通过侧栏离开时，和浏览器后退一样先弹退出确认；goHome 在用户确认后显式绕过。 */
    if (!options?.bypassExitGuard && pageRef.current === "workspace" && sessionRef.current && !sessionRef.current.result && next !== "workspace") {
      setExitPromptToken((value) => value + 1);
      return;
    }
    if (next !== pageRef.current && speakingExit.current?.() === false) return;
    showPage(next, false, options?.change);
  }, [showPage]);

  const startActivity = useCallback(async (id: string, mode: ActivityMode = "practice", taskId?: string, reviewIds?: string[], questionIds?: string[], sharedName?: string) => {
    const activity = data?.activities.find((item) => item.id === id);
    if (!activity) { setError(t("error.activityMissing")); return; }
    navigate("preparation", { change: () => {
      setWorkspaceReturnPage(page === "workspace" ? "home" : page);
      setToast("");
      setCompletedTask(undefined);
      setPreparation({ activity, mode, taskId, reviewIds, questionIds, sharedName });
      setCoachOpen(false);
    } });
    prefetchPlugin(activity.pluginId);
  }, [data, navigate, page, prefetchPlugin]);

  const startMock = useCallback(async (section: "reading" | "listening") => {
    const value = await perform(() => api.prepareMock(section));
    if (!value) return;
    navigate("preparation", { change: () => {
      setWorkspaceReturnPage(page === "workspace" ? "mock" : page);
      setToast("");
      setCompletedTask(undefined);
      setPreparation({ activity: activitySummary(value.activity), mode: "mock" });
      setCoachOpen(false);
    } });
    prefetchPlugin(value.activity.pluginId);
  }, [navigate, page, perform, prefetchPlugin]);

  const launchPreparation = useCallback(async (durations: number[]) => {
    if (!preparation) return false;
    const { activity, mode, taskId, reviewIds, questionIds } = preparation;
    const value = await perform(() => mode === "mock"
      ? api.startMock(activity.pluginId as "reading" | "listening", activity.mockId!, durations)
      : api.startAttempt(activity.id, mode, taskId, reviewIds, questionIds));
    if (!value) return false;
    localStorage.setItem(activeAttemptKey, value.draft.attemptId);
    navigate("workspace", { change: () => {
      setSession({ activity: value.activity, draft: value.draft });
      setQuestionId(value.activity.questions[0]?.id ?? "");
      setCoachOpen(false);
      setCoachLines([]);
      setPreparation(undefined);
    } });
    return true;
  }, [activeAttemptKey, navigate, preparation, perform]);

  const startTask = useCallback((task: PlanTask) => startActivity(task.activityId, task.kind === "review" ? "review" : "practice", task.id, task.reviewQuestionIds, task.questionIds), [startActivity]);

  const saveProfile = useCallback(async (profile: Omit<BootstrapData["profile"], "id" | "updatedAt">) => {
    const value = await perform(() => api.setProfile(profile), (updated) => {
      applyData(updated);
      setToast(t("toast.goalSaved"));
    });
    return Boolean(value);
  }, [perform, applyData]);

  const submit = useCallback(async (answers: Record<string, string>, questionTimeSeconds: Record<string, number>) => {
    if (!session) return false;
    const attemptId = session.draft.attemptId;
    setBusy(true); setSubmitting(true); setError("");
    try {
      const result = (await api.submit(attemptId, answers, questionTimeSeconds)).result;
      localStorage.removeItem(activeAttemptKey);
      const taskId = session.draft.taskId;
      if (taskId) {
        const date = taipeiToday();
        const tasks = data?.plan.filter((task) => task.date === date && task.status !== "expired") ?? [];
        setCompletedTask({ taskId, date, from: percent(tasks.filter((task) => task.status === "done").length, tasks.length) });
      }
      setSession((current) => current ? { ...current, draft: { ...current.draft, answers, questionTimeSeconds }, result } : current);
      setCoachOpen(false); setToast(t("toast.practiceSaved", { score: result.score, total: result.total }));
      // The attempt is already persisted; refresh the shelf in the background so the
      // submit state clears as soon as the result arrives.
      void refresh().catch((reason) => setError(errorMessage(reason)));
      return true;
    } catch (reason) { setError(errorMessage(reason)); return false; }
    finally { setBusy(false); setSubmitting(false); }
  }, [data, refresh, session]);

  const confirmCause = useCallback(async (attemptId: string, qid: string, tag: string, cause: string) => {
    const value = await perform(() => api.confirmCause(attemptId, qid, tag, cause), (updated) => {
      applyData(updated);
      setToast(t("toast.causeSaved"));
    });
    return Boolean(value);
  }, [perform, applyData]);

  const openAttempt = useCallback(async (attemptId: string) => {
    const returnPage = pageRef.current === "workspace" ? "home" : pageRef.current;
    setPendingAttempt(attemptId);
    const value = await perform(() => api.resumeAttempt(attemptId));
    setPendingAttempt("");
    if (!value?.result || !value.activity) return;
    const { activity, result } = value;
    navigate("workspace", { change: () => {
      setWorkspaceReturnPage(returnPage);
      setSession({ activity, draft: result, result });
      setQuestionId(activity.questions[0]?.id ?? "");
      setToast("");
      setCoachOpen(false);
      setCoachLines([]);
    } });
  }, [navigate, perform]);

  const confirmDeleteAttempt = useCallback(async () => {
    if (!deleteRequest || deletingAttemptId) return;
    const target = deleteRequest;
    setDeletingAttemptId(target.id);
    const updated = await perform(() => api.deleteAttempt(target.id), (next) => {
      applyData(next);
      try {
        if (localStorage.getItem(activeAttemptKey) === target.id) localStorage.removeItem(activeAttemptKey);
        localStorage.removeItem("ielts-exam-clock-" + target.id);
        localStorage.removeItem("ielts-exam-flags-" + target.id);
        localStorage.removeItem("ielts-exam-part-" + target.id);
        localStorage.removeItem("ielts-exam-annotations-v1:" + target.id);
      } catch { /* storage is optional */ }
      target.onDeleted?.();
      setToast(t("toast.recordDeleted"));
    });
    setDeletingAttemptId("");
    if (updated) setDeleteRequest(undefined);
  }, [activeAttemptKey, applyData, deleteRequest, deletingAttemptId, perform]);

  const confirmPlanProposal = useCallback(async (id: string) => {
    await perform(() => api.confirmPlanProposal(id), (updated) => {
      applyData(updated);
      setToast(updated.planProposal.status === "failed" ? updated.planProposal.error ?? t("toast.planFailed") : t("toast.planApplied"));
    });
  }, [perform, applyData]);

  const dismissPlanProposal = useCallback(async (id: string) => {
    await perform(() => api.dismissPlanProposal(id), (updated) => { applyData(updated); setToast(t("toast.planKept")); });
  }, [perform, applyData]);

  const retryPlanProposal = useCallback(async () => {
    await perform(() => api.retryPlanProposal(), applyData);
  }, [perform, applyData]);

  const loadHistory = useCallback(async () => {
    const attemptId = session?.draft.attemptId;
    if (!attemptId || coachRequest.current?.attemptId === attemptId) return;
    const request = { attemptId };
    coachRequest.current = request;
    setCoachLoading(true);
    try {
      const { messages } = await api.coachHistory(coachKey(attemptId));
      if (sessionRef.current?.draft.attemptId !== attemptId) return;
      if (failedQuestion?.attemptId === attemptId && !messages.some(({ id }) => id === coachMessageId(failedQuestion.requestId, "assistant"))) {
        setCoachLines([...messages, { id: coachMessageId(failedQuestion.requestId, "user"), role: "user", text: failedQuestion.message }]);
      } else {
        setCoachLines(messages);
        setCoachError("");
        setFailedQuestion(undefined);
      }
    } catch (reason) {
      if (sessionRef.current?.draft.attemptId === attemptId) setCoachError(errorMessage(reason));
    } finally {
      if (coachRequest.current === request) {
        coachRequest.current = null;
        setCoachLoading(false);
      }
    }
  }, [failedQuestion, session?.draft.attemptId]);

  const sendCoach = useCallback(async (request: CoachQuestion) => {
    const { attemptId, requestId, message } = request;
    if (!data?.aiConfigured || sessionRef.current?.draft.attemptId !== attemptId || coachRequest.current?.attemptId === attemptId) return;
    coachRequest.current = request;
    setCoachLoading(true);
    setCoachError("");
    setFailedQuestion(undefined);
    const userId = coachMessageId(requestId, "user");
    setCoachLines(current => current.some(({ id }) => id === userId) ? current : [...current, { id: userId, role: "user", text: message }]);
    try {
      const { message: reply } = await api.askCoach(request);
      if (sessionRef.current?.draft.attemptId === attemptId) {
        setCoachLines(current => current.some(({ id }) => id === reply.id) ? current : [...current, reply]);
      }
    } catch (reason) {
      if (sessionRef.current?.draft.attemptId === attemptId) {
        setCoachError(errorMessage(reason));
        setFailedQuestion(request);
      }
    } finally {
      if (coachRequest.current === request) {
        coachRequest.current = null;
        setCoachLoading(false);
      }
    }
  }, [data?.aiConfigured]);

  const consumeCompletedTask = useCallback((consumed: CompletedTask) => {
    setCompletedTask((current) => current === consumed ? undefined : current);
  }, []);

  const goHome = useCallback(() => {
    if (session?.result) localStorage.removeItem(activeAttemptKey);
    navigate(workspaceReturnPage === "workspace" ? "home" : workspaceReturnPage, {
      bypassExitGuard: true,
      change: () => {
        setSession(undefined);
        setCoachOpen(false);
        setError("");
      },
    });
    void refresh().catch((reason) => setError(errorMessage(reason)));
  }, [activeAttemptKey, navigate, refresh, session?.result, workspaceReturnPage]);

  const toggleRail = useCallback(() => {
    setRailHidden((hidden) => {
      if (hidden) localStorage.removeItem(railHiddenKey);
      else localStorage.setItem(railHiddenKey, "1");
      return !hidden;
    });
  }, []);

  if (!data) return <div className="loading-shell" aria-busy="true">
    <aside className="skeleton-rail" aria-hidden="true"><span className="skeleton skeleton-brand" />{Array.from({ length: 6 }, (_, index) => <span className="skeleton skeleton-nav" key={index} />)}</aside>
    <main className="skeleton-main" aria-hidden="true"><span className="skeleton skeleton-heading" /><span className="skeleton skeleton-sub" /><span className="skeleton skeleton-block" /><span className="skeleton skeleton-block" /><span className="skeleton skeleton-block" /></main>
    <p className="loading-caption" role="status">{error || t("loading.openingSpace")}</p>
    {error && <button className="button button-outline button-small" onClick={() => { setError(""); setBootToken((value) => value + 1); }}>{t("loading.reload")}</button>}
  </div>;
  const today = taipeiToday();
  const todayTasks = data.plan.filter((task) => task.date === today && task.status !== "expired");
  const currentQuestion = session?.activity.questions.find((item) => item.id === questionId) ?? session?.activity.questions[0];
  const retryQuestion = failedQuestion?.attemptId === session?.draft.attemptId ? failedQuestion : undefined;

  return <div className={"app-frame" + (coachOpen ? " coach-open" : "") + (railHidden ? " rail-hidden" : "") + ((page === "workspace" && session) || page === "preparation" ? " exam-active" : "")}>
    <aside className="side-rail">
      <div className="rail-head">
        <div className="brand">
          <span className="brand-emblem" aria-hidden="true">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
              <path d="M4 6.5C4 5.1 5.1 4 6.5 4H11a2 2 0 0 1 2 2v13.5a1.5 1.5 0 0 0-1.5-1.5H6.5A2.5 2.5 0 0 0 4 20.5z" />
              <path d="M20 6.5C20 5.1 18.9 4 17.5 4H13a2 2 0 0 0-2 2v13.5a1.5 1.5 0 0 1 1.5-1.5h5a2.5 2.5 0 0 1 2.5 2.5z" />
            </svg>
          </span>
          <span className="brand-name">{t("brand.name")}</span>
        </div>
        <button className="rail-collapse" type="button" aria-label={t("nav.collapseSidebar")} title={t("nav.collapseSidebar")} onClick={toggleRail}><Icon name="panel-left" size={17} /></button>
      </div>
      <nav className="nav-list nav-primary" aria-label={t("nav.todayLearning")}>
        <NavButton item={todayNav} active={page === "home"} badge={todayTasks.length ? `${todayTasks.filter((task) => task.status === "done").length}/${todayTasks.length}` : undefined} onClick={() => navigate("home", { change: () => setCoachOpen(false) })} />
      </nav>
      {navGroups.map((group) => <div className="nav-group" key={group.id}>
        <p className="nav-group-label" id={"nav-group-" + group.id}>{t(group.labelKey)}</p>
        <nav className="nav-list" aria-labelledby={"nav-group-" + group.id}>
          {group.items.map((item) => <NavButton key={item.page} item={item} active={(page === "speaking-mock" ? "mock" : page === "listening-records" ? "listening" : page === "reading-records" ? "reading" : page === "speaking-records" ? "speaking" : page) === item.page} badge={item.page === "review" && data.dueReviews > 0 ? (data.dueReviews > 9 ? "9+" : String(data.dueReviews)) : undefined} onClick={() => navigate(item.page, { change: () => setCoachOpen(false) })} />)}
        </nav>
      </div>)}
      <div className="rail-account">
        <AccountAvatar account={account} className="rail-avatar" />
        <span className="rail-account-copy" title={account.username}><strong>{account.username}</strong></span>
        <button className="rail-theme" type="button" aria-label={resolvedDark ? t("nav.switchToLight") : t("nav.switchToDark")} title={resolvedDark ? t("nav.switchToLight") : t("nav.switchToDark")} onClick={(event) => selectTheme(isDarkTheme(requestedTheme.current) ? "light" : "dark", buttonOrigin(event))}><Icon name={resolvedDark ? "sun" : "moon"} size={15} /></button>
        <button className="rail-logout" type="button" aria-label={t("nav.logout")} title={t("nav.logout")} onClick={() => void logout()}><Icon name="logout" size={15} /></button>
      </div>
    </aside>
    <main className="page-main" key={page} data-transitioned={transitionedPage === page ? "" : undefined}>
      {railHidden && <div className="rail-toolbar"><button className="rail-expand" type="button" aria-label={t("nav.expandSidebar")} title={t("nav.expandSidebar")} onClick={toggleRail}><Icon name="menu" size={18} /></button></div>}
      {page === "home" && <HomePage data={data} today={today} tasks={todayTasks} completedTask={completedTask} pageMoving={pageMoving} onCompletion={consumeCompletedTask} onPage={navigate} onTask={startTask} onActivity={(id) => void startActivity(id)} onLock={(task) => void perform(() => api.updatePlan(task.id, { locked: !task.locked }), (updated) => { applyData(updated); setToast(task.locked ? t("toast.taskUnlocked") : t("toast.taskLocked")); })} onAttempt={(id) => void openAttempt(id)} pendingAttempt={pendingAttempt} onSetup={() => { navigate("profile"); window.scrollTo({ top: 0, behavior: "instant" }); }} busy={busy} onConfirmProposal={confirmPlanProposal} onDismissProposal={dismissPlanProposal} onRetryProposal={retryPlanProposal} />}
      {(page === "reading" || page === "listening") && <LibraryPage section={page} data={data} recordCount={data.attempts.filter((item) => item.pluginId === page).length} onViewRecords={() => navigate(page === "reading" ? "reading-records" : "listening-records")} onStart={(id, sharedName) => void startActivity(id, "practice", undefined, undefined, undefined, sharedName)} />}
      {(page === "listening-records" || page === "reading-records") && <SectionRecordsPage section={page === "reading-records" ? "reading" : "listening"} busy={busy} pendingAttempt={pendingAttempt} deletingAttemptId={deletingAttemptId} onBack={() => navigate(page === "reading-records" ? "reading" : "listening")} onOpenAttempt={(id) => void openAttempt(id)} onRequestDelete={setDeleteRequest} />}
      {(page === "speaking" || page === "speaking-mock") && <Suspense fallback={<p className="loading-caption" role="status">{t("loading.openingSpace")}</p>}>
        <SpeakingPage key={page} onExitMock={page === "speaking-mock" ? () => navigate("mock") : undefined} exitGuard={speakingExit} onViewRecords={page === "speaking" ? () => navigate("speaking-records") : undefined} onNotify={(message) => setToast(message)} />
      </Suspense>}
      {page === "speaking-records" && <Suspense fallback={<p className="loading-caption" role="status">{t("loading.openingSpace")}</p>}>
        <SpeakingRecordsPage onBack={() => navigate("speaking")} onNotify={(message) => setToast(message)} />
      </Suspense>}
      {page === "mock" && <MockPage data={data} onStart={(section) => void startMock(section)} onSpeaking={() => navigate("speaking-mock")} busy={busy} />}
      {page === "review" && <ReviewPage data={data} onStart={(id, ids) => void startActivity(id, "review", undefined, ids)} />}
      {page === "profile" && <ProfilePage data={data} onAttempt={(id) => void openAttempt(id)} onRequestDelete={setDeleteRequest} onViewReadingRecords={() => navigate("reading-records")} onViewListeningRecords={() => navigate("listening-records")} busy={busy} error={error} onSave={saveProfile} pendingAttempt={pendingAttempt} deletingAttemptId={deletingAttemptId} />}
      {page === "settings" && <SettingsPage account={account} onAvatarChange={onAvatarChange} onLogout={() => void logout()} themeMode={themeMode} onThemeChange={selectTheme} />}
      {page === "preparation" && preparation && <ExamPreparation key={preparation.activity.id} preparation={preparation} busy={busy} onBack={() => navigate(workspaceReturnPage, { change: () => { setPreparation(undefined); setError(""); } })} onStart={launchPreparation} />}
      {page === "workspace" && session && <WorkspacePage activeAttemptKey={activeAttemptKey} session={session} plugin={data.plugins.find((item) => item.section === session.activity.pluginId)} skillLabels={data.skillLabels} busy={busy} submitting={submitting} error={error} onBack={goHome} onAnswer={(answers) => setSession((current) => current ? { ...current, draft: { ...current.draft, answers } } : current)} onQuestion={setQuestionId} onSubmit={submit} onCoach={() => { setCoachOpen(true); void loadHistory(); }} onCause={(qid, tag, cause) => confirmCause(session.draft.attemptId, qid, tag, cause)} onAudioInterrupted={(reason) => { if (session.draft.mode === "mock") setSession((current) => current ? { ...current, draft: { ...current.draft, interruption: reason } } : current); }} exitPromptToken={exitPromptToken} />}
    </main>

    {deleteRequest && <ConfirmDeleteDialog request={deleteRequest} deleting={deletingAttemptId === deleteRequest.id} onCancel={() => { if (!deletingAttemptId) setDeleteRequest(undefined); }} onConfirm={() => void confirmDeleteAttempt()} />}
    {coachPresence.mounted && session && currentQuestion && <CoachDrawer key={session.draft.attemptId} activity={session.activity} question={currentQuestion} draft={session.draft} result={session.result} data={data} lines={coachLines} loading={coachLoading} error={coachError} leaving={coachPresence.leaving} onClose={() => setCoachOpen(false)}
      onSend={(message) => void sendCoach({ requestId: crypto.randomUUID(), conversationId: coachKey(session.draft.attemptId), attemptId: session.draft.attemptId, activityId: session.activity.id, questionId: currentQuestion.id, message })}
      onRetry={retryQuestion ? () => void sendCoach(retryQuestion) : undefined} />}
    {notice.message && <div className="toast-region" aria-live="polite">
      <div key={JSON.stringify(notice.message)} className={"toast" + (notice.leaving ? " is-leaving" : "")} role={notice.message.error ? "alert" : "status"} inert={notice.leaving} onAnimationEnd={(event) => { if (event.animationName === "toast-out") notice.finish(); }}>
        <Icon name={notice.message.error ? "close" : "sparkle"} size={16} />{notice.message.text}
        {notice.message.error && <><button className="button button-outline button-small" disabled={busy} onClick={() => void perform(() => api.bootstrap(), applyData)}>{t("nav.checkStatus")}</button><button className="icon-button" aria-label={t("nav.dismiss")} onClick={() => setError("")}><Icon name="close" size={15} /></button></>}
      </div>
    </div>}
    {scrollTopPresence.mounted && (
      <button
        type="button"
        className={"scroll-top-button" + (notice.message ? " has-toast" : "") + (scrollTopPresence.leaving ? " is-leaving" : "")}
        aria-label={t("nav.backToTop")}
        title={t("nav.backToTop")}
        onClick={() => window.scrollTo({ top: 0, behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" })}
      >
        <Icon name="arrow-up" size={15} />
        <span>{t("nav.backToTop")}</span>
      </button>
    )}
  </div>;
}

function NavButton({ item, active, onClick, badge }: { item: NavItem; active: boolean; onClick: () => void; badge?: string }) {
  const [display, setDisplay] = useState({ badge, changed: false });
  if (badge !== display.badge) setDisplay({ badge, changed: true });
  return <button className={"nav-button" + (active ? " active" : "")} data-tone={item.tone} aria-label={t(item.labelKey)} title={t(item.labelKey)} onClick={onClick} aria-current={active ? "page" : undefined}>
    <span className="nav-tile" aria-hidden="true"><Icon name={item.icon} size={16} /></span>
    <span className="nav-copy">{t(item.labelKey)}</span>
    {badge && <span className={"nav-badge " + (item.page === "home" ? "nav-badge-progress" : "nav-badge-count")}><span key={badge} className={display.changed ? "nav-badge-change" : undefined}>{badge}</span></span>}
  </button>;
}
function PageHeader({ title, eyebrow, subtitle, actions }: { title: string; eyebrow?: string; subtitle?: string; actions?: ReactNode }) {
  return <header className="page-title-row"><div>{eyebrow && <p className="page-eyebrow" lang="en" translate="no">{eyebrow}</p>}<h1>{title}</h1>{subtitle && <p className="page-subtitle">{subtitle}</p>}</div>{actions && <div className="page-actions">{actions}</div>}</header>;
}
function HomePage({ data, today, tasks, completedTask, pageMoving, onCompletion, onPage, onTask, onActivity, onLock, onAttempt, pendingAttempt, onSetup, busy, onConfirmProposal, onDismissProposal, onRetryProposal }: {
  data: BootstrapData; today: string; tasks: PlanTask[]; completedTask?: CompletedTask; pageMoving: boolean; onCompletion: (completion: CompletedTask) => void; onPage: (page: Page) => void; onTask: (task: PlanTask) => void; onActivity: (id: string) => void;
  onLock: (task: PlanTask) => void; onAttempt: (id: string) => void; pendingAttempt: string; onSetup: () => void; busy: boolean;
  onConfirmProposal: (id: string) => void; onDismissProposal: (id: string) => void; onRetryProposal: () => void;
}) {
  const complete = tasks.filter((task) => task.status === "done").length;
  const firstReading = data.activities.find((activity) => activity.pluginId === "reading");
  const answered = data.attempts.reduce((sum, item) => sum + item.score, 0);
  const total = data.attempts.reduce((sum, item) => sum + item.total, 0);
  const planFailed = data.planProposal.status === "failed";
  const emptyTitle = data.planProposal.status === "generating" ? t("home.emptyGenerating") : planFailed ? t("home.emptyFailed") : t("home.emptyStart");
  const emptyNote = planFailed ? t("home.emptyFailedNote") : t("home.emptyStartNote");
  const planned = tasks.length;
  const donePercent = planned ? Math.round(complete / planned * 100) : 0;
  const plannedMinutes = tasks.reduce((sum, task) => sum + task.minutes, 0);
  const nextTask = tasks.find((task) => task.status !== "done");
  const allDone = planned > 0 && !nextTask;
  const completion = completedTask?.date === today && tasks.some((task) => task.id === completedTask.taskId && task.status === "done") ? completedTask : undefined;
  const { root, feedback, pendingProgress } = useCompletionFeedback(completion, nextTask?.id, pageMoving, onCompletion);
  const startToday = () => nextTask ? onTask(nextTask) : firstReading ? onActivity(firstReading.id) : onPage("reading");
  return <div ref={root} className="page-content">
    <PageHeader eyebrow="Today" title={t("home.title")} actions={<span className="mode-pill"><Icon name="time" size={14} />{monthDay(today)}</span>} />
    <section className="hero-card entrance">
      <div>
        <p className="hero-kicker"><Icon name="sparkle" size={14} />{t("home.kicker")}</p>
        <h2>{allDone ? t("home.allDone") : planned ? t("home.plannedCount", { count: planned }) : data.planProposal.status === "generating" ? t("home.aiPlanning") : t("home.noPlan")}</h2>
        <p className="hero-note">{planned ? t("home.notePlanned", { minutes: plannedMinutes, done: complete }) : t("home.noteEmpty")}</p>
        <div className="hero-actions">
          <button className="button button-primary" onClick={startToday}>{allDone ? (firstReading ? t("home.extraReading") : t("home.browseReading")) : planned ? (complete ? t("home.continue") : t("home.startToday")) : t("home.startReading")} <Icon name="arrow" size={15} /></button>
          <button className="button button-outline" onClick={() => onPage("mock")}>{t("home.fullMock")}</button>
        </div>
      </div>
      <HomeProgress complete={complete} total={planned} target={donePercent} pending={pendingProgress} animation={feedback?.progress} />
    </section>
    <div className="home-body entrance">
      <div className="home-main">
    <div className="quick-links entrance"><button className="quick-link" onClick={() => onPage("listening")}><span className="icon-tile md tone-listening"><Icon name="headphones" /></span><span><strong>{t("home.quickListening")}</strong><small>{t("home.quickListeningNote")}</small></span><Icon name="arrow" size={16} /></button><button className="quick-link" onClick={() => onPage("reading")}><span className="icon-tile md tone-reading"><Icon name="book" /></span><span><strong>{t("home.quickReading")}</strong><small>{t("home.quickReadingNote")}</small></span><Icon name="arrow" size={16} /></button><button className="quick-link" onClick={() => onPage("speaking")}><span className="icon-tile md tone-speaking"><Icon name="mic" /></span><span><strong>{t("home.quickSpeaking")}</strong><small>{t("home.quickSpeakingNote")}</small></span><Icon name="arrow" size={16} /></button></div>
    {!data.profile.setupComplete && <section className="setup-message"><strong>{t("home.setupTitle")}</strong>{t("home.setupBody")}<div style={{ marginTop: 10 }}><button className="button button-outline button-small" onClick={onSetup}>{t("home.setupAction")} <Icon name="arrow" size={14} /></button></div></section>}
    <PlanProposalPanel quiet={Boolean(completion || feedback)} proposal={data.planProposal} currentPlan={data.plan} today={today} dailyMinutes={data.profile.dailyMinutes} skillLabels={data.skillLabels} hasPlan={data.plan.some((task) => task.status !== "expired")} busy={busy} onConfirm={onConfirmProposal} onDismiss={onDismissProposal} onRetry={onRetryProposal} />
    <div className="section-heading"><h2>{t("home.tasks")} <span className="small-count">{t("common.doneOf", { done: complete, total: tasks.length })}</span></h2><div className="inline-actions"><button className="text-action" onClick={() => onPage("mock")}>{t("home.viewMock")} <Icon name="arrow" size={14} /></button></div></div>
    <div className="task-list">{tasks.length ? tasks.map((task, index) => <TaskRow key={task.id} task={task} index={index} featured={task.id === nextTask?.id} celebrating={task.id === feedback?.taskId} waiting={pendingProgress !== undefined && task.id === nextTask?.id} arriving={task.id === feedback?.nextTaskId} onStart={() => onTask(task)} onLock={() => onLock(task)} busy={busy} skillLabels={data.skillLabels} />) :
      <div className="empty-callout"><Icon name="sparkle" /><div className="empty-callout-copy"><strong>{emptyTitle}</strong><p>{emptyNote}</p></div><div className="empty-callout-actions"><button className="button button-outline button-small" onClick={() => onPage("reading")}>{t("home.goLibrary")} <Icon name="arrow" size={14} /></button></div></div>}</div>
    <div className="home-lower">
      <section className="home-lower-block"><h2>{t("home.recent")}</h2>
        {data.attempts.length ? <div className="attempt-list">{data.attempts.slice(0, 3).map((item) => <div className="attempt-row" key={item.attemptId}><span className={"icon-tile sm tone-" + (item.pluginId === "reading" ? "reading" : "listening")}><Icon name={item.pluginId === "reading" ? "book" : "headphones"} size={15} /></span><span className="attempt-date">{new Date(item.submittedAt).toLocaleDateString(localeTag())}</span><span>{sectionLabel(item.pluginId)} · {modeLabel(item.mode)}</span><strong className="attempt-result">{item.score} / {item.total}</strong><button type="button" className="text-action" onClick={() => onAttempt(item.attemptId)} disabled={busy}>{pendingAttempt === item.attemptId ? t("home.opening") : t("home.viewReview")}</button></div>)}</div> : <div className="empty-state compact-empty"><Icon name="chart" /><h2>{t("home.noRecent")}</h2><p>{t("home.noRecentNote", { correct: answered, total })}</p></div>}
      </section>
    </div>
      </div>
      <aside className="home-side">
        {data.profile.setupComplete && <section className="side-card">
          <h3>{t("home.goals")}</h3>
          <ul className="side-list">
            <li><span className="icon-tile sm"><Icon name="time" size={15} /></span><div><span>{t("home.dailyTime")}</span><strong>{t("common.minutes", { count: data.profile.dailyMinutes })}</strong></div></li>
            <li><span className="icon-tile sm tone-listening"><Icon name="headphones" size={15} /></span><div><span>{t("home.listeningTarget")}</span><strong>{data.profile.targetListening.toFixed(1)}</strong></div></li>
            <li><span className="icon-tile sm tone-reading"><Icon name="book" size={15} /></span><div><span>{t("home.readingTarget")}</span><strong>{data.profile.targetReading.toFixed(1)}</strong></div></li>
          </ul>
          <button className="text-action" onClick={onSetup}>{t("home.adjustGoals")} <Icon name="arrow" size={14} /></button>
        </section>}
        <section className="side-card side-card-accent">
          <h3>{t("home.dueReviews")}</h3>
          <p className="side-figure">{data.dueReviews}<span>{t("home.dueUnit")}</span></p>
          <p className="side-note">{t("home.dueNote")}</p>
          <button className="button button-outline button-small" onClick={() => onPage("review")}>{t("home.startReview")} <Icon name="arrow" size={14} /></button>
        </section>
      </aside>
    </div>
  </div>;
}
function PlanProposalPanel({ quiet, proposal, currentPlan, today, dailyMinutes, skillLabels, hasPlan, busy, onConfirm, onDismiss, onRetry }: {
  quiet: boolean; proposal: BootstrapData["planProposal"]; currentPlan: PlanTask[]; today: string; dailyMinutes: number; skillLabels: Record<string, string>; hasPlan: boolean; busy: boolean; onConfirm: (id: string) => void; onDismiss: (id: string) => void; onRetry: () => void;
}) {
  const [appearance, setAppearance] = useState({ id: proposal.id, status: proposal.status, entering: false });
  if (appearance.id !== proposal.id || appearance.status !== proposal.status) {
    setAppearance({ id: proposal.id, status: proposal.status, entering: proposal.status === "ready" && !quiet });
  } else if (quiet && appearance.entering) setAppearance({ ...appearance, entering: false });
  if (proposal.status === "idle" || proposal.status === "confirmed" || proposal.status === "dismissed") return null;
  return <section className={"plan-proposal " + (proposal.status === "failed" ? "plan-proposal-error" : "")} aria-live="polite">
    {proposal.status === "generating" && <><strong><span key={proposal.id} className={proposal.recoverable ? undefined : "proposal-generating"}><Icon name="sparkle" size={16} /></span>{proposal.recoverable ? t("plan.recoverableTitle") : t("plan.generating")}</strong><p>{proposal.recoverable ? t("plan.recoverableNote") : t("plan.continueNote")}</p>{proposal.recoverable && <button className="button button-outline button-small" onClick={onRetry} disabled={busy}>{t("plan.recover")}</button>}</>}
    {proposal.status === "failed" && <><strong><Icon name="close" size={16} />{t("plan.failedTitle")}</strong><p>{proposal.error ?? t("plan.failedFallback")} {hasPlan ? t("plan.keepConfirmed") : t("plan.practiceFirst")}</p><button className="button button-outline button-small" onClick={onRetry} disabled={busy}>{t("plan.retry")}</button></>}
    {proposal.status === "ready" && <div className={"proposal-content" + (appearance.entering ? " is-entering" : "")}>
      <strong><Icon name="sparkle" size={16} />{t("plan.readyTitle")}</strong>
      <p>{t("plan.readyBody")}</p>
      <ProposalSchedule proposal={proposal} currentPlan={currentPlan} today={today} dailyMinutes={dailyMinutes} skillLabels={skillLabels} />
      {proposal.changes.length > 0 && <p className="plan-change-summary">{t("plan.changes", { added: proposal.changes.filter((item) => item.kind === "added").length, updated: proposal.changes.filter((item) => item.kind === "updated").length, removed: proposal.changes.filter((item) => item.kind === "removed").length })}</p>}
      <div className="plan-proposal-actions"><button className="button button-primary button-small" onClick={() => proposal.id && onConfirm(proposal.id)} disabled={busy || !proposal.id}>{busy ? t("plan.processing") : proposal.changes.length ? t("plan.confirmApply") : t("plan.confirm")}</button><button className="button button-outline button-small" onClick={() => proposal.id && onDismiss(proposal.id)} disabled={busy || !proposal.id}>{t("plan.later")}</button></div>
    </div>}
  </section>;
}
function ProposalSchedule({ proposal, currentPlan, today, dailyMinutes, skillLabels }: { proposal: BootstrapData["planProposal"]; currentPlan: PlanTask[]; today: string; dailyMinutes: number; skillLabels: Record<string, string> }) {
  const tasks = [...(proposal.tasks ?? []), ...currentPlan.filter((task) => task.locked || task.status === "done")]
    .filter((task) => task.date === today)
    .sort((a, b) => a.date.localeCompare(b.date) || a.pluginId.localeCompare(b.pluginId));
  const minutes = tasks.reduce((sum, task) => sum + task.minutes, 0);
  return <div className="proposal-schedule"><section className="proposal-day">
    <h3>{new Date(today + "T12:00:00").toLocaleDateString(localeTag(), { month: "numeric", day: "numeric", weekday: "long" })}<span>{t("plan.minutesOfDay", { minutes, daily: dailyMinutes })}</span></h3>
    {tasks.length ? <ol>{tasks.map((task, index) => <li key={task.id} style={{ "--row-order": Math.min(index, 2) } as CSSProperties}><div><strong>{task.title}{task.locked || task.status === "done" ? t("plan.kept") : ""}</strong><span>{t("plan.taskMeta", { section: sectionLabel(task.pluginId), kind: kindLabel(task.kind), count: task.questionIds?.length ?? 0, minutes: task.minutes })}{task.focusSkillTag ? " · " + skillName(skillLabels, task.focusSkillTag) : ""}</span><p>{taskReason(task)}</p></div></li>)}</ol> : <p className="proposal-rest">{t("plan.noCandidates")}</p>}
  </section></div>;
}
function TaskRow({ task, index, featured, celebrating, waiting, arriving, onStart, onLock, busy, skillLabels }: { task: PlanTask; index: number; featured: boolean; celebrating: boolean; waiting: boolean; arriving: boolean; onStart: () => void; onLock: () => void; busy: boolean; skillLabels: Record<string, string> }) {
  const date = new Date(task.date + "T12:00:00").toLocaleDateString(localeTag(), { month: "numeric", day: "numeric" });
  return <article data-task-id={task.id} className={"task-row" + (featured ? " featured" : "") + (celebrating ? " is-celebrating" : "")}><span className="task-index">{String(index + 1).padStart(2, "0")}</span><div className="task-copy"><strong>{task.title}{featured && <span className={"task-next-badge" + (waiting ? " is-waiting" : arriving ? " is-arriving" : "")}><span>{t("task.next")}</span></span>}</strong><p>{taskReason(task)}</p><span className="task-focus">{t("task.questions", { count: task.questionIds?.length ?? 0 })}{task.questionKind ? " · " + questionKindLabel(task.questionKind) : ""}{task.focusSkillTag ? " · " + skillName(skillLabels, task.focusSkillTag) : ""}</span></div><span className="task-time">{date} · {t("task.minutes", { count: task.minutes })}</span><div className="task-controls">{task.status === "done" ? <span className="completion-status"><Icon name="circle-check" size={14} />{t("task.done")}</span> : <><button className={"task-lock" + (task.locked ? " is-locked" : "")} title={task.locked ? t("task.lockedHint") : t("task.lock")} aria-label={task.locked ? t("task.unlock") : t("task.lock")} aria-pressed={task.locked} onClick={onLock} disabled={busy}><Icon name={task.locked ? "lock" : "unlock"} size={16} /></button><button className={"button " + (featured ? "button-primary" : "button-outline") + " button-small"} onClick={onStart} disabled={busy}>{task.kind === "review" ? t("task.startReview") : t("task.start")} <Icon name="arrow" size={14} /></button></>}</div></article>;
}
function MockPage({ data, onStart, onSpeaking, busy }: { data: BootstrapData; onStart: (section: "reading" | "listening") => void; onSpeaking: () => void; busy: boolean }) {
  return <div className="page-content"><PageHeader eyebrow="Mock test" title={t("mock.title")} subtitle={t("mock.subtitle")} />
    <div className="mock-list entrance">{data.mockAvailability.map((item) => <article className="mock-card" key={item.section}><span className={"icon-tile lg tone-" + (item.section === "reading" ? "reading" : "listening")}><Icon name={item.section === "reading" ? "book" : "headphones"} size={22} /></span><div><h2>{t(item.section === "reading" ? "mock.reading" : "mock.listening")} · {t("mock.combination")}</h2><p>{item.message}</p><span className="mock-count"><Icon name={item.ready ? "circle-check" : "time"} size={14} />{t("mock.count", { questions: item.questions, expected: item.expected })}</span></div><button className="button button-outline button-small" onClick={() => onStart(item.section)} disabled={!item.ready || busy}>{busy ? t("mock.preparing") : item.ready ? t("mock.enterPrep") : t("mock.notReady")}</button></article>)}
      <article className="mock-card"><span className="icon-tile lg tone-speaking"><Icon name="mic" size={22} /></span><div><h2>{t("mock.speaking")}</h2><p>{t("mock.speakingDescription")}</p><span className="mock-count"><Icon name="time" size={14} />Part 1–3</span></div><button className="button button-outline button-small" onClick={onSpeaking} disabled={busy}>{t("mock.enterPrep")}</button></article>
    </div>
    <p className="footer-note">{t("mock.footer")}</p>
  </div>;
}
function ReviewPage({ data, onStart }: { data: BootstrapData; onStart: (activityId: string, ids: string[]) => void }) {
  const groups = useMemo(() => { const map = new Map<string, typeof data.reviewQueue>(); for (const item of data.reviewQueue) map.set(item.activityId, [...(map.get(item.activityId) ?? []), item]); return [...map.entries()]; }, [data.reviewQueue]);
  return <div className="page-content"><PageHeader eyebrow="Review" title={t("review.title")} subtitle={t("review.subtitle")} actions={<span className="mode-pill">{t("review.dueToday", { count: data.dueReviews })}</span>} />
    {groups.length ? <div className="review-list entrance">{groups.map(([id, items]) => <article className="review-card" key={id}><span className={"icon-tile md tone-" + (items[0]!.pluginId === "reading" ? "reading" : "listening")}><Icon name={items[0]!.pluginId === "reading" ? "book" : "headphones"} size={17} /></span><div><span className="sample-label">{t("review.dueGroup", { section: sectionLabel(items[0]!.pluginId), count: items.length })}</span><h2>{items[0]!.prompt}</h2><p>{t("review.lastResultLabel")}{items[0]!.lastResult === "correct" ? t("review.lastCorrect") : t("review.lastRetry")} · <span className={"review-streak" + (items[0]!.streak >= 3 ? " is-milestone" : "")}>{t("review.streak", { count: items[0]!.streak })}</span></p></div><button className="button button-outline button-small" onClick={() => onStart(id, items.map((item) => item.questionId))}>{t("review.start")} <Icon name="arrow" size={14} /></button></article>)}</div> : <div className="empty-state is-clear"><Icon name="circle-check" /><h2>{t("review.emptyTitle")}</h2><p>{t("review.emptyBody")}</p></div>}
  </div>;
}
function LibraryPage({ section, data, recordCount = 0, onViewRecords, onStart }: { section: "reading" | "listening"; data: BootstrapData; recordCount?: number; onViewRecords?: () => void; onStart: (id: string, sharedName?: string) => void }) {
  const activities = useMemo(() => data.activities.filter((item) => item.pluginId === section), [data.activities, section]);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [level, setLevel] = useState<0 | 1 | 2 | 3>(0);
  const [part, setPart] = useState<0 | 1 | 2 | 3 | 4>(0);
  const [limit, setLimit] = useState(20);
  useEffect(() => { setLimit(20); setPart(0); }, [section]);
  useEffect(() => setLimit(20), [query, level, part]);
  const levels = useMemo(() => new Set(activities.map((item) => item.difficulty)), [activities]);
  const filtering = part !== 0 || level !== 0 || query.trim() !== "";
  const filtered = useMemo(() => {
    const keyword = query.trim().toLowerCase();
    return activities.filter((item) => (level === 0 || item.difficulty === level) && (part === 0 || item.part === part) && (!keyword || item.title.toLowerCase().includes(keyword) || item.description.toLowerCase().includes(keyword)));
  }, [activities, level, part, query]);
  const visible = filtered.slice(0, limit);
  const resetFilters = () => { setPart(0); setLevel(0); setQuery(""); searchInputRef.current?.focus(); };
  return <div className="page-content library-page">
    <header className="library-heading">
      <div className="library-heading-title">
        <span className={"icon-tile md tone-" + section}><Icon name={section === "reading" ? "book" : "headphones"} size={19} /></span>
        <h1>{t("library.heading", { section: sectionLabel(section) })}</h1>
      </div>
      {onViewRecords && (
        <button type="button" className="button button-outline button-small library-records-button" onClick={onViewRecords}>
          <Icon name="file" size={14} />
          <span>{t("library.viewListeningRecords")}</span>
          {recordCount > 0 && <span className="small-count">{recordCount}</span>}
        </button>
      )}
    </header>
    <div className="library-toolbar">
      <div className="search-field">
        <Icon name="search" size={17} />
        <input ref={searchInputRef} type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder={t("library.searchPlaceholder")} aria-label={t("library.searchAria")} />
        {query && <button type="button" className="search-clear" aria-label={t("library.clearSearch")} title={t("library.clearSearch")} onClick={() => { setQuery(""); searchInputRef.current?.focus(); }}><Icon name="close" size={13} /></button>}
      </div>
      <div className="library-select">
        <select aria-label={t("library.partFilter")} value={part} data-active={part !== 0 ? "" : undefined} onChange={(event) => setPart(Number(event.target.value) as typeof part)}>
          <option value={0}>{t("library.allParts")}</option>
          {partOptions(section).map((value) => <option key={value} value={value}>{partLabel[section][value]}</option>)}
        </select>
      </div>
      <div className="library-select">
        <select aria-label={t("library.levelFilter")} value={level} data-active={level !== 0 ? "" : undefined} onChange={(event) => setLevel(Number(event.target.value) as typeof level)}>
          <option value={0}>{t("library.allLevels")}</option>
          {([1, 2, 3] as const).filter((value) => levels.has(value)).map((value) => <option key={value} value={value}>{difficultyLabel(value)}</option>)}
        </select>
      </div>
      <div className="library-summary">
        <span className="library-count" role="status">{t("library.count", { count: filtered.length })}</span>
        {filtering && <button type="button" className="text-action" onClick={resetFilters}>{t("library.clearFilters")}</button>}
      </div>
    </div>
    {!activities.length ? <div className="empty-state"><Icon name="file" /><h2>{t("library.emptyNone", { section: sectionLabel(section) })}</h2><p>{t("library.emptyNoneNote")}</p></div>
      : !filtered.length ? <div className="empty-state"><Icon name="search" /><h2>{t("library.emptyMatch")}</h2><p>{t("library.emptyMatchNote")}</p></div>
      : <>
        <div className="library-list">
          {visible.map((item) => {
            const title = section === "listening" && item.part
              ? item.title.replace(new RegExp(`^(?:\\d+\\.\\s*)?P${item.part}\\s+`, "i"), "")
              : item.title;
            const segment = item.part ? partLabel[section][item.part] : undefined;
            const details = descriptionDetails(item.description, segment);
            const metadata = [segment, ...details, t("common.minutes", { count: item.minutes }), t("common.questions", { count: item.questionCount }), difficultyLabel(item.difficulty)];
            return <article className="library-row" key={item.id}>
              <h2 className="library-title">{title}{item.sample && <span className="sample-chip">{t("library.sample")}</span>}</h2>
              <p className="library-meta">{metadata.filter(Boolean).join(" · ")}</p>
              <button type="button" className="library-open" onClick={(event) => {
                const name = sharedElementName(item.id);
                shareElement(event.currentTarget.closest(".library-row")?.querySelector(".library-title") ?? null, name);
                onStart(item.id, name);
              }} aria-label={t("library.startAria", { title })}>{t("library.start")} <Icon name="arrow" size={15} /></button>
            </article>;
          })}
        </div>
        {filtered.length > limit && <div className="load-more"><button className="button button-soft" onClick={() => setLimit((value) => value + 20)}>{t("library.loadMore", { count: filtered.length - limit })}</button></div>}
      </>}
  </div>;
}
function ProfilePage({ data, onAttempt, onRequestDelete, onViewReadingRecords, onViewListeningRecords, busy, error, onSave, pendingAttempt, deletingAttemptId }: {
  data: BootstrapData;
  onAttempt: (id: string) => void;
  onRequestDelete: (request: DeleteRecordRequest) => void;
  onViewReadingRecords: () => void;
  onViewListeningRecords: () => void;
  busy: boolean;
  error: string;
  onSave: (value: Omit<BootstrapData["profile"], "id" | "updatedAt">) => Promise<boolean>;
  pendingAttempt: string;
  deletingAttemptId: string;
}) {
  const [{ value: form, saved }, updateForm] = useReducer(goalFormReducer, { value: data.profile, dirty: false, saved: false });
  useEffect(() => {
    updateForm({ type: "sync", value: data.profile });
  }, [data.profile]);

  async function saveGoals(event: FormEvent) {
    event.preventDefault();
    if (busy || saved) return;
    if (await onSave({ ...form, setupComplete: true })) updateForm({ type: "saved", value: form });
  }

  const total = data.attempts.reduce((sum, item) => sum + item.total, 0);
  const correct = data.attempts.reduce((sum, item) => sum + item.score, 0);
  const hasReadingAttempts = data.attempts.some((item) => item.pluginId === "reading");
  const hasListeningAttempts = data.attempts.some((item) => item.pluginId === "listening");
  return <div className="page-content"><PageHeader eyebrow="Profile" title={t("profile.title")} subtitle={t("profile.subtitle")} />
    <section className="profile-form profile-edit learning-goals" aria-labelledby="learning-goals-title">
      <div><h2 id="learning-goals-title">{t("profile.goals")}</h2><p className="profile-note">{t("profile.goalsNote")}</p></div>
      <ProfileForm value={form} busy={busy} saved={saved} error={error} onChange={(value) => updateForm({ type: "change", value })} onSubmit={(event) => void saveGoals(event)} />
    </section>
    <div className="data-grid entrance"><DataStat label={t("profile.recentCorrect")} value={correct + " / " + total} icon="circle-check" tone="tone-reading" /><DataStat label={t("profile.recentAccuracy")} value={total ? percent(correct, total) + "%" : t("profile.noRecord")} icon="chart" /><DataStat label={t("profile.dueReviews")} value={t("profile.dueCount", { count: data.dueReviews })} icon="repeat" tone="tone-review" /></div>
    <section className="profile-evidence"><div className="section-heading"><h2>{t("profile.evidence")}</h2><span className="mode-pill">{t("profile.freshFirst")}</span></div>
      {data.evidence.length ? <div className="evidence-list">{data.evidence.map((item) => <article className="evidence-row" key={item.pluginId + ":" + item.skillTag}><strong>{skillName(data.skillLabels, item.skillTag)}</strong><span>{t("profile.evidenceMeta", { section: sectionLabel(item.pluginId), correct: item.recentIndependentCorrect ?? 0, samples: item.recentIndependentSamples ?? 0, hinted: item.recentHinted ?? 0 })}</span><div className="evidence-meter"><i style={{ width: percent(item.recentIndependentCorrect ?? 0, item.recentIndependentSamples ?? 0) + "%" }} /></div><span className="confidence">{item.evidenceStatus === "insufficient" ? t("profile.insufficient") : confidenceLabel(item.confidence)}{item.userConfirmedCause ? " · " + causeLabel(item.userConfirmedCause) : ""}</span></article>)}</div> : <div className="empty-callout"><Icon name="chart" /><div className="empty-callout-copy"><strong>{t("profile.emptyEvidence")}</strong><p>{t("profile.emptyEvidenceNote")}</p></div></div>}
    </section>
    <section className="profile-attempts"><div className="section-heading"><h2>{t("profile.recentAttempts")}</h2><div className="inline-actions">{hasReadingAttempts && <button type="button" className="text-action" onClick={onViewReadingRecords}>{t("profile.viewReadingRecords")} <Icon name="arrow" size={14} /></button>}{hasListeningAttempts && <button type="button" className="text-action" onClick={onViewListeningRecords}>{t("profile.viewListeningRecords")} <Icon name="arrow" size={14} /></button>}<span className="small-count">{t("profile.submittedCount", { count: data.attempts.length })}</span></div></div>
      {data.attempts.length ? <div className="attempt-list">{data.attempts.map((item) => {
        const isReading = item.pluginId === "reading";
        const isDeleting = deletingAttemptId === item.attemptId;
        const label = sectionLabel(item.pluginId) + " · " + modeLabel(item.mode);
        const dateText = new Date(item.submittedAt).toLocaleDateString(localeTag());
        return <div className="attempt-row" key={item.attemptId}>
          <span className={"icon-tile sm tone-" + (isReading ? "reading" : "listening")}><Icon name={isReading ? "book" : "headphones"} size={15} /></span>
          <span className="attempt-date">{dateText}</span>
          <span>{label}</span>
          <strong className="attempt-result">{item.score} / {item.total}</strong>
          <div className="attempt-actions">
            <button type="button" className="text-action" onClick={() => onAttempt(item.attemptId)} disabled={busy || isDeleting}>{pendingAttempt === item.attemptId ? t("home.opening") : t("home.viewReview")}</button>
            <button type="button" className="icon-danger-button" aria-label={t(isReading ? "readingRecords.deleteAria" : "listeningRecords.deleteAria", { title: label })} title={t("listeningRecords.delete")} disabled={busy || isDeleting} onClick={() => onRequestDelete({
              id: item.attemptId,
              title: label,
              summary: `${item.score} / ${item.total} · ${dateText}`,
              confirmTitle: t(isReading ? "readingRecords.confirmTitle" : "listeningRecords.confirmTitle"),
              confirmBody: t(isReading ? "readingRecords.confirmBody" : "listeningRecords.confirmBody"),
            })}><Icon name="trash" size={14} /></button>
          </div>
        </div>;
      })}</div> : <div className="empty-state compact-empty"><Icon name="file" /><h2>{t("profile.emptyAttempts")}</h2><p>{t("profile.emptyAttemptsNote")}</p></div>}
    </section>
  </div>;
}
function DataStat({ label, value, icon, tone }: { label: string; value: string; icon?: IconName; tone?: string }) { return <div className="data-stat">{icon && <span className={"icon-tile md " + (tone ?? "")}><Icon name={icon} /></span>}<div><span>{label}</span><strong>{value}</strong></div></div>; }
function ProfileForm({ value, busy, saved, error, onChange, onSubmit }: { value: GoalForm; busy: boolean; saved: boolean; error: string; onChange: (value: GoalForm) => void; onSubmit: (event: FormEvent) => void }) {
  const bands = Array.from({ length: 17 }, (_, index) => (index + 2) / 2);
  return <form className="profile-form-inner" onSubmit={onSubmit} aria-busy={busy}><fieldset className="profile-form-fields" disabled={busy}><div className="form-grid">
    <label className="field"><span>{t("profile.goalListening")}</span><select className="input" value={value.targetListening} onChange={(event) => onChange({ ...value, targetListening: Number(event.target.value) })}>{bands.map((score) => <option key={score} value={score}>{score.toFixed(1)}</option>)}</select></label>
    <label className="field"><span>{t("profile.goalReading")}</span><select className="input" value={value.targetReading} onChange={(event) => onChange({ ...value, targetReading: Number(event.target.value) })}>{bands.map((score) => <option key={score} value={score}>{score.toFixed(1)}</option>)}</select></label>
    <label className="field"><span>{t("profile.examDate")}</span><input className="input" type="date" required value={value.examDate} onChange={(event) => onChange({ ...value, examDate: event.target.value })} /></label>
    <label className="field"><span>{t("profile.dailyMinutes")}</span><select className="input" value={value.dailyMinutes} onChange={(event) => onChange({ ...value, dailyMinutes: Number(event.target.value) })}>{[15, 20, 30, 45, 60, 90, 120, 180].map((minutes) => <option key={minutes} value={minutes}>{t("profile.minutesOption", { count: minutes })}</option>)}</select></label>
  </div></fieldset><div className="profile-form-actions"><p className={"profile-save-feedback" + (error ? " is-error" : "")} role={error ? "alert" : "status"}>{busy ? t("profile.saving") : error || (saved ? t("toast.goalSaved") : "")}</p><button type="submit" className="button button-primary" disabled={busy || saved}>{busy ? t("profile.saveBusy") : saved ? t("profile.savedButton") : t("profile.save")} <Icon name={saved ? "circle-check" : "arrow"} size={15} /></button></div></form>;
}
function SettingsPage({ account, onAvatarChange, onLogout, themeMode, onThemeChange }: { account: Account; onAvatarChange: (version: string | null) => void; onLogout: () => void; themeMode: ThemeMode; onThemeChange: (mode: ThemeMode, origin: MotionOrigin) => void }) {
  const { locale, setLocale } = useI18n();
  return <div className="page-content"><AccountPanel account={account} onAvatarChange={onAvatarChange} onLogout={onLogout} />
    <section className="profile-form profile-edit"><div><h2>{t("settings.interface")}</h2><p className="profile-note">{t("settings.interfaceNote")}</p></div>
      <div className="field"><span id="language-group-label">{t("settings.language")}</span><div className="segmented-control is-pair" style={{ "--seg-index": locale === "en" ? 1 : 0 } as CSSProperties} role="radiogroup" aria-labelledby="language-group-label">{(["zh", "en"] as const).map((value) => { const selected = locale === value; return <button key={value} type="button" role="radio" aria-checked={selected} className={"segmented-option" + (selected ? " is-active" : "")} onClick={() => setLocale(value)}><span>{t(value === "zh" ? "settings.languageZh" : "settings.languageEn")}</span></button>; })}</div><p className="profile-note">{t("settings.languageNote")}</p></div>
      <div className="field"><span id="theme-group-label">{t("settings.appearance")}</span><div className="segmented-control" style={{ "--seg-index": Math.max(0, themeOptions.findIndex((option) => option.value === themeMode)) } as CSSProperties} role="radiogroup" aria-labelledby="theme-group-label">{themeOptions.map((option) => { const selected = themeMode === option.value; return <button key={option.value} type="button" role="radio" aria-checked={selected} className={"segmented-option" + (selected ? " is-active" : "")} onClick={(event) => onThemeChange(option.value, buttonOrigin(event))}><Icon name={option.icon} size={14} /><span>{t(option.labelKey)}</span></button>; })}</div></div>
    </section>
    <MemoryPanel />
    <UsagePanel />
  </div>;
}

function CoachDrawer({ activity, question, draft, result, data, lines, loading, error, leaving, onClose, onSend, onRetry }: {
  activity: PublicActivity; question: PublicActivity["questions"][number]; draft: AnswerDraft; result?: AttemptResult; data: BootstrapData; lines: CoachLine[]; loading: boolean; error: string; leaving: boolean; onClose: () => void; onSend: (text: string) => void; onRetry?: () => void;
}) {
  const { locale } = useI18n();
  const [input, setInput] = useState("");
  const [contextOpen, setContextOpen] = useState(false);
  const [suggestion, setSuggestion] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  const response = result?.responses.find((item) => item.questionId === question.id);
  const task = draft.taskId ? data.plan.find((item) => item.id === draft.taskId) : undefined;
  const related = data.evidence.filter((item) => question.skillTags.includes(item.skillTag));
  const part = activity.examParts?.find((item) => item.questionIds.includes(question.id));
  const source = activity.passage?.text ?? activity.passages?.find((item) => item.id === part?.passageId)?.text ?? t("coach.listeningSource");
  const priorErrors = data.attempts.reduce((sum, attempt) => sum + attempt.responses.filter((item) => !item.correct && item.skillTags.some((tag) => question.skillTags.includes(tag))).length, 0);
  useEffect(() => { list.current?.scrollTo({ top: list.current.scrollHeight, behavior: reducedMotion() ? "auto" : "smooth" }); }, [lines, error]);
  function send(text: string) { const message = text.trim(); if (!message || loading || !data.aiConfigured) return; onSend(message); setInput(""); setSuggestion(false); }
  return <aside className={"coach-drawer" + (leaving ? " is-leaving" : "")} aria-label={t("coach.aria")} inert={leaving}>
    <header className="coach-header"><h2><Icon name="sparkle" />{t("coach.title")}</h2><button className="icon-button" aria-label={t("coach.close")} onClick={onClose}><Icon name="close" /></button></header>
    <div className="coach-context"><div className="coach-context-line"><strong>{t("coach.currentMaterial")}</strong>{activity.title}</div><div className="coach-context-line"><strong>{t("coach.currentQuestion")}</strong>{question.prompt}</div><button className="coach-context-button" onClick={() => setContextOpen((value) => !value)}><Icon name="file" size={14} />{contextOpen ? t("coach.collapseContext") : t("coach.expandContext")}</button>
      {contextOpen && <div className="coach-context-detail">{t("coach.modeLabel")}{result ? t("coach.mode.submitted") : draft.mode === "mock" ? t("coach.mode.mock") : t("coach.mode.practising")}<br />{t("coach.task", { task: task ? task.title + " · " + taskReason(task, locale) : t("coach.selfPractice") })}<br />{t("coach.goals", { listening: data.profile.targetListening.toFixed(1), reading: data.profile.targetReading.toFixed(1), minutes: data.profile.dailyMinutes })}<br />{t("coach.currentAnswer", { answer: draft.answers[question.id] || t("coach.unanswered") })}<br />{t("coach.hintsLabel")}{draft.hintedQuestionIds.length ? t("coach.hintsUsed", { count: draft.hintedQuestionIds.length }) : t("coach.noHints")}<br />{t("coach.relatedSkills", { skills: question.skillTags.map((item) => skillName(data.skillLabels, item)).join(t("common.listSeparator")) })}<br />{t("coach.priorErrors", { count: priorErrors })}<br />{t("coach.evidence", { evidence: related.length ? related.map((item) => t("coach.evidenceItem", { skill: skillName(data.skillLabels, item.skillTag), correct: item.independent, total: item.total })).join(t("common.sentenceSeparator")) : t("coach.noEvidence") })}<br />{t("coach.resultLabel")}{response ? response.correct ? t("coach.result.correct") : t("coach.result.wrong") : t("coach.result.pending")}<br />{t("coach.excerpt", { excerpt: source.slice(0, 360) + (source.length > 360 ? "…" : "") })}</div>}
    </div>
    <div className="coach-intro">{t("coach.intro")}</div>
    <div className="coach-messages" ref={list}>{lines.length ? lines.map((line) => <div className={"coach-message " + line.role} key={line.id}>{line.role === "assistant" && <span className="coach-bot-mark"><Icon name="sparkle" size={14} /></span>}<div className="coach-bubble">{line.text}</div></div>) : loading ? <div className="coach-message assistant"><span className="coach-bot-mark"><Icon name="sparkle" size={14} /></span><div className="coach-bubble">{t("coach.loading")}</div></div> : <p className="coach-empty">{t("coach.empty").split("\n").map((line, index) => <span key={line}>{index > 0 && <br />}{line}</span>)}</p>}
      {loading && lines.length > 0 && <div className="coach-message assistant"><span className="coach-bot-mark"><Icon name="sparkle" size={14} /></span><div className="coach-bubble">{t("coach.thinking")}<span className="typing-dots" aria-hidden="true"><i /><i /><i /></span></div></div>}
      {!data.aiConfigured && <div className="coach-setup">{t("coach.unavailable")}</div>}
      {response && !response.correct && <div className="coach-suggestions"><button className="suggestion-button" onClick={() => setSuggestion(true)}><Icon name="sparkle" size={14} />{t("coach.reviewMistake")}</button></div>}
      {suggestion && <div className="coach-suggestions"><button className="suggestion-button" onClick={() => send(t("coach.analyzePrompt"))} disabled={!data.aiConfigured || loading}><Icon name="sparkle" size={14} />{t("coach.analyzeEvidence")}</button></div>}
      {error && <div className="coach-error" role="alert">{error}{onRetry && <button className="text-action" onClick={onRetry} disabled={loading}>{t("coach.retry")}</button>}</div>}
    </div>
    <form className="coach-composer" onSubmit={(event) => { event.preventDefault(); send(input); }}><textarea value={input} onChange={(event) => setInput(event.target.value)} placeholder={data.aiConfigured ? t("coach.placeholder") : t("coach.placeholderUnavailable")} disabled={!data.aiConfigured || loading} /><button className="coach-send" aria-label={t("coach.send")} disabled={!input.trim() || !data.aiConfigured || loading}><Icon name="send" size={16} /></button></form>
  </aside>;
}
