import { memoryContext, type LearningMemory } from "../shared/memory.js";
import { getLocale, t } from "../i18n/index.js";
import type { SpeakingFeedback, SpeakingLine, SpeakingPart } from "../shared/speaking.js";
import { api } from "./api.js";
import { SpeakingConnection, speakingMicrophone, speakingModelError, type ModelEvent } from "./speaking-connection.js";
import { speakingReviewRequest } from "./speaking-review.js";
import { examinerInstructions, speakingTopicTitle, type SpeakingTopic } from "./speaking-topics.js";

export type CallPhase = "connecting" | "preparing" | "speaking" | "reviewing";
interface Events {
  phase: (value: CallPhase) => void;
  lines: (value: SpeakingLine[]) => void;
  status: (value: string) => void;
  audio: (stream: MediaStream) => void;
  finished: (lines: SpeakingLine[], feedback: SpeakingFeedback | null, reason: string) => void;
}
export class SpeakingCall {
  private memories: LearningMemory[] = [];
  private captions = new Map<string, SpeakingLine>();
  private confirmed = new Set<string>();
  private timer?: ReturnType<typeof setTimeout>;
  private phase: CallPhase = "connecting";
  private configured = false;
  private muted = false;
  private learnerSpeaking = false;
  private uncommittedSpeech = false;
  private activeResponse?: string;
  private waitingCommit = false;
  private pendingResponse = false;
  private committedAudio = new Set<string>();
  private pendingTranscripts = new Set<string>();
  private drainTimer?: ReturnType<typeof setTimeout>;
  private reviewStep: "idle" | "drain" | "configure" | "respond" = "idle";
  private reviewText = "";
  private reviewResponse?: string;
  private reviewRequest?: ReturnType<typeof speakingReviewRequest>;
  private deadline = 0;

  private connection = new SpeakingConnection({
    ready: voice => this.initialize(voice),
    event: event => this.receive(event),
    audio: stream => this.events.audio(stream),
    failed: reason => this.complete(null, reason),
  });

  constructor(private part: SpeakingPart, private topic: SpeakingTopic, private events: Events) {}

  private get closed() { return this.connection.closed; }

  private setPhase(phase: CallPhase) {
    this.phase = phase;
    this.events.phase(phase);
  }

  private limit(ms: number, callback: () => void) {
    clearTimeout(this.timer);
    this.deadline = Date.now() + ms;
    this.timer = setTimeout(callback, ms);
  }

  remaining(): number { return Math.max(0, Math.ceil((this.deadline - Date.now()) / 1000)); }

  async start() {
    let stream: MediaStream | undefined;
    try {
      this.limit(45_000, () => this.complete(null, t("speaking.error.connectTimeout")));
      stream = await speakingMicrophone();
      if (!this.closed) {
        try { this.memories = (await api.speakingContext(speakingTopicTitle(this.topic))).memories; }
        catch { this.memories = []; }
      }
      await this.connection.start(stream);
    } catch (error) {
      stream?.getTracks().forEach(track => track.stop());
      this.complete(null, error instanceof Error ? error.message : t("speaking.error.startFailed"));
    }
  }

  private get silenceDuration() {
    return this.part === 2 ? 1000 : this.part === 1 ? 3000 : 4000;
  }

  private initialize(voice?: string) {
    this.configured = true;
    this.connection.send("session.update", { session: {
      modalities: ["text", "audio"], instructions: examinerInstructions(this.part, this.topic),
      ...(voice ? { voice } : {}),
      input_audio_transcription: { model: "qwen3-asr-flash-realtime" },
      // WebRTC audio input uses server VAD. Part 2 keeps autonomous speaking, so VAD only
      // segments and submits audio; it must not create an examiner response mid-monologue.
      turn_detection: this.part === 2
        ? { type: "server_vad", silence_duration_ms: this.silenceDuration, create_response: false, interrupt_response: false }
        : { type: "server_vad", silence_duration_ms: this.silenceDuration },
    } });
  }

