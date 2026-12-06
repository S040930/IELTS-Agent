import "./speaking.css";
import { useEffect, useMemo, useRef, useState, type CSSProperties, type RefObject } from "react";
import { t, useI18n } from "../i18n/index.js";
import { partTitle, topicLabel } from "../i18n/labels.js";
import type { MessageKey } from "../i18n/types.js";
import { api, ApiError } from "../services/api.js";
import { SpeakingCall, type CallPhase } from "../services/speaking-call.js";
import { checkSpeakingMicrophone, SpeakingMockCall, type MockStage, type MockStatus, type SpeakingMockBundle } from "../services/speaking-mock-call.js";
import { bankTopics, drawSpeakingMock, parts, speakingTopicTitle, type SpeakingDemoTopic, type SpeakingMockPaper } from "../services/speaking-topics.js";
import type {
  MockAssessmentResult, SpeakingLine, SpeakingMockRecord, SpeakingPart,
  SpeakingReviewFailure, SpeakingSessionRecord, SpeakingSessionSummary, SpeakingTopicBank,
} from "../shared/speaking.js";
import { SpeakingDemo } from "./SpeakingDemo.js";
import { SpeakingCueCard } from "./SpeakingCueCard.js";
import { SpeakingMockReview, SpeakingReview, Transcript, dateLabel } from "./SpeakingReview.js";
import { ConfirmDeleteDialog, type DeleteRecordRequest } from "./ConfirmDeleteDialog.js";
import { Icon } from "./Icon.js";

const message = (error: unknown) => error instanceof Error ? error.message : t("speaking.error.generic");
const phaseKeys: Record<CallPhase, MessageKey> = {
  connecting: "speaking.phase.connecting",
  preparing: "speaking.phase.preparing",
  speaking: "speaking.phase.speaking",
  reviewing: "speaking.phase.reviewing",
};
const mockStatusKeys: Record<MockStatus, MessageKey> = {
  connecting: "speaking.phase.connecting",
  waiting: "mock.speakingWaiting",
  examiner: "speaking.status.examiner",
  answer: "speaking.status.yourTurn",
  preparing: "speaking.phase.preparing",
  longTurn: "speaking.status.part2",
  wrappingUp: "mock.speakingWrappingUp",
  reviewing: "mock.speakingPackaging",
};

type ReviewStatus = "assessing" | "assessment_failed" | "saving" | "saved" | "save_failed";
type Review = { record: SpeakingSessionRecord; status: ReviewStatus };
type PendingAssessment = { bundle: SpeakingMockBundle; record: SpeakingMockRecord };

function classifyAssessmentError(error: unknown): SpeakingReviewFailure {
  if (error instanceof ApiError) {
    if (error.status === 413) return "payload_too_large";
    if (error.status === 504) return "timeout";
    return "unavailable";
  }
  if (error instanceof Error && error.message === t("error.requestTimeout")) return "timeout";
  return "unavailable";
}

