import { setAudioCacheAccount } from "./audio-cache.js";
import type { SpeakingConnectionConfig } from "../shared/speaking-connection.js";
import type { LearningMemory } from "../shared/memory.js";
import { getLocale, t } from "../i18n/index.js";
import { accountAvatarPath, type AuthSession, type UsageSummary } from "../shared/accounts.js";
import type { CoachQuestion } from "../shared/coach.js";
import { parseMockAssessmentResult, type MockAssessmentManifest, type MockAssessmentResult, type SpeakingFeedback, type SpeakingPart, type SpeakingSessionRecord, type SpeakingSessionSummary, type SpeakingTopicBank } from "../shared/speaking.js";
import { isBootstrapData, isProposalResponse } from "./response-validation.js";
import type { ActivityMode, AnswerDraft, AttemptResult, BootstrapData, CoachMessage, PublicActivity, SectionAttemptSummary } from "../shared/domain.js";

export class ApiError extends Error {
  constructor(message: string, readonly status: number, readonly applied = false, readonly code?: string) {
    super(message);
    this.name = "ApiError";
  }
}

export function errorMessage(value: unknown): string {
  return value instanceof Error ? value.message : t("error.generic");
}

let accountId: string | undefined;
export function setRequestAccount(id?: string): void { accountId = id; setAudioCacheAccount(id); }

function accountHeaders(): Record<string, string> {
  return { "x-ielts-locale": getLocale(), ...(accountId ? { "x-ielts-account": accountId } : {}) };
}

let onUnauthorized: (() => void) | undefined;
export function setUnauthorizedHandler(handler?: () => void): void { onUnauthorized = handler; }
let clockAnchor = { serverTime: Date.now(), monotonicTime: performance.now() };
function serverNow(): number { return clockAnchor.serverTime + performance.now() - clockAnchor.monotonicTime; }

const REQUEST_DEADLINE_MS = 30_000;
// The coach endpoint spends its own 30 秒 AI budget on top of snapshot and history reads,
// so the client deadline has to sit well beyond it or a slow-but-successful reply is
// aborted here while the server still commits it.
const COACH_DEADLINE_MS = 90_000;
// The server spends up to 120 秒 on the full-recording assessment; leave room for
// upload and response transfer so a slow-but-successful review is not aborted.
const SPEAKING_ASSESSMENT_DEADLINE_MS = 140_000;
// Each batch is at most 3.5 MB; allow a slow phone connection to finish one upload.
const SPEAKING_UPLOAD_DEADLINE_MS = 120_000;

// AbortSignal.any needs Safari 17.4+; build the same "deadline or caller cancel" signal
// with AbortController so older iOS WebViews keep working.
function requestDeadline(timeoutMs: number, external?: AbortSignal): { signal: AbortSignal; timedOut: () => boolean; dispose: () => void } {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; controller.abort(); }, timeoutMs);
  const abort = () => controller.abort();
  if (external?.aborted) controller.abort();
  else external?.addEventListener("abort", abort, { once: true });
  return {
    signal: controller.signal,
    timedOut: () => timedOut,
    dispose: () => { clearTimeout(timer); external?.removeEventListener("abort", abort); },
  };
}

async function request<T>(path: string, init?: RequestInit, validate?: (body: unknown) => boolean, timeoutMs = REQUEST_DEADLINE_MS): Promise<T> {
  const deadline = requestDeadline(timeoutMs, init?.signal ?? undefined);
  try {
    let response: Response;
    try {
      response = await fetch(path, { ...init, headers: { ...(init?.body instanceof FormData ? {} : { "content-type": "application/json" }), ...accountHeaders(), ...init?.headers }, cache: "no-store", signal: deadline.signal });
    } catch (reason) {
      if (init?.signal?.aborted) throw reason;
      if (deadline.timedOut()) throw new Error(t("error.requestTimeout"));
      throw new Error(t("error.network"));
    }
    const serverTime = Number(response.headers.get("x-server-time"));
    if (serverTime > 0 && Number.isFinite(serverTime)) clockAnchor = { serverTime, monotonicTime: performance.now() };
    const body: unknown = await response.json().catch((reason: unknown) => {
      if (init?.signal?.aborted) throw reason;
      if (deadline.timedOut()) throw new Error(t("error.requestTimeout"));
      if (response.ok) throw new Error(t("error.invalidResponse"));
      return {};
    });
    if (!response.ok) {
      const error = body && typeof body === "object" && "error" in body ? (body as { error: unknown }).error : t("error.requestFailed");
      const code = body && typeof body === "object" && "code" in body && typeof (body as { code: unknown }).code === "string"
        ? (body as { code: string }).code : undefined;
      if (response.status === 401 && !path.startsWith("/api/auth/")) onUnauthorized?.();
      throw new ApiError(typeof error === "string" ? error : t("error.requestFailed"), response.status, Boolean(body && typeof body === "object" && "applied" in body && body.applied === true), code);
    }
    if (validate && !validate(body)) throw new Error(t("error.invalidResponse"));
    return body as T;
  } finally {
    deadline.dispose();
  }
}