  private receive(event: ModelEvent) {
    const type = event.type;
    if (type === "error") { this.complete(null, speakingModelError(event)); return; }
    if (type === "session.updated") {
      if (this.reviewStep === "configure") {
        this.reviewStep = "respond";
        this.connection.send("response.create", {
          response: {
            modalities: ["text"],
            instructions: this.reviewRequest?.instructions,
          },
        });
      } else if (this.phase === "connecting" && this.configured) {
        clearTimeout(this.timer);
        if (this.part === 2 && event.session?.turn_detection?.create_response === true) {
          this.complete(null, t("speaking.error.autoResponse"));
          return;
        }
        if (this.part === 2) {
          this.setPhase("preparing");
          this.limit(60_000, () => void this.beginSpeaking());
        } else void this.beginSpeaking();
      }
      return;
    }
    if (type === "input_audio_buffer.speech_started") {
      this.learnerSpeaking = true;
      this.uncommittedSpeech = true;
      if (this.phase === "speaking") this.events.status(t("speaking.status.listening"));
    }
    if (type === "input_audio_buffer.speech_stopped") this.learnerSpeaking = false;
    if (type === "input_audio_buffer.committed") {
      this.waitingCommit = false;
      this.uncommittedSpeech = false;
      if (event.item_id) {
        this.committedAudio.add(event.item_id);
        if (!this.confirmed.has(event.item_id)) this.pendingTranscripts.add(event.item_id);
      }
      if (this.part !== 2 && this.reviewStep !== "respond") this.pendingResponse = true;
      this.configureReviewWhenReady();
    }
    if (type === "response.created") {
      this.pendingResponse = false;
      this.activeResponse = event.response?.id;
      if (this.reviewStep === "drain") this.connection.send("response.cancel");
      if (this.reviewStep === "respond") this.reviewResponse = this.activeResponse;
    }
    this.caption(event);
    if (event.item_id && (type === "conversation.item.input_audio_transcription.completed" || type === "conversation.item.input_audio_transcription.failed")) {
      this.pendingTranscripts.delete(event.item_id);
      this.configureReviewWhenReady();
    }
    if (this.reviewStep === "respond" && this.reviewResponse && (!event.response_id || event.response_id === this.reviewResponse)) {
      if ((type === "response.text.delta" || type === "response.output_text.delta") && event.delta) {
        this.reviewText += event.delta;
      } else if ((type === "response.text.done" || type === "response.output_text.done") && event.text) {
        this.reviewText = event.text;
      } else if (type === "response.content_part.done" && !this.reviewText.trim()) {
        const partText = event.part?.text ?? event.part?.transcript ?? "";
        if (partText) this.reviewText = partText;
      } else if (type === "response.audio_transcript.done" && !this.reviewText.trim() && event.transcript) {
        this.reviewText = event.transcript;
      }
    }
    if (type !== "response.done") return;
    if (this.activeResponse === event.response?.id) this.activeResponse = undefined;
    if (this.reviewStep === "respond" && this.reviewResponse && this.reviewResponse === event.response?.id) {
      const rawText = this.reviewText.trim() ? this.reviewText : extractResponseText(event);
      if (event.response.status !== "completed") {
        console.warn("[speaking] review response incomplete", { status: event.response.status, details: event.response.status_details });
        const reason = event.response.status_details?.error ? speakingModelError(event) : t("speaking.error.noFeedback");
        this.complete(null, reason);
        return;
      }
      const feedback = this.reviewRequest?.parse(rawText) ?? null;
      if (!feedback) {
        console.warn("[speaking] failed to parse review feedback", { textLength: rawText.length });
      }
      this.complete(feedback, feedback ? "" : t("speaking.error.noFeedback"));
    } else if (this.phase === "speaking") this.events.status(t("speaking.status.yourTurn"));
    else this.configureReviewWhenReady();
  }

  private caption(event: ModelEvent) {
    const id = event.item_id;
    if (!id || this.confirmed.has(id)) return;
    const learner = event.type.startsWith("conversation.item.input_audio_transcription.");
    const examiner = event.type.startsWith("response.audio_transcript.");
    if (!learner && !examiner) return;
    let text: string;
    if (event.type.endsWith(".delta")) {
      text = learner ? (event.text ?? "") + (event.stash ?? "") : (this.captions.get(id)?.text ?? "") + (event.delta ?? "");
    } else if (event.type.endsWith(".completed") || event.type.endsWith(".done")) {
      text = event.transcript ?? "";
      this.confirmed.add(id);
    } else return;
    this.captions.set(id, { id, role: learner ? "learner" : "examiner", text });
    this.events.lines([...this.captions.values()]);
    if (examiner && this.phase === "speaking") this.events.status(t("speaking.status.examiner"));
  }