export function SpeakingPage({ onExitMock, exitGuard, onViewRecords, onNotify }: {
  onExitMock?: () => void;
  exitGuard: RefObject<(() => boolean) | null>;
  onViewRecords?: () => void;
  onNotify?: (message: string) => void;
}) {
  const { locale } = useI18n();
  const mock = !!onExitMock;
  const [demo, setDemo] = useState<SpeakingDemoTopic>();
  const [part, setPart] = useState<SpeakingPart>(1);
  const [topicId, setTopicId] = useState("");
  const [bank, setBank] = useState<SpeakingTopicBank>();
  const [bankError, setBankError] = useState("");
  const [bankAttempt, setBankAttempt] = useState(0);
  const mockPaper = useRef<SpeakingMockPaper>(null);
  const mockCall = useRef<SpeakingMockCall>(null);
  const micCheck = useRef<AbortController>(null);
  const speakerSample = useRef<HTMLAudioElement>(null);
  const [speakerReady, setSpeakerReady] = useState(false);
  const [speakerPlayed, setSpeakerPlayed] = useState(false);
  const [micStatus, setMicStatus] = useState<"idle" | "checking" | "ready">("idle");
  const [mockStage, setMockStage] = useState<MockStage>();
  const [mockRetry, setMockRetry] = useState(false);
  const seasonalTopics = useMemo(() => !mock && bank ? bankTopics(bank, part) : [], [mock, bank, part]);
  const demos = parts[part].topics;
  const topic = seasonalTopics.find(entry => entry.id === topicId) ?? demos.find(entry => entry.demo === topicId) ?? seasonalTopics[0];
  const selectedId = topic ? ("id" in topic ? topic.id : topic.demo) : "";
  const seasonLabel = bank?.season[locale];
  const [sessions, setSessions] = useState<SpeakingSessionSummary[]>([]);
  const [deleteRequest, setDeleteRequest] = useState<DeleteRecordRequest>();
  const [deletingId, setDeletingId] = useState("");
  const [configuration, setConfiguration] = useState<string | null | undefined>(undefined);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [review, setReview] = useState<Review>();
  const currentReview = useRef<Review | undefined>(undefined);
  const pendingAssessment = useRef<PendingAssessment | null>(null);
  const assessmentLock = useRef(false);
  const assessmentController = useRef<AbortController | null>(null);
  const record = review?.record;
  const [error, setError] = useState("");
  const [phase, setPhase] = useState<CallPhase>();
  const [status, setStatus] = useState("");
  const [lines, setLines] = useState<SpeakingLine[]>([]);
  const [muted, setMuted] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const [level, setLevel] = useState(0);
  const [needsPlay, setNeedsPlay] = useState(false);
  const call = useRef<SpeakingCall | null>(null);
  const audio = useRef<HTMLAudioElement>(null);
  const mounted = useRef(false);
  const selection = useRef(0);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      selection.current++;
      speakerSample.current?.pause();
      speakerSample.current = null;
      call.current?.interrupt();
      call.current = null;
      micCheck.current?.abort();
      mockCall.current?.interrupt();
      mockCall.current = null;
      releaseAssessment();
    };
  }, []);
  useEffect(() => {
    let active = true;
    api.speakingHistory().then(value => {
      if (active) { setSessions(value.sessions); setConfiguration(value.configurationError); }
    }).catch(reason => { if (active) setConfiguration(message(reason)); });
    return () => { active = false; };
  }, [loadAttempt]);
  useEffect(() => {
    const controller = new AbortController();
    api.speakingTopics(controller.signal).then(value => {
      if (!controller.signal.aborted) setBank(value);
    }).catch(reason => {
      if (!controller.signal.aborted) setBankError(message(reason));
    });
    return () => controller.abort();
  }, [bankAttempt]);
  useEffect(() => {
    if (!phase) return;
    let active = true;
    const tick = () => {
      const current = call.current;
      if (!current) return;
      setSeconds(current.remaining());
      void current.level().then(value => { if (active) setLevel(value); }).catch(() => {});
    };
    tick();
    const timer = window.setInterval(tick, 160);
    return () => { active = false; window.clearInterval(timer); };
  }, [phase]);

  useEffect(() => {
    const protect = () => {
      const status = currentReview.current?.status;
      if (status === "saving") return false;
      if (status === "save_failed") return window.confirm(t("speaking.discardReviewConfirm"));
      if (pendingAssessment.current) {
        if (!window.confirm(t("mock.assessmentExitConfirm"))) return false;
        releaseAssessment();
        showReview();
      }
      if (mockCall.current) {
        if (!window.confirm(t("mock.speakingExitConfirm"))) return false;
        const active = mockCall.current;
        mockCall.current = null;
        active.interrupt();
        setMockStage(undefined);
        setMockRetry(true);
      }
      if (call.current) {
        if (!window.confirm(t("speaking.interruptConfirm"))) return false;
        call.current.interrupt();
        return !currentReview.current;
      }
      return true;
    };
    const onUnload = (event: BeforeUnloadEvent) => {
      const status = currentReview.current?.status;
      if (call.current || mockCall.current || pendingAssessment.current ||
          status === "assessing" || status === "assessment_failed" || status === "saving" || status === "save_failed") event.preventDefault();
    };
    exitGuard.current = protect;
    window.addEventListener("beforeunload", onUnload);
    return () => {
      if (exitGuard.current === protect) exitGuard.current = null;
      window.removeEventListener("beforeunload", onUnload);
    };
  }, [exitGuard]);

  function showReview(value?: Review) {
    currentReview.current = value;
    if (mounted.current) setReview(value);
  }

  function releaseAssessment() {
    assessmentController.current?.abort();
    assessmentController.current = null;
    const pending = pendingAssessment.current;
    pendingAssessment.current = null;
    if (pending) {
      for (const sampleId of Object.keys(pending.bundle.audio)) delete pending.bundle.audio[sampleId];
    }
  }

  async function assess(pending: PendingAssessment) {
    if (assessmentLock.current) return;
    assessmentLock.current = true;
    const controller = new AbortController();
    assessmentController.current = controller;
    const assessing: SpeakingMockRecord = { ...pending.record };
    delete assessing.reviewFailure;
    showReview({ record: assessing, status: "assessing" });
    if (mounted.current) setError("");
    try {
      const form = new FormData();
      form.append("requestId", pending.record.id);
      form.append("manifest", JSON.stringify(pending.bundle.manifest));
      for (const [sampleId, blob] of Object.entries(pending.bundle.audio)) {
        form.append(sampleId, blob, sampleId + ".mp3");
      }
      const result: MockAssessmentResult = await api.assessSpeakingMock(form, controller.signal);
      if (!mounted.current) return;
      const record: SpeakingMockRecord = {
        ...pending.record, feedback: result.feedback,
        partReviews: result.partReviews, missingAudioParts: result.missingAudioParts,
      };
      delete record.reviewFailure;
      releaseAssessment();
      await save(record);
    } catch (reason) {
      if (!mounted.current || controller.signal.aborted) return;
      const failure = classifyAssessmentError(reason);
      pending.record = { ...pending.record, reviewFailure: failure };
      setError(message(reason));
      showReview({ record: pending.record, status: "assessment_failed" });
    } finally {
      if (assessmentController.current === controller) assessmentController.current = null;
      assessmentLock.current = false;
    }
  }

  function retryAssessment() {
    const pending = pendingAssessment.current;
    if (!pending || assessmentLock.current) return;
    void assess(pending);
  }

  function saveAssessmentTranscript() {
    const pending = pendingAssessment.current;
    if (!pending || assessmentLock.current) return;
    const record: SpeakingMockRecord = {
      ...pending.record,
      reviewFailure: pending.record.reviewFailure ?? "unavailable",
    };
    releaseAssessment();
    void save(record);
  }

  async function save(value: SpeakingSessionRecord) {
    if (currentReview.current?.status === "saving") return;
    if (mounted.current && currentReview.current?.status === "save_failed") setError("");
    showReview({ record: value, status: "saving" });
    try {
      await api.saveSpeaking(value);
      showReview({ record: value, status: "saved" });
      if (mounted.current) setSessions(previous => [value, ...previous.filter(item => item.id !== value.id)]);
    } catch (reason) {
      showReview({ record: value, status: "save_failed" });
      if (mounted.current) setError(message(reason));
    }
  }

  async function playAudio() {
    const player = audio.current;
    if (!player?.srcObject) return;
    try {
      await player.play();
      mockCall.current?.setPlaybackBlocked(false);
      if (mounted.current) setNeedsPlay(false);
    } catch {
      mockCall.current?.setPlaybackBlocked(true);
      if (mounted.current) setNeedsPlay(true);
    }
  }

  function start() {
    if (call.current || configuration !== null || !topic) return;
    const id = crypto.randomUUID();
    selection.current++;
    setError(""); setLines([]); setStatus(""); setMuted(false); setNeedsPlay(false);
    showReview(); setSeconds(0); setPhase("connecting");
    const topicTitle = speakingTopicTitle(topic, locale);
    const session = new SpeakingCall(part, topic, {
      phase: setPhase, status: setStatus, lines: setLines,
      audio(stream) {
        if (audio.current) { audio.current.srcObject = stream; void playAudio(); }
      },
      async finished(transcript, bundle, reason) {
        call.current = null;
        const runSelection = selection.current;
        if (mounted.current) {
          setLevel(0);
          if (audio.current) { audio.current.pause(); audio.current.srcObject = null; }
        }
        let finalFeedback = null;
        let finalReason = reason;
        if (bundle) {
          try {
            const hasAudio = Object.keys(bundle.audio).length > 0;
            let requestBody: FormData | { part: SpeakingPart; topic: string; task: string; questions: string[]; answers: string[] };
            if (hasAudio) {
              const formData = new FormData();
              formData.append("manifest", JSON.stringify({
                part: bundle.part,
                topic: topicTitle,
                task: bundle.task,
                questions: bundle.questions,
                answers: bundle.answers,
              }));
              for (const [sampleId, blob] of Object.entries(bundle.audio)) {
                formData.append(sampleId, blob, `${sampleId}.mp3`);
              }
              requestBody = formData;
            } else {
              requestBody = {
                part: bundle.part,
                topic: topicTitle,
                task: bundle.task,
                questions: bundle.questions,
                answers: bundle.answers.map(item => item.transcript ?? "").filter(Boolean),
              };
            }
            const response = await api.speakingReview(requestBody);
            finalFeedback = response.feedback;
            finalReason = "";
          } catch (error) {
            finalReason = message(error);
          }
        }
        if (mounted.current && selection.current === runSelection) {
          setPhase(undefined); setError(finalReason);
        }
        if (!transcript.length && !finalFeedback) return;
        const result = { id, part, topic: topicTitle, endedAt: new Date().toISOString(), lines: transcript, feedback: finalFeedback };
        void save(result);
      },
    });
    call.current = session;
    void session.start();
  }

  async function playSpeakerSample() {
    setError("");
    setSpeakerPlayed(false);
    speakerSample.current?.pause();
    const sample = new Audio("/assets/speaking-demo/speaker-check.mp3");
    speakerSample.current = sample;
    try {
      await sample.play();
      if (speakerSample.current === sample) setSpeakerPlayed(true);
    } catch (reason) {
      if (speakerSample.current === sample) setError(message(reason));
    }
  }

  async function checkMic() {
    const controller = new AbortController();
    micCheck.current = controller;
    setError("");
    setMicStatus("checking");
    try {
      await checkSpeakingMicrophone(controller.signal);
      if (!controller.signal.aborted) setMicStatus("ready");
    } catch (reason) {
      if (!controller.signal.aborted) { setMicStatus("idle"); setError(message(reason)); }
    }
  }

  function startMock() {
    if (mockCall.current || !bank || configuration !== null || micStatus !== "ready") return;
    const paper = mockPaper.current ??= drawSpeakingMock(bank);
    const id = crypto.randomUUID();
    releaseAssessment();
    setError("");
    setMockRetry(false);
    const session = new SpeakingMockCall(paper, {
      stage: setMockStage,
      audio(stream) {
        if (audio.current) { audio.current.srcObject = stream; void playAudio(); }
      },
      finished(bundle, reason, failure) {
        if (!mounted.current || mockCall.current !== session) return;
        mockCall.current = null;
        setMockStage(undefined);
        if (audio.current) { audio.current.pause(); audio.current.srcObject = null; }
        setNeedsPlay(false);
        setError(reason);
        if (!bundle) { setMockRetry(true); return; }
        let record: SpeakingMockRecord = {
          id, part: 0, topic: bank.version, endedAt: new Date().toISOString(),
          sections: bundle.sections, feedback: null,
        };
        if (!Object.keys(bundle.audio).length) {
          // Recording was unsupported or every turn was silent. Keep the
          // transcript without charging for an assessment that has no audio.
          record = { ...record, reviewFailure: "unavailable" };
          setError(t("mock.assessmentUnavailable"));
          void save(record);
          return;
        }
        const pending: PendingAssessment = { bundle, record };
        pendingAssessment.current = pending;
        void assess(pending);
      },
    });
    mockCall.current = session;
    void session.start();
  }

  async function openRecord(id: string) {
    const version = ++selection.current;
    try {
      const result = await api.speakingRecord(id);
      if (version === selection.current) { showReview({ record: result, status: "saved" }); setError(""); }
    } catch (reason) { if (version === selection.current) setError(message(reason)); }
  }

  function recordTitle(item: SpeakingSessionSummary): string {
    if (item.part === 0) return t("mock.speaking");
    const matching = (item.part === 1 ? bank?.part1 : bank?.cards)?.find(({ title }) => title.zh === item.topic || title.en === item.topic);
    return matching?.title[locale] ?? topicLabel(item.topic);
  }

  function requestDeleteSession(item: SpeakingSessionSummary) {
    const title = recordTitle(item);
    const segment = item.part === 0 ? `Part 1–3 · ${t("mock.speaking")}` : `Part ${item.part} · ${partTitle(item.part)}`;
    setDeleteRequest({
      id: item.id,
      title: item.part !== 0 ? `Part ${item.part} · ${title}` : title,
      summary: `${segment} · ${dateLabel(item.endedAt)}`,
      confirmTitle: t("speakingRecords.confirmTitle"),
      confirmBody: t("speakingRecords.confirmBody"),
    });
  }

  async function confirmDeleteSession() {
    if (!deleteRequest || deletingId) return;
    const target = deleteRequest;
    setDeletingId(target.id);
    setError("");
    try {
      await api.deleteSpeaking(target.id);
      if (mounted.current) {
        setSessions(previous => previous.filter(item => item.id !== target.id));
        if (currentReview.current?.record.id === target.id) showReview();
        setDeleteRequest(undefined);
        onNotify?.(t("toast.recordDeleted"));
      }
    } catch (reason) {
      if (mounted.current) setError(message(reason));
    } finally {
      if (mounted.current) setDeletingId("");
    }
  }

  const question = [...lines].reverse().find(line => line.role === "examiner")?.text || topic?.prompt;
  const timed = phase === "preparing" || (part === 2 && phase === "speaking");
  const checking = configuration === undefined;
  const blocked = configuration !== null;
  const panelSeason = topic && "id" in topic ? seasonLabel : undefined;
  const configNotice = (checking || blocked) && <span className="speech-config" role="status">{checking ? t("speaking.checking") : configuration} <button className="speech-link" onClick={() => setLoadAttempt(n => n + 1)}>{t("speaking.recheck")}</button></span>;
  const bankNotice = bankError && <p className="speech-notice" role="alert">{t("speaking.bankError", { reason: bankError })} <button className="speech-link" onClick={() => { setBankError(""); setBankAttempt(n => n + 1); }}>{t("speaking.recheck")}</button></p>;
  const saving = review?.status === "saving";
  const saveStatus = saving ? <span role="status">{t("speaking.saving")}</span>
    : review?.status === "save_failed" ? <><span role="status">{t("speaking.saveFailed")}</span><button className="button button-primary" onClick={() => void save(review.record)}>{t("speaking.retrySave")}</button></>
    : null;
  const assessmentStatus = review?.status === "assessing"
    ? <p className="speech-meta" role="status">{t("mock.assessmentSubmitting")}</p>
    : review?.status === "assessment_failed" ? <>
        <p className="speech-notice" role="status">{t("mock.assessmentFailed")}</p>
        <div className="speech-actions">
          {pendingAssessment.current && <button className="button button-primary" onClick={retryAssessment}>{t("mock.assessmentRetry")}</button>}
          <button className="button button-outline" onClick={saveAssessmentTranscript}>{t("mock.assessmentSaveTranscript")}</button>
        </div>
      </> : null;

  if (onExitMock) {
    const cueCard = mockStage?.cardVisible ? mockPaper.current?.[2] : undefined;
    const cues = cueCard?.cues;
    return <section className={"page-content speech-page" + (mockStage ? " speech-exam-live" : "")}>
      <audio ref={audio} autoPlay onPlay={() => { mockCall.current?.setPlaybackBlocked(false); if (mounted.current) setNeedsPlay(false); }} />
      <header className="page-title-row"><div>
        <p className="page-eyebrow" lang="en" translate="no">Speaking</p>
        <h1>{t("mock.speaking")}</h1>
        {!mockStage && !record && <p className="page-subtitle">{t("mock.speakingDescription")}</p>}
      </div></header>
      {error && <p className="speech-notice" role="alert">{error}</p>}
      {record?.part === 0 ? <>
        <SpeakingMockReview record={record} />
        {assessmentStatus}
        <div className="speech-actions">{saveStatus}<button className="button button-outline" disabled={saving} onClick={onExitMock}>{t("mock.speakingBack")}</button></div>
      </> : <article className="speech-panel speech-studio">
        {mockStage ? <>
          <div className="speech-heading"><h2>Part {mockStage.part} · {partTitle(mockStage.part)}</h2></div>
          {cueCard && <SpeakingCueCard prompt={cueCard.prompt} cues={cues} />}
          <div className="speech-signal" data-active={mockStage.status === "wrappingUp" ? undefined : "true"}>
            <Icon name={mockStage.status === "wrappingUp" ? "time" : "mic"} size={24} />
            <span role="status">{t(mockStatusKeys[mockStage.status])}</span>
          </div>
          <div className="speech-actions">{needsPlay && <button className="button button-outline" onClick={() => void playAudio()}>{t("speaking.playExaminer")}</button>}<button className="button button-outline" onClick={onExitMock}>{t("mock.speakingExit")}</button></div>
        </> : <>
          <p className="speech-meta">Part 1–3{seasonLabel && <> · {seasonLabel}</>}</p>
          <p>{t(mockRetry ? "mock.speakingRetryNotice" : "mock.speakingPrepNote")}</p>
          <p className="speech-meta">{t("mock.assessmentNote")}</p>
          {bankNotice}
          <div className="speech-actions">
            {!speakerReady ? <>
              <button className="button button-outline" onClick={() => void playSpeakerSample()}>{t("mock.speakerTest")}</button>
              {speakerPlayed && <button className="button button-primary" onClick={() => { speakerSample.current?.pause(); setSpeakerReady(true); }}>{t("mock.speakerHeard")}</button>}
            </> : micStatus === "ready" ? <button className="button button-primary" disabled={!bank || blocked} onClick={startMock}><Icon name="mic" size={18} />{t(mockRetry ? "mock.speakingRetry" : "mock.speakingStart")}</button>
              : <button className="button button-primary" disabled={micStatus === "checking"} onClick={() => void checkMic()}><Icon name="mic" size={18} />{t("mock.speakingMicCheck")}</button>}
            <button className="button button-outline" onClick={onExitMock}>{t("mock.speakingBack")}</button>
          </div>
          {micStatus !== "idle" && <p className="speech-meta" role="status">{t(micStatus === "ready" ? "mock.speakingMicReady" : "mock.speakingMicChecking")}</p>}
          {!bank && !bankError && <p className="speech-meta" role="status">{t("speaking.bankLoading")}</p>}
          {configNotice}
        </>}
      </article>}
    </section>;
  }

  if (demo) return <SpeakingDemo part={part} topic={demo} onExit={() => setDemo(undefined)} />;
  return <section className="page-content speech-page">
    <header className="page-title-row"><div><p className="page-eyebrow" lang="en" translate="no">Speaking</p><h1>{t(record ? "speaking.reviewTitle" : "speaking.title")}</h1>
      <p className="page-subtitle">{t(record ? "speaking.reviewSubtitle" : "speaking.subtitle")}</p></div>
      {!phase && !record && onViewRecords && <div className="page-actions">
        <button type="button" className="button button-outline button-small library-records-button" onClick={onViewRecords}>
          <Icon name="file" size={14} />
          <span>{t("speaking.viewRecords")}</span>
          {sessions.length > 0 && <span className="small-count">{sessions.length}</span>}
        </button>
      </div>}</header>
    <audio ref={audio} autoPlay onPlay={() => { mockCall.current?.setPlaybackBlocked(false); if (mounted.current) setNeedsPlay(false); }} />
    {error && <p className="speech-notice" role="alert">{error}</p>}
    {record ? <>
      {record.part === 0 ? <SpeakingMockReview record={record} /> : <SpeakingReview record={record} topicTitle={recordTitle(record)} />}
      {record.part === 0 && assessmentStatus}
      <div className="speech-actions">
        {saveStatus}
        <button className="button button-outline" disabled={saving || deletingId === record.id} onClick={() => {
          if (exitGuard.current?.() === false) return;
          showReview();
          setError("");
        }}>{t("speaking.back")}</button>
        {review?.status === "saved" && (
          <button type="button" className="button button-danger button-small" disabled={deletingId === record.id} onClick={() => requestDeleteSession(record)}>
            <Icon name="trash" size={14} />
            {deletingId === record.id ? t("listeningRecords.deleting") : t("listeningRecords.delete")}
          </button>
        )}
      </div>
    </> : <>
      {!phase && <div className="speech-segments" style={{ "--seg-index": part - 1 } as CSSProperties} aria-label={t("speaking.segmentsAria")}>{([1, 2, 3] as const).map(value =>
        <button key={value} aria-pressed={part === value} onClick={() => { if (part !== value) { setPart(value); setTopicId(""); } }}>Part {value}<span>{partTitle(value)}</span></button>)}</div>}
      <article className="speech-panel speech-studio">
        <div className="speech-heading"><div><p className="speech-meta">Part {part} · {partTitle(part)}{panelSeason && <> · {panelSeason}</>}</p><h2>{topic ? speakingTopicTitle(topic, locale) : t("speaking.topic")}</h2></div>
          {timed && <span className="speech-clock">{t(phase === "preparing" ? "speaking.preparing" : "speaking.speaking")} {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}</span>}</div>
        {topic && (topic.cues
          ? <SpeakingCueCard prompt={part === 2 ? topic.prompt : undefined} cues={topic.cues} />
          : <p className="speech-question" lang="en">{!phase ? topic.prompt : question}</p>)}
        {!phase ? <>
          <label className="speech-topic">{t("speaking.topic")}
            <select value={selectedId} onChange={event => setTopicId(event.target.value)}>
              {!bank && <option value="" disabled>{t(bankError ? "speaking.selectTopic" : "speaking.bankLoading")}</option>}
              {bank && <optgroup label={seasonLabel}>{seasonalTopics.map(entry => <option key={entry.id} value={entry.id}>{entry.title[locale]}</option>)}</optgroup>}
              <optgroup label={t("speaking.demoGroup")}>{demos.map(entry => <option key={entry.demo} value={entry.demo}>{speakingTopicTitle(entry, locale)}</option>)}</optgroup>
            </select>
          </label>
          {bankNotice}
          <p className="speech-meta">{part === 2 && t("speaking.part2Note")}{t("speaking.setupNote")}</p>
          <div className="speech-actions"><button className={"button " + (blocked ? "button-outline" : "button-primary")} disabled={blocked || !topic} onClick={() => start()}><Icon name="mic" size={18} />{t("speaking.start")}</button>
          {topic && "demo" in topic && <button className={"button " + (blocked ? "button-primary" : "button-outline")} onClick={() => { selection.current++; setError(""); setDemo(topic); }}><Icon name="play" size={16} />{t("speaking.playDemo")}</button>}
          {configNotice}</div>
        </> : <>
          <div className="speech-signal" data-active={phase === "speaking" || phase === "preparing" ? "true" : undefined}><div className="speech-wave" aria-hidden="true">
            {[0.28, 0.5, 0.78, 0.96, 1, 0.92, 0.72, 0.46, 0.25].map((n, index) => <i key={index} style={{ transform: "scaleY(" + (0.14 + level * n) + ")" }} />)}</div>
            <span role="status">{phase === "speaking" ? (muted ? t("speaking.muted") : status || t(phaseKeys[phase])) : t(phaseKeys[phase])}</span></div>
          <div className="speech-actions">
            {phase === "preparing" && <button className="button button-primary" onClick={() => void call.current?.beginSpeaking()}>{t("speaking.beginEarly")}</button>}
            {phase === "speaking" && <button className="button button-outline" aria-pressed={muted} onClick={() => { call.current?.mute(!muted); setMuted(!muted); }}>{muted ? t("speaking.unmute") : t("speaking.mute")}</button>}
            {needsPlay && <button className="button button-outline" onClick={() => void playAudio()}>{t("speaking.playExaminer")}</button>}
            <button className="button button-outline" disabled={phase === "reviewing"} onClick={() => call.current?.finish()}>{t(phase === "connecting" || phase === "preparing" ? "speaking.cancel" : "speaking.finish")}</button>
          </div>
          <Transcript lines={lines} />
        </>}
      </article>
      {!phase && <section className="speech-history">
        <div className="speech-history-head">
          <h2>{t("speaking.history")}</h2>
          {sessions.length > 0 && onViewRecords && (
            <button type="button" className="text-action" onClick={onViewRecords}>
              {t("speaking.viewAllHistory", { count: sessions.length })} <Icon name="arrow" size={14} />
            </button>
          )}
        </div>
        {sessions.length ? <ul>{sessions.slice(0, 8).map(item => {
          const title = recordTitle(item);
          const isDeleting = deletingId === item.id;
          return <li key={item.id} className="speech-history-row">
            <button type="button" className="speech-history-open" disabled={isDeleting} onClick={() => void openRecord(item.id)}>
              <span>{item.part !== 0 && <>Part {item.part} · </>}{title}</span>
              <small>{dateLabel(item.endedAt)}</small>
              <Icon name="arrow" size={16} />
            </button>
            <button
              type="button"
              className="icon-danger-button"
              disabled={isDeleting}
              aria-label={t("speaking.deleteAria", { title })}
              title={t("listeningRecords.delete")}
              onClick={() => requestDeleteSession(item)}
            >
              <Icon name="trash" size={14} />
            </button>
          </li>;
        })}</ul> : <p className="speech-meta">{t("speaking.historyEmpty")}</p>}
      </section>}
    </>}
    {deleteRequest && (
      <ConfirmDeleteDialog
        request={deleteRequest}
        deleting={deletingId === deleteRequest.id}
        onCancel={() => { if (!deletingId) setDeleteRequest(undefined); }}
        onConfirm={() => void confirmDeleteSession()}
      />
    )}
  </section>;
}
