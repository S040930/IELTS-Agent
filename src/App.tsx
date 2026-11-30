import { MemoryPanel } from "./components/MemoryPanel.js";
import { useCallback, useEffect, useMemo, useReducer, useRef, useState, type CSSProperties, type FormEvent, type ReactNode } from "react";
import type { Account } from "./shared/accounts.js";
import { activitySummary, type ActivityMode, type AnswerDraft, type AttemptResult, type BootstrapData, type CoachMessage, type PlanTask, type PublicActivity, type Section } from "./shared/domain.js";
import { api, ApiError, setRequestAccount, setUnauthorizedHandler } from "./services/api.js";
import { startPlanPolling } from "./services/plan-polling.js";
import { goalFormReducer, type GoalForm } from "./services/goal-form.js";
import { Icon, type IconName } from "./components/Icon.js";
import { SpeakingPage } from "./components/SpeakingPage.js";
import { LoginView } from "./components/LoginView.js";
import { AccountAvatar, AccountPanel } from "./components/AccountPanel.js";
import { UsagePanel } from "./components/UsagePanel.js";
import { ExamPreparation, type Preparation } from "./components/ExamPreparation.js";
import { buttonOrigin, clearSharedElements, createMotionController, reducedMotion, sharedElementName, shareElement, type MotionOrigin } from "./services/motion.js";
import { HomeProgress, useCompletionFeedback, type CompletedTask } from "./components/home-feedback.js";
import { usePresence } from "./components/use-presence.js";
import { useToastPresence } from "./components/use-toast-presence.js";

type Page = "speaking" | "home" | "listening" | "reading" | "mock" | "review" | "profile" | "settings" | "workspace" | "preparation";
type Session = { activity: PublicActivity; draft: AnswerDraft; result?: AttemptResult };
type CoachLine = { role: "user" | "assistant"; text: string; id: string };
type NavTone = "accent" | "listening" | "reading" | "speaking" | "mock" | "review" | "neutral";
type NavItem = { page: Page; label: string; icon: IconName; tone: NavTone };
const todayNav: NavItem = { page: "home", label: "今日", icon: "home", tone: "accent" };
const navGroups: Array<{ id: string; label: string; items: NavItem[] }> = [
  { id: "practice", label: "练习", items: [
    { page: "listening", label: "听力", icon: "headphones", tone: "listening" },
    { page: "reading", label: "阅读", icon: "book", tone: "reading" },
    { page: "speaking", label: "口语", icon: "mic", tone: "speaking" },
    { page: "mock", label: "模考", icon: "file", tone: "mock" },
    { page: "review", label: "复习", icon: "repeat", tone: "review" },
  ] },
  { id: "mine", label: "我的", items: [
    { page: "profile", label: "画像", icon: "chart", tone: "neutral" },
    { page: "settings", label: "设置", icon: "settings", tone: "neutral" },
  ] },
];
const sectionLabel: Record<Section, string> = { listening: "听力", reading: "阅读", vocabulary: "词汇" };
const difficultyLabel: Record<1 | 2 | 3, string> = { 1: "基础", 2: "进阶", 3: "挑战" };
const partLabel: Record<"reading" | "listening", Record<number, string>> = {
  listening: { 1: "Part 1", 2: "Part 2", 3: "Part 3", 4: "Part 4" },
  reading: { 1: "Passage 1", 2: "Passage 2", 3: "Passage 3" },
};
const partOptions = (section: "reading" | "listening") => section === "reading" ? [1, 2, 3] as const : [1, 2, 3, 4] as const;
const coachKey = (id: string) => "coach-" + id;
const railHiddenKey = "ielts-rail-hidden";
const errorMessage = (value: unknown) => value instanceof Error ? value.message : "刚才没有完成，请重试。";
/* 插件未登记中文标签时的兜底：reading.true-false-not-given → True False Not Given */
const questionTypeNames: Record<string, string> = {
  completion: "填空题", "note-completion": "笔记填空", "table-completion": "表格填空", "sentence-completion": "句子填空",
  "summary-completion": "摘要填空", "flowchart-completion": "流程图填空", "short-answer": "简答题",
  "multiple-choice": "单选题", "multiple-select": "多选题", "matching": "匹配题", "matching-information": "段落信息匹配",
  "heading-matching": "段落标题匹配", "tfng": "判断题", "true-false-not-given": "判断题", "ynng": "观点判断题",
  "map-labelling": "地图标注", "diagram-labelling": "示意图标注", "classification": "分类题",
};
const skillName = (labels: Record<string, string>, tag: string) =>
  labels[tag] ?? questionTypeNames[tag.replace(/^[a-z]+\./, "")] ?? tag.replace(/^[a-z]+\./, "").replace(/[-_]+/g, " ").replace(/\b[a-z]/g, (letter) => letter.toUpperCase());
const percent = (value: number, total: number) => total ? Math.round(value / total * 100) : 0;
const taipeiToday = () => new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Taipei" });
const monthDay = (date: string) => new Intl.DateTimeFormat("zh-CN", { month: "long", day: "numeric", weekday: "long" }).format(new Date(date + "T12:00:00"));
const themeKey = "ielts-theme";
type ThemeMode = "system" | "light" | "dark";
const themeOptions: Array<{ value: ThemeMode; label: string; icon: IconName }> = [
  { value: "system", label: "跟随系统", icon: "monitor" },
  { value: "light", label: "浅色", icon: "sun" },
  { value: "dark", label: "深色", icon: "moon" },
];
const isDarkTheme = (mode: ThemeMode) => mode === "dark" || (mode === "system" && window.matchMedia("(prefers-color-scheme: dark)").matches);
/* 与 index.html 的防闪烁脚本保持同一解析算法，两处需同步修改 */
const applyTheme = (mode: ThemeMode) => {
  const dark = isDarkTheme(mode);
  if (dark) document.documentElement.dataset.theme = "dark";
  else delete document.documentElement.dataset.theme;
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", dark ? "#0a0d13" : "#eaeef6");
  return dark;
};

/* ===== hash 路由 =====
   应用内导航通过 navigate 更新状态，并写入不会触发 hashchange 的历史记录；
   hashchange 只作为浏览器侧（后退/前进/深链）的唯一入口。 */