  async beginSpeaking() {
    if (this.closed || (this.phase !== "preparing" && this.phase !== "connecting")) return;
    this.setPhase("speaking");
    clearTimeout(this.timer);
    try {
      await this.connection.attachMicrophone(!this.muted);
      if (this.closed || this.reviewStep !== "idle") return;
      if (this.part === 2) this.limit(120_000, () => this.finish());
      else {
        this.pendingResponse = true;
        this.connection.say("Start the speaking interview. Ask the opening question now.");
      }
      this.events.status(t(this.part === 2 ? "speaking.status.part2" : "speaking.status.waitingExaminer"));
    } catch { this.complete(null, t("speaking.error.trackFailed")); }
  }

  mute(value: boolean) {
    this.muted = value;
    this.connection.setMicrophone(!value);
  }

  async level(): Promise<number> {
    return this.phase === "speaking" ? this.connection.level(this.muted) : 0;
  }

  finish() {
    if (this.closed || this.phase === "reviewing") return;
    if (this.phase !== "speaking") { this.complete(null, ""); return; }
    this.setPhase("reviewing");
    this.reviewStep = "drain";
    this.connection.stopMicrophone();
    this.limit(30_000, () => this.complete(null, t("speaking.error.feedbackTimeout")));
    try {
      // Server VAD submits the final segment. Wait for that submission, but do not hang if
      // the provider has already settled and will send no further commit.
      this.waitingCommit = this.learnerSpeaking || this.uncommittedSpeech;
      if (this.activeResponse) this.connection.send("response.cancel");
      this.drainTimer = setTimeout(() => {
        this.drainTimer = undefined;
        if (this.reviewStep !== "drain") return;
        this.waitingCommit = false;
        this.pendingResponse = false;
        if (this.activeResponse) {
          this.connection.send("response.cancel");
          this.activeResponse = undefined;
        }
        this.pendingTranscripts.clear();
        this.configureReviewWhenReady();
      }, 6_000);
      this.configureReviewWhenReady();
    } catch { this.complete(null, t("speaking.error.feedbackConnect")); }
  }

  private configureReviewWhenReady() {
    if (this.reviewStep !== "drain" || this.activeResponse || this.pendingResponse || this.waitingCommit || this.pendingTranscripts.size) return;
    clearTimeout(this.drainTimer);
    this.drainTimer = undefined;
    const lines = this.reviewLines();
    const transcripts = new Map(lines.filter(line => line.role === "learner").map(line => [line.id, line.text]));
    const sources = new Set([...this.committedAudio, ...transcripts.keys()]);
    this.reviewRequest = speakingReviewRequest(getLocale(), "practice", [{
      part: this.part,
      task: [this.topic.prompt, ...(this.topic.cues ?? [])].join("\n"),
      questions: lines.filter(line => line.role === "examiner").map(line => line.text),
      answers: [...sources].map(itemId => ({ itemId, transcript: transcripts.get(itemId), audioCommitted: this.committedAudio.has(itemId) })),
    }], memoryContext(this.memories));
    if (!this.reviewRequest.hasAnswers) { this.complete(null, t("speaking.error.noFeedback")); return; }
    this.reviewStep = "configure";
    this.connection.send("session.update", { session: {
      modalities: ["text"],
      turn_detection: { type: "server_vad", silence_duration_ms: this.silenceDuration, create_response: false, interrupt_response: false },
      instructions: this.reviewRequest.instructions,
    } });
  }

  private reviewLines() {
    return [...this.captions.values()].filter(line => this.confirmed.has(line.id) && line.text.trim());
  }

  private complete(feedback: SpeakingFeedback | null, reason: string) {
    if (this.closed) return;
    const lines = this.reviewLines();
    this.close();
    this.events.finished(lines, feedback, reason);
  }

  interrupt() { this.complete(null, t("speaking.error.interrupted")); }

  private close() {
    if (this.closed) return;
    clearTimeout(this.timer);
    clearTimeout(this.drainTimer);
    this.drainTimer = undefined;
    this.connection.close();
  }
}

function extractResponseText(event: ModelEvent): string {
  const parts: string[] = [];
  for (const item of event.response?.output ?? []) {
    for (const content of item.content ?? []) {
      const value = content.text ?? content.transcript;
      if (value) parts.push(value);
    }
  }
  return parts.join("");
}