const bootstrapRequest = (path: string, init?: RequestInit) => request<BootstrapData>(path, init, isBootstrapData);

export const api = {
  serverNow,
  memories: () => request<{ memories: LearningMemory[]; autoSave: boolean }>("/api/memory"),
  saveMemory: (input: Pick<LearningMemory, "content" | "scope" | "active">, id?: string) =>
    request<LearningMemory>("/api/memory" + (id ? "/" + encodeURIComponent(id) : ""), { method: id ? "PUT" : "POST", body: JSON.stringify(input) }),
  setMemoryAutoSave: (enabled: boolean) => request("/api/memory-settings", { method: "PUT", body: JSON.stringify({ enabled }) }),
  deleteMemory: (id: string) => request("/api/memory/" + encodeURIComponent(id), { method: "DELETE" }),
  speakingContext: (topic: string) => request<{ memories: LearningMemory[] }>("/api/speaking/context?topic=" + encodeURIComponent(topic), undefined, undefined, 2000),
  speakingTopics: (signal?: AbortSignal) => request<SpeakingTopicBank>("/api/speaking/topics", { signal }),

  speakingHistory: () => request<{ sessions: SpeakingSessionSummary[]; configurationError: string | null }>("/api/speaking/sessions"),
  speakingRecord: (id: string) => request<SpeakingSessionRecord>("/api/speaking/sessions/" + encodeURIComponent(id)),
  saveSpeaking: (record: SpeakingSessionRecord) => request<{ id: string }>("/api/speaking/sessions", { method: "POST", body: JSON.stringify(record) }),
  assessSpeakingMock: (formData: FormData, signal?: AbortSignal) =>
    request<MockAssessmentResult>("/api/speaking/mock/assessment", { method: "POST", body: formData, signal },
      body => parseMockAssessmentResult(body) !== null, SPEAKING_ASSESSMENT_DEADLINE_MS),
  uploadSpeakingMockBatch: (formData: FormData, signal?: AbortSignal) =>
    request<{ ok: true; stored: string[]; clipCount: number; totalBytes: number }>(
      "/api/speaking/mock/uploads", { method: "POST", body: formData, signal },
      body => {
        if (!body || typeof body !== "object") return false;
        const value = body as { ok?: unknown; stored?: unknown };
        return value.ok === true && Array.isArray(value.stored);
      },
      SPEAKING_UPLOAD_DEADLINE_MS,
    ),
  assessSpeakingMockJson: (examId: string, manifest: MockAssessmentManifest, signal?: AbortSignal) =>
    request<MockAssessmentResult>("/api/speaking/mock/assessment",
      { method: "POST", body: JSON.stringify({ examId, manifest }), signal },
      body => parseMockAssessmentResult(body) !== null, SPEAKING_ASSESSMENT_DEADLINE_MS),
  deleteSpeakingMockUploads: (examId: string, keepalive = false) =>
    request<{ ok: true }>("/api/speaking/mock/uploads/" + encodeURIComponent(examId), { method: "DELETE", keepalive }),
  speakingReview: (input: FormData | { part: SpeakingPart; topic: string; task: string; questions: string[]; answers: string[] }) =>
    request<{ feedback: SpeakingFeedback }>("/api/speaking/review", {
      method: "POST",
      body: input instanceof FormData ? input : JSON.stringify(input),
    }, undefined, SPEAKING_ASSESSMENT_DEADLINE_MS),
  deleteSpeaking: (id: string) => request<{ ok: true }>("/api/speaking/sessions/" + encodeURIComponent(id), { method: "DELETE" }),
  async speakingOffer(sdp: string, signal: AbortSignal): Promise<{ answer: string; callId: string | null; voice: string | null }> {
    let config: SpeakingConnectionConfig;
    try { config = await request<SpeakingConnectionConfig>("/api/speaking/connection", { method: "POST", body: "{}", signal }); }
    catch (error) {
      // An older backend can still provide the original SDP handshake.
      if (error instanceof ApiError && error.status === 404) config = { mode: "proxy" };
      else throw error;
    }
    if (config.mode === "direct") {
      const endpoint = new URL(config.endpoint);
      if (endpoint.protocol !== "https:" || endpoint.username || endpoint.password ||
        !/^[a-z0-9-]+\.(?:cn-beijing|cn-shanghai|ap-southeast-1)\.maas\.aliyuncs\.com$/i.test(endpoint.hostname) || endpoint.port ||
        endpoint.pathname !== "/api/v1/webrtc/realtime" || typeof config.token !== "string" || !config.token.startsWith("st-") ||
        !Number.isFinite(config.expiresAt) || config.expiresAt <= serverNow() + 1000) throw new Error(t("speaking.error.credential"));
      const deadline = requestDeadline(20_000, signal);
      try {
        const response = await fetch(endpoint.href, { method: "POST", signal: deadline.signal, credentials: "omit", redirect: "error", cache: "no-store",
          headers: { "content-type": "application/sdp", authorization: "Bearer " + config.token }, body: sdp });
        if (!response.ok) throw new Error(t("speaking.error.directConnection"));
        const answer = await response.text();
        if (!/^v=0\r?\n/.test(answer) || !/^m=audio /m.test(answer)) throw new Error(t("speaking.error.directConnection"));
        return { answer, callId: config.callId, voice: config.voice };
      } catch {
        if (signal.aborted) throw new DOMException("Aborted", "AbortError");
        // Never include provider bodies, request headers or temporary credentials in errors.
        throw new Error(t("speaking.error.directConnection"));
      } finally { deadline.dispose(); config.token = ""; }
    }
    if (config.mode !== "proxy") throw new Error(t("error.invalidResponse"));
    const response = await fetch("/api/speaking/sdp", { method: "POST", headers: { "content-type": "application/sdp", ...accountHeaders() }, body: sdp, signal });
    if (response.ok) return { answer: await response.text(), callId: response.headers.get("x-ielts-call-id"), voice: response.headers.get("x-ielts-speaking-voice") };
    if (response.status === 401) onUnauthorized?.();
    const body = await response.json().catch(() => ({}));
    throw new ApiError(body.error ?? t("error.speakingConnection"), response.status);
  },
  async reportSpeakingUsage(callId: string, responseId: string, usage: unknown): Promise<void> {
    const path = "/api/speaking/calls/" + encodeURIComponent(callId) + "/usage";
    const init: RequestInit = { method: "POST", body: JSON.stringify({ responseId, usage }), keepalive: true };
    try { await request(path, init); }
    catch (error) {
      if (error instanceof ApiError && error.status < 500) return;
      await request(path, init);
    }
  },
  authSession: () => request<AuthSession>("/api/auth/session"),
  login: (identifier: string, password: string) => request<AuthSession>("/api/auth/login", { method: "POST", body: JSON.stringify({ identifier, password }) }),
  register: (username: string, email: string, password: string) => request<AuthSession>("/api/auth/register", { method: "POST", body: JSON.stringify({ username, email, password }) }),
  logout: async () => { const result = await request<AuthSession>("/api/auth/logout", { method: "POST", body: "{}" }); setRequestAccount(undefined); return result; },
  saveAvatar: (imageBase64: string) => request<{ avatarVersion: string }>(accountAvatarPath, { method: "PUT", body: JSON.stringify({ imageBase64 }) }),
  removeAvatar: () => request<{ avatarVersion: null }>(accountAvatarPath, { method: "DELETE" }),
  usage: (signal?: AbortSignal) => request<UsageSummary>("/api/usage", { signal }),
  bootstrap: (signal?: AbortSignal) => bootstrapRequest("/api/bootstrap", { signal }),
  planProposalStatus: (signal?: AbortSignal) => request<{ proposal: BootstrapData["planProposal"] }>("/api/plan-proposals/status", { signal }, isProposalResponse),
  setProfile: (profile: Omit<BootstrapData["profile"], "id" | "updatedAt">) => bootstrapRequest("/api/profile", { method: "PUT", body: JSON.stringify(profile) }),
  retryPlanProposal: () => bootstrapRequest("/api/plan-proposals/retry", { method: "POST", body: "{}" }),
  confirmPlanProposal: (id: string) => bootstrapRequest("/api/plan-proposals/" + encodeURIComponent(id) + "/confirm", { method: "POST", body: "{}" }),
  dismissPlanProposal: (id: string) => bootstrapRequest("/api/plan-proposals/" + encodeURIComponent(id) + "/dismiss", { method: "POST", body: "{}" }),
  updatePlan: (id: string, update: { locked?: boolean; status?: "pending" | "done" }) => bootstrapRequest("/api/plans/" + encodeURIComponent(id), { method: "PATCH", body: JSON.stringify(update) }),
  startAttempt: (activityId: string, mode: ActivityMode, taskId?: string, reviewQuestionIds?: string[], questionIds?: string[]) =>
    request<{ draft: AnswerDraft; activity: PublicActivity; mode: ActivityMode }>("/api/attempts", { method: "POST", body: JSON.stringify({ activityId, mode, taskId, reviewQuestionIds, questionIds }) }),
  prepareMock: (section: "reading" | "listening") => request<{ activity: PublicActivity }>("/api/mock/prepare", { method: "POST", body: JSON.stringify({ section }) }),
  startMock: (section: "reading" | "listening", mockId: string, audioDurationsSeconds: number[] = []) =>
    request<{ draft: AnswerDraft; activity: PublicActivity; mode: "mock" }>("/api/mock/start", { method: "POST", body: JSON.stringify({ section, mockId, audioDurationsSeconds }) }),
  sectionRecords: (section: "reading" | "listening", signal?: AbortSignal) => request<{ records: SectionAttemptSummary[] }>(`/api/${section}/records`, { signal }),
  listeningRecords: (signal?: AbortSignal) => request<{ records: SectionAttemptSummary[] }>("/api/listening/records", { signal }),
  readingRecords: (signal?: AbortSignal) => request<{ records: SectionAttemptSummary[] }>("/api/reading/records", { signal }),
  deleteAttempt: (attemptId: string) => bootstrapRequest("/api/attempts/" + encodeURIComponent(attemptId), { method: "DELETE" }),
  resumeAttempt: (attemptId: string) => request<{ draft?: AnswerDraft; result?: AttemptResult; activity?: PublicActivity }>("/api/attempts/" + encodeURIComponent(attemptId)),
  saveDraft: (attemptId: string, answers: Record<string, string>, questionTimeSeconds: Record<string, number> | undefined, revision: number, keepalive = false) => request<{ draft: AnswerDraft }>("/api/attempts/" + attemptId + "/draft", { method: "PATCH", body: JSON.stringify({ answers, questionTimeSeconds, revision }), keepalive }),
  submit: (attemptId: string, answers: Record<string, string>, questionTimeSeconds?: Record<string, number>) => request<{ result: AttemptResult }>("/api/attempts/" + attemptId + "/submit", { method: "POST", body: JSON.stringify({ answers, questionTimeSeconds }) }),
  confirmCause: (attemptId: string, questionId: string, skillTag: string, cause: string) => bootstrapRequest("/api/attempts/" + attemptId + "/cause", { method: "POST", body: JSON.stringify({ questionId, skillTag, cause }) }),
  askCoach: (question: CoachQuestion) => request<{ message: CoachMessage }>("/api/coach", { method: "POST", body: JSON.stringify(question) }, undefined, COACH_DEADLINE_MS),
  coachHistory: (conversationId: string) => request<{ messages: CoachMessage[] }>("/api/coach/history?conversationId=" + encodeURIComponent(conversationId)),
  markInterrupted: (attemptId: string, reason: string) => {
    void fetch("/api/attempts/" + attemptId + "/interrupt", { method: "POST", headers: { "content-type": "application/json", ...accountHeaders() }, body: JSON.stringify({ reason }), keepalive: true }).catch(() => undefined);
  },
  abandonAttempt: (attemptId: string) => request<{ ok: true }>("/api/attempts/" + encodeURIComponent(attemptId) + "/abandon", { method: "POST", body: "{}" }),
};