const routablePages: ReadonlySet<string> = new Set(["home", "listening", "reading", "speaking", "mock", "review", "profile", "settings", "workspace", "preparation"]);
const parseHash = (hash: string): Page | undefined => {
  const name = hash.replace(/^#\/?/, "").split("/")[0];
  return routablePages.has(name) ? name as Page : undefined;
};

const accountChangedKey = "ielts-account-changed";

function notifyAccountChange() {
  try { localStorage.setItem(accountChangedKey, String(Date.now())); } catch { /* Storage is optional. */ }
}

export function App() {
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

  if (account === undefined) return <div className="loading-shell" aria-busy="true"><main className="skeleton-main"><span className="skeleton skeleton-heading" /><p className="loading-caption">正在检查登录状态…</p></main></div>;
  if (!account) return <LoginView initialError={error} onSubmit={async (credentials) => {
    const session = credentials.mode === "register"
      ? await api.register(credentials.username, credentials.email, credentials.password)
      : await api.login(credentials.identifier, credentials.password);
    if (!session.account) throw new Error("会话尚未建立，请重试。");
    setRequestAccount(session.account.id);
    setAccount(session.account);
    notifyAccountChange();
  }} />;
  return <LearningApp account={account} onAvatarChange={(avatarVersion) => {
    setAccount((current) => current?.id === account.id ? { ...current, avatarVersion: avatarVersion ?? undefined } : current);
  }} />;
}

function LearningApp({ account, onAvatarChange }: { account: Account; onAvatarChange: (version: string | null) => void }) {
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
  const [failedMessage, setFailedMessage] = useState("");
  const [questionId, setQuestionId] = useState("");
  const [toast, setToast] = useState("");
  const [error, setError] = useState("");
  const notice = useToastPresence(error, toast);
  const [busy, setBusy] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [pendingAttempt, setPendingAttempt] = useState("");
  const [bootToken, setBootToken] = useState(0);
  const [exitPromptToken, setExitPromptToken] = useState(0);
  const [showScrollTop, setShowScrollTop] = useState(false);
  const scrollTopPresence = usePresence(showScrollTop && !coachOpen && page !== "workspace" && page !== "preparation");
  const [themeMode, setThemeMode] = useState<ThemeMode>(() => {
    const stored = localStorage.getItem(themeKey);
    return stored === "light" || stored === "dark" ? stored : "system";
  });
  const [resolvedDark, setResolvedDark] = useState<boolean>(() => isDarkTheme((() => {
    const stored = localStorage.getItem(themeKey);
    return stored === "light" || stored === "dark" ? stored : "system";
  })()));
  const loaded = useRef(false);
  const performing = useRef(false);
  const coachSending = useRef(false);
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
  useEffect(() => () => motion.cancel(), [motion]);

  useEffect(() => {
    const media = window.matchMedia("(prefers-color-scheme: dark)");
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
          else setError("练习草稿暂时无法恢复：" + errorMessage(resumed.reason));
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
    showPage(next, false, options?.change);
  }, [showPage]);

  const startActivity = useCallback(async (id: string, mode: ActivityMode = "practice", taskId?: string, reviewIds?: string[], questionIds?: string[], sharedName?: string) => {
    const activity = data?.activities.find((item) => item.id === id);
    if (!activity) { setError("找不到练习材料，请刷新题库后重试。"); return; }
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
      setToast("目标已保存。");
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
      setCoachOpen(false); setToast("练习已保存：" + result.score + " / " + result.total + " 题答对。");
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
      setToast("错因已记下，明日计划会参考这条证据。");
    });
    return Boolean(value);
  }, [perform, applyData]);

  const openAttempt = useCallback(async (attemptId: string) => {
    setPendingAttempt(attemptId);
    const value = await perform(() => api.resumeAttempt(attemptId));
    setPendingAttempt("");
    if (!value?.result || !value.activity) return;
    const { activity, result } = value;
    navigate("workspace", { change: () => {
      setWorkspaceReturnPage("profile");
      setSession({ activity, draft: result, result });
      setQuestionId(activity.questions[0]?.id ?? "");
      setToast("");
      setCoachOpen(false);
      setCoachLines([]);
    } });
  }, [navigate, perform]);

  const confirmPlanProposal = useCallback(async (id: string) => {
    await perform(() => api.confirmPlanProposal(id), (updated) => {
      applyData(updated);
      setToast(updated.planProposal.status === "failed" ? updated.planProposal.error ?? "锁定任务后方案需要重新规划。" : "已按 AI 建议更新未锁定任务。");
    });
  }, [perform, applyData]);

  const dismissPlanProposal = useCallback(async (id: string) => {
    await perform(() => api.dismissPlanProposal(id), (updated) => { applyData(updated); setToast("已保留当前学习计划。"); });
  }, [perform, applyData]);

  const retryPlanProposal = useCallback(async () => {
    await perform(() => api.retryPlanProposal(), applyData);
  }, [perform, applyData]);

  const loadHistory = useCallback(async () => {
    if (!session) return;
    setCoachLoading(true);
    try {
      const value = await api.coachHistory(coachKey(session.draft.attemptId));
      setCoachLines(value.messages.map((item: CoachMessage) => ({ id: item.id, role: item.role, text: item.text })));
      setCoachError(""); setFailedMessage("");
    } catch (reason) { setCoachError(errorMessage(reason)); }
    finally { setCoachLoading(false); }
  }, [session]);

  const sendCoach = useCallback(async (message: string) => {
    // A ref guard stops a double Enter/click before the loading state has rendered.
    if (coachSending.current || !session || !questionId || !data?.aiConfigured) return;
    coachSending.current = true;
    setCoachLoading(true); setCoachError(""); setFailedMessage("");
    setCoachLines((current) => [...current, { id: crypto.randomUUID(), role: "user", text: message }]);
    try {
      const value = await api.askCoach(coachKey(session.draft.attemptId), session.activity.id, questionId, session.draft.attemptId, message);
      setCoachLines((current) => [...current, { id: value.message.id, role: "assistant", text: value.message.text }]);
    } catch (reason) { setCoachError(errorMessage(reason)); setFailedMessage(message); }
    finally { coachSending.current = false; setCoachLoading(false); }
  }, [data?.aiConfigured, questionId, session]);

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
    <p className="loading-caption" role="status">{error || "正在打开你的学习空间…"}</p>
    {error && <button className="button button-outline button-small" onClick={() => { setError(""); setBootToken((value) => value + 1); }}>重新加载</button>}
  </div>;
  const today = taipeiToday();
  const todayTasks = data.plan.filter((task) => task.date === today && task.status !== "expired");
  const currentQuestion = session?.activity.questions.find((item) => item.id === questionId) ?? session?.activity.questions[0];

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
          <span className="brand-name">不学雅思</span>
        </div>
        <button className="rail-collapse" type="button" aria-label="收起侧边栏" title="收起侧边栏" onClick={toggleRail}><Icon name="panel-left" size={17} /></button>
      </div>
      <nav className="nav-list nav-primary" aria-label="今日学习">
        <NavButton item={todayNav} active={page === "home"} badge={todayTasks.length ? `${todayTasks.filter((task) => task.status === "done").length}/${todayTasks.length}` : undefined} onClick={() => navigate("home", { change: () => setCoachOpen(false) })} />
      </nav>
      {navGroups.map((group) => <div className="nav-group" key={group.id}>
        <p className="nav-group-label" id={"nav-group-" + group.id}>{group.label}</p>
        <nav className="nav-list" aria-labelledby={"nav-group-" + group.id}>
          {group.items.map((item) => <NavButton key={item.page} item={item} active={page === item.page} badge={item.page === "review" && data.dueReviews > 0 ? (data.dueReviews > 9 ? "9+" : String(data.dueReviews)) : undefined} onClick={() => navigate(item.page, { change: () => setCoachOpen(false) })} />)}
        </nav>
      </div>)}
      <div className="rail-account">
        <AccountAvatar account={account} className="rail-avatar" />
        <span className="rail-account-copy" title={account.username}><strong>{account.username}</strong></span>
        <button className="rail-theme" type="button" aria-label={resolvedDark ? "切换到浅色外观" : "切换到深色外观"} title={resolvedDark ? "切换到浅色外观" : "切换到深色外观"} onClick={(event) => selectTheme(isDarkTheme(requestedTheme.current) ? "light" : "dark", buttonOrigin(event))}><Icon name={resolvedDark ? "sun" : "moon"} size={15} /></button>
        <button className="rail-logout" type="button" aria-label="退出登录" title="退出登录" onClick={() => void logout()}><Icon name="logout" size={15} /></button>
      </div>
    </aside>
    <main className="page-main" key={page} data-transitioned={transitionedPage === page ? "" : undefined}>
      {railHidden && <div className="rail-toolbar"><button className="rail-expand" type="button" aria-label="展开侧边栏" title="展开侧边栏" onClick={toggleRail}><Icon name="menu" size={18} /></button></div>}
      {page === "home" && <HomePage data={data} today={today} tasks={todayTasks} completedTask={completedTask} pageMoving={pageMoving} onCompletion={consumeCompletedTask} onPage={navigate} onTask={startTask} onActivity={(id) => void startActivity(id)} onLock={(task) => void perform(() => api.updatePlan(task.id, { locked: !task.locked }), (updated) => { applyData(updated); setToast(task.locked ? "已解除任务锁定，重新规划时可调整。" : "已锁定任务，重新规划时会保留。"); })} onAttempt={(id) => void openAttempt(id)} pendingAttempt={pendingAttempt} onSetup={() => { navigate("profile"); window.scrollTo({ top: 0, behavior: "instant" }); }} busy={busy} onConfirmProposal={confirmPlanProposal} onDismissProposal={dismissPlanProposal} onRetryProposal={retryPlanProposal} />}
      {(page === "reading" || page === "listening") && <LibraryPage section={page} data={data} onStart={(id, sharedName) => void startActivity(id, "practice", undefined, undefined, undefined, sharedName)} />}
      {page === "speaking" && <SpeakingPage />}
      {page === "mock" && <MockPage data={data} onStart={(section) => void startMock(section)} busy={busy} />}
      {page === "review" && <ReviewPage data={data} onStart={(id, ids) => void startActivity(id, "review", undefined, ids)} />}
      {page === "profile" && <ProfilePage data={data} onAttempt={(id) => void openAttempt(id)} busy={busy} error={error} onSave={saveProfile} pendingAttempt={pendingAttempt} />}
      {page === "settings" && <SettingsPage account={account} onAvatarChange={onAvatarChange} onLogout={() => void logout()} themeMode={themeMode} onThemeChange={selectTheme} />}
      {page === "preparation" && preparation && <ExamPreparation key={preparation.activity.id} preparation={preparation} busy={busy} onBack={() => navigate(workspaceReturnPage, { change: () => { setPreparation(undefined); setError(""); } })} onStart={launchPreparation} />}
      {page === "workspace" && session && <WorkspacePage activeAttemptKey={activeAttemptKey} session={session} plugin={data.plugins.find((item) => item.section === session.activity.pluginId)} skillLabels={data.skillLabels} busy={busy} submitting={submitting} error={error} onBack={goHome} onAnswer={(answers) => setSession((current) => current ? { ...current, draft: { ...current.draft, answers } } : current)} onQuestion={setQuestionId} onSubmit={submit} onCoach={() => { setCoachOpen(true); void loadHistory(); }} onCause={(qid, tag, cause) => confirmCause(session.draft.attemptId, qid, tag, cause)} onAudioInterrupted={(reason) => { if (session.draft.mode === "mock") setSession((current) => current ? { ...current, draft: { ...current.draft, interruption: reason } } : current); }} exitPromptToken={exitPromptToken} />}
    </main>

    {coachPresence.mounted && session && currentQuestion && <CoachDrawer activity={session.activity} question={currentQuestion} draft={session.draft} result={session.result} data={data} lines={coachLines} loading={coachLoading} error={coachError} failedMessage={failedMessage} leaving={coachPresence.leaving} onClose={() => setCoachOpen(false)} onSend={sendCoach} onRetry={() => failedMessage && void sendCoach(failedMessage)} />}
    {notice.message && <div className="toast-region" aria-live="polite">
      <div key={JSON.stringify(notice.message)} className={"toast" + (notice.leaving ? " is-leaving" : "")} role={notice.message.error ? "alert" : "status"} inert={notice.leaving} onAnimationEnd={(event) => { if (event.animationName === "toast-out") notice.finish(); }}>
        <Icon name={notice.message.error ? "close" : "sparkle"} size={16} />{notice.message.text}
        {notice.message.error && <><button className="button button-outline button-small" disabled={busy} onClick={() => void perform(() => api.bootstrap(), applyData)}>核对状态</button><button className="icon-button" aria-label="关闭提示" onClick={() => setError("")}><Icon name="close" size={15} /></button></>}
      </div>
    </div>}
    {scrollTopPresence.mounted && (
      <button
        type="button"
        className={"scroll-top-button" + (notice.message ? " has-toast" : "") + (scrollTopPresence.leaving ? " is-leaving" : "")}
        aria-label="回到顶部"
        title="回到顶部"
        onClick={() => window.scrollTo({ top: 0, behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" })}
      >
        <Icon name="arrow-up" size={15} />
        <span>回到顶部</span>
      </button>
    )}
  </div>;
}

function NavButton({ item, active, onClick, badge }: { item: NavItem; active: boolean; onClick: () => void; badge?: string }) {
  const [display, setDisplay] = useState({ badge, changed: false });
  if (badge !== display.badge) setDisplay({ badge, changed: true });
  return <button className={"nav-button" + (active ? " active" : "")} data-tone={item.tone} aria-label={item.label} title={item.label} onClick={onClick} aria-current={active ? "page" : undefined}>
    <span className="nav-tile" aria-hidden="true"><Icon name={item.icon} size={16} /></span>
    <span className="nav-copy">{item.label}</span>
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
  const emptyTitle = data.planProposal.status === "generating" ? "AI 正在整理你的计划" : planFailed ? "今天的任务还没排好" : "先做一道短练习，计划会从这里开始";
  const emptyNote = planFailed ? "先自主练一份；计划生成后会出现在这里。" : "你可以先做一份阅读练习，计划会结合新的学习记录逐步形成。";
  const planned = tasks.length;
  const donePercent = planned ? Math.round(complete / planned * 100) : 0;
  const plannedMinutes = tasks.reduce((sum, task) => sum + task.minutes, 0);
  const nextTask = tasks.find((task) => task.status !== "done");
  const allDone = planned > 0 && !nextTask;
  const completion = completedTask?.date === today && tasks.some((task) => task.id === completedTask.taskId && task.status === "done") ? completedTask : undefined;
  const { root, feedback, pendingProgress } = useCompletionFeedback(completion, nextTask?.id, pageMoving, onCompletion);
  const startToday = () => nextTask ? onTask(nextTask) : firstReading ? onActivity(firstReading.id) : onPage("reading");
  return <div ref={root} className="page-content">
    <PageHeader eyebrow="Today" title="今日学习" actions={<span className="mode-pill"><Icon name="time" size={14} />{monthDay(today)}</span>} />
    <section className="hero-card entrance">
      <div>
        <p className="hero-kicker"><Icon name="sparkle" size={14} />今天的学习节奏</p>
        <h2>{allDone ? "今天的计划已完成" : planned ? "今天安排了 " + planned + " 项练习" : data.planProposal.status === "generating" ? "AI 正在整理今天的计划" : "今天还没有计划"}</h2>
        <p className="hero-note">{planned ? "预计 " + plannedMinutes + " 分钟，已完成 " + complete + " 项。新证据会用于明天的规划。" : "今天先从一份短练习开始，明天的计划会结合这次的记录。"}</p>
        <div className="hero-actions">
          <button className="button button-primary" onClick={startToday}>{allDone ? (firstReading ? "加练一份阅读" : "浏览阅读题库") : planned ? (complete ? "继续今天的练习" : "开始今日练习") : "开始阅读练习"} <Icon name="arrow" size={15} /></button>
          <button className="button button-outline" onClick={() => onPage("mock")}>完整模考</button>
        </div>
      </div>
      <HomeProgress complete={complete} total={planned} target={donePercent} pending={pendingProgress} animation={feedback?.progress} />
    </section>
    <div className="home-body entrance">
      <div className="home-main">
    <div className="quick-links entrance"><button className="quick-link" onClick={() => onPage("listening")}><span className="icon-tile md tone-listening"><Icon name="headphones" /></span><span><strong>听力练习</strong><small>听取日期、地点与细节</small></span><Icon name="arrow" size={16} /></button><button className="quick-link" onClick={() => onPage("reading")}><span className="icon-tile md tone-reading"><Icon name="book" /></span><span><strong>阅读练习</strong><small>定位依据与同义改写</small></span><Icon name="arrow" size={16} /></button><button className="quick-link" onClick={() => onPage("speaking")}><span className="icon-tile md tone-speaking"><Icon name="mic" /></span><span><strong>口语练习</strong><small>和 AI 考官实时对话</small></span><Icon name="arrow" size={16} /></button></div>
    {!data.profile.setupComplete && <section className="setup-message"><strong>先定一个适合自己的节奏</strong>告诉我目标分数、考试日期和每天能投入的时间，我会据此安排今天的练习。<div style={{ marginTop: 10 }}><button className="button button-outline button-small" onClick={onSetup}>设置学习目标 <Icon name="arrow" size={14} /></button></div></section>}
    <PlanProposalPanel quiet={Boolean(completion || feedback)} proposal={data.planProposal} currentPlan={data.plan} today={today} dailyMinutes={data.profile.dailyMinutes} skillLabels={data.skillLabels} hasPlan={data.plan.some((task) => task.status !== "expired")} busy={busy} onConfirm={onConfirmProposal} onDismiss={onDismissProposal} onRetry={onRetryProposal} />
    <div className="section-heading"><h2>今天的任务 <span className="small-count">{complete}/{tasks.length} 已完成</span></h2><div className="inline-actions"><button className="text-action" onClick={() => onPage("mock")}>查看完整模考 <Icon name="arrow" size={14} /></button></div></div>
    <div className="task-list">{tasks.length ? tasks.map((task, index) => <TaskRow key={task.id} task={task} index={index} featured={task.id === nextTask?.id} celebrating={task.id === feedback?.taskId} waiting={pendingProgress !== undefined && task.id === nextTask?.id} arriving={task.id === feedback?.nextTaskId} onStart={() => onTask(task)} onLock={() => onLock(task)} busy={busy} skillLabels={data.skillLabels} />) :
      <div className="empty-callout"><Icon name="sparkle" /><div className="empty-callout-copy"><strong>{emptyTitle}</strong><p>{emptyNote}</p></div><div className="empty-callout-actions"><button className="button button-outline button-small" onClick={() => onPage("reading")}>去题库选题 <Icon name="arrow" size={14} /></button></div></div>}</div>
    <div className="home-lower">
      <section className="home-lower-block"><h2>最近的听读记录</h2>
        {data.attempts.length ? <div className="attempt-list">{data.attempts.slice(0, 3).map((item) => <div className="attempt-row" key={item.attemptId}><span className={"icon-tile sm tone-" + (item.pluginId === "reading" ? "reading" : "listening")}><Icon name={item.pluginId === "reading" ? "book" : "headphones"} size={15} /></span><span className="attempt-date">{new Date(item.submittedAt).toLocaleDateString("zh-CN")}</span><span>{sectionLabel[item.pluginId]} · {item.mode === "mock" ? "完整模考" : item.mode === "review" ? "错题复习" : "专项练习"}</span><strong className="attempt-result">{item.score} / {item.total}</strong><button type="button" className="text-action" onClick={() => onAttempt(item.attemptId)} disabled={busy}>{pendingAttempt === item.attemptId ? "打开中…" : "查看复盘"}</button></div>)}</div> : <div className="empty-state compact-empty"><Icon name="chart" /><h2>完成第一次练习后，这里会留下记录</h2><p>画像会逐步累积新题表现，不只看一次分数。累计 {answered}/{total}。</p></div>}
      </section>
    </div>
      </div>
      <aside className="home-side">
        {data.profile.setupComplete && <section className="side-card">
          <h3>学习目标</h3>
          <ul className="side-list">
            <li><span className="icon-tile sm"><Icon name="time" size={15} /></span><div><span>每日投入</span><strong>{data.profile.dailyMinutes} 分钟</strong></div></li>
            <li><span className="icon-tile sm tone-listening"><Icon name="headphones" size={15} /></span><div><span>听力目标</span><strong>{data.profile.targetListening.toFixed(1)}</strong></div></li>
            <li><span className="icon-tile sm tone-reading"><Icon name="book" size={15} /></span><div><span>阅读目标</span><strong>{data.profile.targetReading.toFixed(1)}</strong></div></li>
          </ul>
          <button className="text-action" onClick={onSetup}>调整目标 <Icon name="arrow" size={14} /></button>
        </section>}
        <section className="side-card side-card-accent">
          <h3>到期复习</h3>
          <p className="side-figure">{data.dueReviews}<span>道</span></p>
          <p className="side-note">按 1、3、7、14 天的间隔回来，答对后间隔拉长。</p>
          <button className="button button-outline button-small" onClick={() => onPage("review")}>开始复习 <Icon name="arrow" size={14} /></button>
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
    {proposal.status === "generating" && <><strong><span key={proposal.id} className={proposal.recoverable ? undefined : "proposal-generating"}><Icon name="sparkle" size={16} /></span>{proposal.recoverable ? "计划生成可能已中断" : "AI 正在整理个性化计划"}</strong><p>{proposal.recoverable ? "等待时间较长，你可以手动恢复规划。已有计划仍然保留。" : "你可以继续学习；完成后会在这里显示调整建议。"}</p>{proposal.recoverable && <button className="button button-outline button-small" onClick={onRetry} disabled={busy}>恢复规划</button>}</>}
    {proposal.status === "failed" && <><strong><Icon name="close" size={16} />暂时无法生成新计划</strong><p>{proposal.error ?? "AI 规划暂不可用，请稍后重试。"} {hasPlan ? "当前已确认的计划仍然保留。" : "你可以先自主练习，之后再重试生成计划。"}</p><button className="button button-outline button-small" onClick={onRetry} disabled={busy}>重试规划</button></>}
    {proposal.status === "ready" && <div className={"proposal-content" + (appearance.entering ? " is-entering" : "")}>
      <strong><Icon name="sparkle" size={16} />AI 学习计划建议</strong>
      <p>先查看今天的小题组、预计用时和训练重点。确认后今天的计划固定；本日新产生的学习证据会用于明日规划。</p>
      <ProposalSchedule proposal={proposal} currentPlan={currentPlan} today={today} dailyMinutes={dailyMinutes} skillLabels={skillLabels} />
      {proposal.changes.length > 0 && <p className="plan-change-summary">相较当前计划：新增 {proposal.changes.filter((item) => item.kind === "added").length} 项 · 调整 {proposal.changes.filter((item) => item.kind === "updated").length} 项 · 移除 {proposal.changes.filter((item) => item.kind === "removed").length} 项</p>}
      <div className="plan-proposal-actions"><button className="button button-primary button-small" onClick={() => proposal.id && onConfirm(proposal.id)} disabled={busy || !proposal.id}>{busy ? "处理中…" : proposal.changes.length ? "确认并应用今天的计划" : "确认今天的计划"}</button><button className="button button-outline button-small" onClick={() => proposal.id && onDismiss(proposal.id)} disabled={busy || !proposal.id}>暂不应用</button></div>
    </div>}
  </section>;
}
function ProposalSchedule({ proposal, currentPlan, today, dailyMinutes, skillLabels }: { proposal: BootstrapData["planProposal"]; currentPlan: PlanTask[]; today: string; dailyMinutes: number; skillLabels: Record<string, string> }) {
  const tasks = [...(proposal.tasks ?? []), ...currentPlan.filter((task) => task.locked || task.status === "done")]
    .filter((task) => task.date === today)
    .sort((a, b) => a.date.localeCompare(b.date) || a.pluginId.localeCompare(b.pluginId));
  const minutes = tasks.reduce((sum, task) => sum + task.minutes, 0);
  return <div className="proposal-schedule"><section className="proposal-day">
    <h3>{new Date(today + "T12:00:00").toLocaleDateString("zh-CN", { month: "numeric", day: "numeric", weekday: "long" })}<span>{minutes} / {dailyMinutes} 分钟（含保留任务）</span></h3>
    {tasks.length ? <ol>{tasks.map((task, index) => <li key={task.id} style={{ "--row-order": Math.min(index, 2) } as CSSProperties}><div><strong>{task.title}{task.locked || task.status === "done" ? " · 保留" : ""}</strong><span>{task.pluginId === "reading" ? "阅读" : "听力"} · {task.kind === "review" ? "错题复习" : task.kind === "diagnostic" ? "基线练习" : "专项练习"} · {task.questionIds?.length ?? 0} 道题 · {task.minutes} 分钟{task.focusSkillTag ? " · " + skillName(skillLabels, task.focusSkillTag) : ""}</span><p>{task.reason}</p></div></li>)}</ol> : <p className="proposal-rest">今天暂时没有候选任务，可以从题库自主练习。</p>}
  </section></div>;
}
function TaskRow({ task, index, featured, celebrating, waiting, arriving, onStart, onLock, busy, skillLabels }: { task: PlanTask; index: number; featured: boolean; celebrating: boolean; waiting: boolean; arriving: boolean; onStart: () => void; onLock: () => void; busy: boolean; skillLabels: Record<string, string> }) {
  const date = new Date(task.date + "T12:00:00").toLocaleDateString("zh-CN", { month: "numeric", day: "numeric" });
  return <article data-task-id={task.id} className={"task-row" + (featured ? " featured" : "") + (celebrating ? " is-celebrating" : "")}><span className="task-index">{String(index + 1).padStart(2, "0")}</span><div className="task-copy"><strong>{task.title}{featured && <span className={"task-next-badge" + (waiting ? " is-waiting" : arriving ? " is-arriving" : "")}><span>下一步</span></span>}</strong><p>{task.reason}</p><span className="task-focus">{task.questionIds?.length ?? 0} 道题{task.questionKind ? " · " + (task.questionKind === "choice" ? "选择题" : task.questionKind === "tfng" ? "判断题" : "填空题") : ""}{task.focusSkillTag ? " · " + skillName(skillLabels, task.focusSkillTag) : ""}</span></div><span className="task-time">{date} · {task.minutes} 分钟</span><div className="task-controls">{task.status === "done" ? <span className="completion-status"><Icon name="circle-check" size={14} />已完成</span> : <><button className={"task-lock" + (task.locked ? " is-locked" : "")} title={task.locked ? "已锁定（点击解除）" : "锁定任务"} aria-label={task.locked ? "解除锁定" : "锁定任务"} aria-pressed={task.locked} onClick={onLock} disabled={busy}><Icon name={task.locked ? "lock" : "unlock"} size={16} /></button><button className={"button " + (featured ? "button-primary" : "button-outline") + " button-small"} onClick={onStart} disabled={busy}>{task.kind === "review" ? "开始复习" : "开始练习"} <Icon name="arrow" size={14} /></button></>}</div></article>;
}
function MockPage({ data, onStart, busy }: { data: BootstrapData; onStart: (section: "reading" | "listening") => void; busy: boolean }) {
  return <div className="page-content"><PageHeader eyebrow="Mock test" title="完整模考" subtitle="从现有题库组合完整试卷，按真实机考方式练习。听力与学术阅读分别进行。" />
    <div className="mock-list entrance">{data.mockAvailability.map((item) => <article className="mock-card" key={item.section}><span className={"icon-tile lg tone-" + (item.section === "reading" ? "reading" : "listening")}><Icon name={item.section === "reading" ? "book" : "headphones"} size={22} /></span><div><h2>{item.section === "reading" ? "学术阅读" : "听力"} · 组合模拟卷</h2><p>{item.message}</p><span className="mock-count"><Icon name={item.ready ? "circle-check" : "time"} size={14} />{item.questions} / {item.expected} 道题</span></div><button className="button button-outline button-small" onClick={() => onStart(item.section)} disabled={!item.ready || busy}>{busy ? "准备中…" : item.ready ? "进入考前准备" : "材料未齐"}</button></article>)}</div>
    <p className="footer-note">组合模拟卷由独立分段材料组成。正式开考后倒计时持续运行，交卷后可查看答案与解析。</p>
  </div>;
}
function ReviewPage({ data, onStart }: { data: BootstrapData; onStart: (activityId: string, ids: string[]) => void }) {
  const groups = useMemo(() => { const map = new Map<string, typeof data.reviewQueue>(); for (const item of data.reviewQueue) map.set(item.activityId, [...(map.get(item.activityId) ?? []), item]); return [...map.entries()]; }, [data.reviewQueue]);
  return <div className="page-content"><PageHeader eyebrow="Review" title="错题复习" subtitle="答错的题按 1、3、7、14 天的间隔回来。复习答对后会逐渐拉长间隔。" actions={<span className="mode-pill">{data.dueReviews} 道今天到期</span>} />
    {groups.length ? <div className="review-list entrance">{groups.map(([id, items]) => <article className="review-card" key={id}><span className={"icon-tile md tone-" + (items[0]!.pluginId === "reading" ? "reading" : "listening")}><Icon name={items[0]!.pluginId === "reading" ? "book" : "headphones"} size={17} /></span><div><span className="sample-label">{sectionLabel[items[0]!.pluginId]} · 到期 {items.length} 道</span><h2>{items[0]!.prompt}</h2><p>最近一次：{items[0]!.lastResult === "correct" ? "答对" : "需要再试一次"} · <span className={"review-streak" + (items[0]!.streak >= 3 ? " is-milestone" : "")}>连续独立答对 {items[0]!.streak} 次</span></p></div><button className="button button-outline button-small" onClick={() => onStart(id, items.map((item) => item.questionId))}>开始复习 <Icon name="arrow" size={14} /></button></article>)}</div> : <div className="empty-state is-clear"><Icon name="circle-check" /><h2>目前没有到期复习</h2><p>做错的题会进入队列；答对后按 1、3、7、14 天的节奏再回来。</p></div>}
  </div>;
}
function LibraryPage({ section, data, onStart }: { section: "reading" | "listening"; data: BootstrapData; onStart: (id: string, sharedName?: string) => void }) {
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
      <span className={"icon-tile md tone-" + section}><Icon name={section === "reading" ? "book" : "headphones"} size={19} /></span>
      <h1>{sectionLabel[section]}练习</h1>
    </header>
    <div className="library-toolbar">
      <div className="search-field">
        <Icon name="search" size={17} />
        <input ref={searchInputRef} type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="搜索练习标题或关键词" aria-label="搜索练习" />
        {query && <button type="button" className="search-clear" aria-label="清空搜索" title="清空搜索" onClick={() => { setQuery(""); searchInputRef.current?.focus(); }}><Icon name="close" size={13} /></button>}
      </div>
      <div className="library-select">
        <select aria-label="按考试分段筛选" value={part} data-active={part !== 0 ? "" : undefined} onChange={(event) => setPart(Number(event.target.value) as typeof part)}>
          <option value={0}>全部分段</option>
          {partOptions(section).map((value) => <option key={value} value={value}>{partLabel[section][value]}</option>)}
        </select>
      </div>
      <div className="library-select">
        <select aria-label="按难度筛选" value={level} data-active={level !== 0 ? "" : undefined} onChange={(event) => setLevel(Number(event.target.value) as typeof level)}>
          <option value={0}>全部难度</option>
          {([1, 2, 3] as const).filter((value) => levels.has(value)).map((value) => <option key={value} value={value}>{difficultyLabel[value]}</option>)}
        </select>
      </div>
      <div className="library-summary">
        <span className="library-count" role="status">{filtered.length} 份练习</span>
        {filtering && <button type="button" className="text-action" onClick={resetFilters}>清除筛选</button>}
      </div>
    </div>
    {!activities.length ? <div className="empty-state"><Icon name="file" /><h2>暂时没有可用的{sectionLabel[section]}练习</h2><p>新的练习内容准备好后会显示在这里。</p></div>
      : !filtered.length ? <div className="empty-state"><Icon name="search" /><h2>没有匹配的练习</h2><p>试试其他关键词，或清除筛选后再找。</p></div>
      : <>
        <div className="library-list">
          {visible.map((item) => {
            const title = section === "listening" && item.part
              ? item.title.replace(new RegExp(`^(?:\\d+\\.\\s*)?P${item.part}\\s+`, "i"), "")
              : item.title;
            const segment = item.part ? partLabel[section][item.part] : undefined;
            const details = item.description.split("·").map((detail) => detail.trim()).filter((detail) => detail && detail !== segment);
            const metadata = [segment, ...details, item.minutes + " 分钟", item.questionCount + " 题", difficultyLabel[item.difficulty]];
            return <article className="library-row" key={item.id}>
              <h2 className="library-title">{title}{item.sample && <span className="sample-chip">原创演示</span>}</h2>
              <p className="library-meta">{metadata.filter(Boolean).join(" · ")}</p>
              <button type="button" className="library-open" onClick={(event) => {
                const name = sharedElementName(item.id);
                shareElement(event.currentTarget.closest(".library-row")?.querySelector(".library-title") ?? null, name);
                onStart(item.id, name);
              }} aria-label={"开始练习：" + title}>开始练习 <Icon name="arrow" size={15} /></button>
            </article>;
          })}
        </div>
        {filtered.length > limit && <div className="load-more"><button className="button button-soft" onClick={() => setLimit((value) => value + 20)}>加载更多（还有 {filtered.length - limit} 份）</button></div>}
      </>}
  </div>;
}
function ProfilePage({ data, onAttempt, busy, error, onSave, pendingAttempt }: {
  data: BootstrapData;
  onAttempt: (id: string) => void;
  busy: boolean;
  error: string;
  onSave: (value: Omit<BootstrapData["profile"], "id" | "updatedAt">) => Promise<boolean>;
  pendingAttempt: string;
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
  return <div className="page-content"><PageHeader eyebrow="Profile" title="学习画像" subtitle="短练习保留原始答对数，不用少量题目猜测 Band 分数。重复的新题表现会逐步累积证据。" />
    <section className="profile-form profile-edit learning-goals" aria-labelledby="learning-goals-title">
      <div><h2 id="learning-goals-title">学习目标</h2><p className="profile-note">目标分数、考试日期和每天的学习时间会用于安排学习计划。</p></div>
      <ProfileForm value={form} busy={busy} saved={saved} error={error} onChange={(value) => updateForm({ type: "change", value })} onSubmit={(event) => void saveGoals(event)} />
    </section>
    <div className="data-grid entrance"><DataStat label="最近 40 次答对" value={correct + " / " + total} icon="circle-check" tone="tone-reading" /><DataStat label="最近 40 次正确率" value={total ? percent(correct, total) + "%" : "暂无记录"} icon="chart" /><DataStat label="到期复习" value={data.dueReviews + " 道"} icon="repeat" tone="tone-review" /></div>
    <section className="profile-evidence"><div className="section-heading"><h2>听力与阅读能力证据</h2><span className="mode-pill">新题表现优先</span></div>
      {data.evidence.length ? <div className="evidence-list">{data.evidence.map((item) => <article className="evidence-row" key={item.pluginId + ":" + item.skillTag}><strong>{skillName(data.skillLabels, item.skillTag)}</strong><span>{sectionLabel[item.pluginId]} · 近 30 天独立答对 {item.recentIndependentCorrect ?? 0}/{item.recentIndependentSamples ?? 0} · 用提示 {item.recentHinted ?? 0}</span><div className="evidence-meter"><i style={{ width: percent(item.recentIndependentCorrect ?? 0, item.recentIndependentSamples ?? 0) + "%" }} /></div><span className="confidence">{item.evidenceStatus === "insufficient" ? "证据不足 · 需要基线练习" : confidenceText(item.confidence)}{item.userConfirmedCause ? " · " + item.userConfirmedCause : ""}</span></article>)}</div> : <div className="empty-callout"><Icon name="chart" /><div className="empty-callout-copy"><strong>先完成一次练习，画像才会开始形成</strong><p>一次结果只是线索；重复的新题表现才会提高判断把握。</p></div></div>}
    </section>
    <section className="profile-attempts"><div className="section-heading"><h2>最近练习</h2><span className="small-count">{data.attempts.length} 次已提交</span></div>
      {data.attempts.length ? <div className="attempt-list">{data.attempts.map((item) => <div className="attempt-row" key={item.attemptId}><span className={"icon-tile sm tone-" + (item.pluginId === "reading" ? "reading" : "listening")}><Icon name={item.pluginId === "reading" ? "book" : "headphones"} size={15} /></span><span className="attempt-date">{new Date(item.submittedAt).toLocaleDateString("zh-CN")}</span><span>{sectionLabel[item.pluginId]} · {item.mode === "mock" ? "完整模考" : item.mode === "review" ? "错题复习" : "专项练习"}</span><strong className="attempt-result">{item.score} / {item.total}</strong><button type="button" className="text-action" onClick={() => onAttempt(item.attemptId)} disabled={busy}>{pendingAttempt === item.attemptId ? "打开中…" : "查看复盘"}</button></div>)}</div> : <div className="empty-state compact-empty"><Icon name="file" /><h2>还没有提交的练习</h2><p>提交后会看到答案、提示使用情况和文章证据。</p></div>}
    </section>
  </div>;
}
function DataStat({ label, value, icon, tone }: { label: string; value: string; icon?: IconName; tone?: string }) { return <div className="data-stat">{icon && <span className={"icon-tile md " + (tone ?? "")}><Icon name={icon} /></span>}<div><span>{label}</span><strong>{value}</strong></div></div>; }
function confidenceText(value: "emerging" | "developing" | "established") { return value === "emerging" ? "观察中" : value === "developing" ? "有一些证据" : "多次观察"; }
function ProfileForm({ value, busy, saved, error, onChange, onSubmit }: { value: GoalForm; busy: boolean; saved: boolean; error: string; onChange: (value: GoalForm) => void; onSubmit: (event: FormEvent) => void }) {
  const bands = Array.from({ length: 17 }, (_, index) => (index + 2) / 2);
  return <form className="profile-form-inner" onSubmit={onSubmit} aria-busy={busy}><fieldset className="profile-form-fields" disabled={busy}><div className="form-grid">
    <label className="field"><span>听力目标分数</span><select className="input" value={value.targetListening} onChange={(event) => onChange({ ...value, targetListening: Number(event.target.value) })}>{bands.map((score) => <option key={score} value={score}>{score.toFixed(1)}</option>)}</select></label>
    <label className="field"><span>阅读目标分数</span><select className="input" value={value.targetReading} onChange={(event) => onChange({ ...value, targetReading: Number(event.target.value) })}>{bands.map((score) => <option key={score} value={score}>{score.toFixed(1)}</option>)}</select></label>
    <label className="field"><span>考试日期</span><input className="input" type="date" required value={value.examDate} onChange={(event) => onChange({ ...value, examDate: event.target.value })} /></label>
    <label className="field"><span>每日可投入时间</span><select className="input" value={value.dailyMinutes} onChange={(event) => onChange({ ...value, dailyMinutes: Number(event.target.value) })}>{[15, 20, 30, 45, 60, 90, 120, 180].map((minutes) => <option key={minutes} value={minutes}>{minutes} 分钟</option>)}</select></label>
  </div></fieldset><div className="profile-form-actions"><p className={"profile-save-feedback" + (error ? " is-error" : "")} role={error ? "alert" : "status"}>{busy ? "正在保存目标，请稍候…" : error || (saved ? "目标已保存。" : "")}</p><button type="submit" className="button button-primary" disabled={busy || saved}>{busy ? "保存中…" : saved ? "已保存" : "保存目标"} <Icon name={saved ? "circle-check" : "arrow"} size={15} /></button></div></form>;
}
function SettingsPage({ account, onAvatarChange, onLogout, themeMode, onThemeChange }: { account: Account; onAvatarChange: (version: string | null) => void; onLogout: () => void; themeMode: ThemeMode; onThemeChange: (mode: ThemeMode, origin: MotionOrigin) => void }) {
  return <div className="page-content"><AccountPanel account={account} onAvatarChange={onAvatarChange} onLogout={onLogout} />
    <section className="profile-form profile-edit"><div><h2>界面</h2><p className="profile-note">深色适合夜间刷题；考试界面始终与真实机考一致，保持浅色。</p></div><div className="field"><span id="theme-group-label">外观</span><div className="segmented-control" style={{ "--seg-index": Math.max(0, themeOptions.findIndex((option) => option.value === themeMode)) } as CSSProperties} role="radiogroup" aria-labelledby="theme-group-label">{themeOptions.map((option) => { const selected = themeMode === option.value; return <button key={option.value} type="button" role="radio" aria-checked={selected} className={"segmented-option" + (selected ? " is-active" : "")} onClick={(event) => onThemeChange(option.value, buttonOrigin(event))}><Icon name={option.icon} size={14} /><span>{option.label}</span></button>; })}</div></div></section>
    <MemoryPanel />
    <UsagePanel />
  </div>;
}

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

function WorkspacePage({ activeAttemptKey, session, plugin, skillLabels, busy, submitting, error, onBack, onAnswer, onQuestion, onSubmit, onCoach, onCause, onAudioInterrupted, exitPromptToken }: {
  activeAttemptKey: string; session: Session; plugin?: BootstrapData["plugins"][number]; skillLabels: Record<string, string>; busy: boolean; submitting: boolean; error: string; onBack: () => void; onAnswer: (answers: Record<string, string>) => void;
  onQuestion: (id: string) => void; onSubmit: (answers: Record<string, string>, questionTimeSeconds: Record<string, number>) => Promise<boolean>;
  onCoach: () => void; onCause: (qid: string, tag: string, cause: string) => Promise<boolean>; onAudioInterrupted: (reason: string) => void; exitPromptToken: number;
}) {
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
  const visibleQuestions = useMemo(() => {
    const selected = draft.questionIds?.length ? draft.questionIds : draft.mode === "review" ? draft.reviewQuestionIds : undefined;
    return selected?.length ? activity.questions.filter((question) => selected.includes(question.id)) : activity.questions;
  }, [activity.questions, draft.mode, draft.questionIds, draft.reviewQuestionIds]);
  useEffect(() => {
    if (!plugin || !host.current) return;
    let cleanup: void | (() => void);
    let disposed = false;
    let restoreFrame = 0;
    let restoreFrameNext = 0;
    let cleanupViewRestore: (() => void) | undefined;
    setMountError("");
    void import(/* @vite-ignore */ plugin.browserUrl).then((module: { mountPractice?: (root: HTMLElement, state: Record<string, unknown>) => void | (() => void) }) => {
      if (disposed || !host.current) return;
      if (typeof module.mountPractice !== "function") throw new Error("Invalid practice entry");
      cleanup = module.mountPractice(host.current, { activity, draft, result, skillLabels, now: api.serverNow,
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
    }).catch((reason: unknown) => { console.error("Practice module failed to load", reason); setMountError("This practice could not be opened. Please try again later."); });
    return () => { disposed = true; window.cancelAnimationFrame(restoreFrame); window.cancelAnimationFrame(restoreFrameNext); cleanupViewRestore?.(); cleanup?.(); };
  }, [activity.id, plugin?.browserUrl, draft.attemptId, result?.submittedAt]);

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
    const interrupt = () => api.markInterrupted(draft.attemptId, "浏览器页面或标签关闭");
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
      await saveQueue.current.catch(() => undefined);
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
    {(mountError || !plugin) && <div className="notice error"><Icon name="close" />{mountError || "This practice could not be opened. Please try again later."}</div>}
    {saveError && <div className="notice error"><Icon name="close" />{saveError}</div>}
    <div className="practice-host" ref={host} />
    {timeoutState !== "idle" && !result && <div className="exam-exit-overlay" role="presentation">
      <div className="exam-exit-dialog" role="dialog" aria-modal="true" aria-label={timeoutState === "submitting" ? "Time expired" : "Automatic submission failed"}>
        <h2>{timeoutState === "submitting" ? "Time expired" : "Automatic submission failed"}</h2>
        <p>{timeoutState === "submitting" ? "Your test time has ended. Your answers are being saved and submitted…" : "Your answers were not submitted automatically and remain saved as a draft. Select Retry to submit them."}</p>
        {timeoutState === "failed" && error && <p className="exam-exit-detail" lang="zh-CN">{error}</p>}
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
        {exitError && <p className="exam-exit-detail" role="alert">{exitError}</p>}
        <div className="exam-exit-actions">
          <button type="button" className="button button-primary" autoFocus disabled={exitPending} onClick={cancelExit}>Continue test</button>
          <button type="button" className="button button-soft exam-exit-discard" disabled={exitPending} onClick={() => void discardAttempt()}>{exitPending ? "Exiting…" : "Exit and discard"}</button>
        </div>
      </div>
    </div>}
  </div>;
}
function ResultCauses({ session, onCause, onBack, busy, saving, skillLabels }: { session: Session; onCause: (qid: string, tag: string, cause: string) => Promise<boolean>; onBack: () => void; busy: boolean; saving: boolean; skillLabels: Record<string, string> }) {
  const result = session.result!;
  const wrong = result.responses.filter((item) => !item.correct);
  return <section className="exam-causes cause-review"><h3>错因复盘</h3><p className="review-intro">这些只是复盘线索。选一个最接近的原因，之后会用新题继续验证。</p>
    {wrong.map((response, index) => { const question = session.activity.questions.find((item) => item.id === response.questionId); return question ? <CausePicker key={question.id} response={response} question={question} index={index + 1} skillLabels={skillLabels} onConfirm={(tag, cause) => onCause(question.id, tag, cause)} /> : null; })}
    {!wrong.length && <div className="empty-callout"><Icon name="circle-check" /><div className="empty-callout-copy"><strong>这次所有题目都答对了</strong><p>{result.responses.some((item) => !item.independent) ? "用过提示的题会单独标记；之后试试不用提示能否答对。" : "这次是独立完成的结果，继续用新题巩固会更可靠。"}</p></div></div>}
    <button className="button button-outline button-small" onClick={onBack}>返回学习 <Icon name="arrow" size={14} /></button><span className="autosave-label">{busy ? "正在提交…" : saving ? "保存中…" : result.sample ? "演示练习记录已保存" : "练习记录已保存"}</span>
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
  const options = ["没定位到关键信息", "同义改写没识别出来", "忽略了范围或限定词", "听错了日期、数字或地点", "时间不够", "其他"];
  return <article className="cause-row"><div><strong>第 {index} 题 · {question.prompt}</strong><p>你的答案：{response.selected || "未作答"} · 参考答案：{response.correctAnswer}</p><p className="cause-evidence">依据：{response.evidence}</p></div><div className="cause-fields">
    <label className="field"><span>关联能力</span><select className="input" value={tag} onChange={(event) => setTag(event.target.value)}>{question.skillTags.map((item) => <option key={item} value={item}>{skillName(skillLabels, item)}</option>)}</select></label>
    <label className="field"><span>我觉得错在</span><select className="input" value={cause} onChange={(event) => { setCause(event.target.value); setSaved(false); }}><option value="">选择一个原因</option>{options.map((item) => <option key={item}>{item}</option>)}</select></label>
    <button className="button button-soft button-small" disabled={!cause || saved || saving} onClick={() => { setSaving(true); void onConfirm(tag, cause).then((ok) => { setSaving(false); if (ok) setSaved(true); }); }}>{saved ? "已记下" : saving ? "保存中…" : "确认错因"}</button>
  </div></article>;
}
function CoachDrawer({ activity, question, draft, result, data, lines, loading, error, failedMessage, leaving, onClose, onSend, onRetry }: {
  activity: PublicActivity; question: PublicActivity["questions"][number]; draft: AnswerDraft; result?: AttemptResult; data: BootstrapData; lines: CoachLine[]; loading: boolean; error: string; failedMessage: string; leaving: boolean; onClose: () => void; onSend: (text: string) => void; onRetry: () => void;
}) {
  const [input, setInput] = useState("");
  const [contextOpen, setContextOpen] = useState(false);
  const [suggestion, setSuggestion] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  const response = result?.responses.find((item) => item.questionId === question.id);
  const task = draft.taskId ? data.plan.find((item) => item.id === draft.taskId) : undefined;
  const related = data.evidence.filter((item) => question.skillTags.includes(item.skillTag));
  const part = activity.examParts?.find((item) => item.questionIds.includes(question.id));
  const source = activity.passage?.text ?? activity.passages?.find((item) => item.id === part?.passageId)?.text ?? "听力文本只作为导师上下文，不会显示在作答页面。";
  const priorErrors = data.attempts.reduce((sum, attempt) => sum + attempt.responses.filter((item) => !item.correct && item.skillTags.some((tag) => question.skillTags.includes(tag))).length, 0);
  useEffect(() => { list.current?.scrollTo({ top: list.current.scrollHeight, behavior: reducedMotion() ? "auto" : "smooth" }); }, [lines, error]);
  function send(text: string) { const message = text.trim(); if (!message || loading || !data.aiConfigured) return; onSend(message); setInput(""); setSuggestion(false); }
  return <aside className={"coach-drawer" + (leaving ? " is-leaving" : "")} aria-label="AI 学习导师" inert={leaving}>
    <header className="coach-header"><h2><Icon name="sparkle" />学习导师</h2><button className="icon-button" aria-label="关闭导师" onClick={onClose}><Icon name="close" /></button></header>
    <div className="coach-context"><div className="coach-context-line"><strong>当前材料：</strong>{activity.title}</div><div className="coach-context-line"><strong>当前题目：</strong>{question.prompt}</div><button className="coach-context-button" onClick={() => setContextOpen((value) => !value)}><Icon name="file" size={14} />{contextOpen ? "收起学习上下文" : "查看带入的学习上下文"}</button>
      {contextOpen && <div className="coach-context-detail">模式：{result ? "已提交复盘" : draft.mode === "mock" ? "完整模考" : "练习中"}<br />当前任务：{task ? task.title + " · " + task.reason : "自主练习"}<br />目标：听力 {data.profile.targetListening.toFixed(1)}、阅读 {data.profile.targetReading.toFixed(1)} · 每日 {data.profile.dailyMinutes} 分钟<br />当前作答：{draft.answers[question.id] || "尚未作答"}<br />提示记录：{draft.hintedQuestionIds.length ? draft.hintedQuestionIds.length + " 道题用过提示" : "尚无提示记录"}<br />相关能力：{question.skillTags.map((item) => skillName(data.skillLabels, item)).join("、")}<br />历史相似错题：{priorErrors} 道<br />能力证据：{related.length ? related.map((item) => skillName(data.skillLabels, item.skillTag) + " 独立答对 " + item.independent + "/" + item.total).join("；") : "还没有相关记录"}<br />本题结果：{response ? response.correct ? "答对" : "答错" : "尚未提交"}<br />材料片段：{source.slice(0, 360)}{source.length > 360 ? "…" : ""}</div>}
    </div>
    <div className="coach-intro">我会先看题目和你的作答记录，再一起找线索。你可以直接说卡住的地方。</div>
    <div className="coach-messages" ref={list}>{lines.length ? lines.map((line) => <div className={"coach-message " + line.role} key={line.id}>{line.role === "assistant" && <span className="coach-bot-mark"><Icon name="sparkle" size={14} /></span>}<div className="coach-bubble">{line.text}</div></div>) : loading ? <div className="coach-message assistant"><span className="coach-bot-mark"><Icon name="sparkle" size={14} /></span><div className="coach-bubble">正在加载对话…</div></div> : <p className="coach-empty">“这题我该先看哪里？”<br />“这两个选项怎么区分？”</p>}
      {loading && lines.length > 0 && <div className="coach-message assistant"><span className="coach-bot-mark"><Icon name="sparkle" size={14} /></span><div className="coach-bubble">正在组织回复<span className="typing-dots" aria-hidden="true"><i /><i /><i /></span></div></div>}
      {!data.aiConfigured && <div className="coach-setup">学习导师暂时无法回复，请稍后再试。</div>}
      {response && !response.correct && <div className="coach-suggestions"><button className="suggestion-button" onClick={() => setSuggestion(true)}><Icon name="sparkle" size={14} />和我复盘这道错题</button></div>}
      {suggestion && <div className="coach-suggestions"><button className="suggestion-button" onClick={() => send("能结合这题的文章或录音证据，解释我可能错在哪里吗？")} disabled={!data.aiConfigured || loading}><Icon name="sparkle" size={14} />根据证据分析错因</button></div>}
      {error && <div className="coach-error" role="alert">{error}<button className="text-action" onClick={onRetry} disabled={loading || !failedMessage}>重试回复</button></div>}
    </div>
    <form className="coach-composer" onSubmit={(event) => { event.preventDefault(); send(input); }}><textarea value={input} onChange={(event) => setInput(event.target.value)} placeholder={data.aiConfigured ? "告诉我你卡住的地方…" : "导师暂时休息中"} disabled={!data.aiConfigured || loading} /><button className="coach-send" aria-label="发送消息" disabled={!input.trim() || !data.aiConfigured || loading}><Icon name="send" size={16} /></button></form>
  </aside>;
}
