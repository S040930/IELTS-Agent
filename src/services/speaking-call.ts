import { t } from "../i18n/index.js";
import type { SpeakingLine, SpeakingPart } from "../shared/speaking.js";
import { SpeakingConnection, speakingMicrophone, speakingModelError, type ModelEvent } from "./speaking-connection.js";
import { SpeakingTurnRecorder, type RecordedTurnAudio, type SpeakingTurnRecorderLike } from "./speaking-recorder.js";
import { examinerInstructions, type SpeakingTopic } from "./speaking-topics.js";

export type CallPhase = "connecting" | "preparing" | "speaking" | "reviewing";

export interface SpeakingPracticeBundle {
  part: SpeakingPart;
  task: string;
  questions: string[];
  answers: { sampleId: string; question?: string; transcript?: string; durationMs: number; audio: boolean }[];
  audio: Record<string, Blob>;
}

interface Events {
  phase: (value: CallPhase) => void;
  lines: (value: SpeakingLine[]) => void;
  status: (value: string) => void;
  audio: (stream: MediaStream) => void;
  finished: (lines: SpeakingLine[], bundle: SpeakingPracticeBundle | null, reason: string) => void;
}

interface Options {
  createRecorder?: (stream: MediaStream) => Promise<SpeakingTurnRecorderLike | null>;
}

interface RecordedTurn {
  turnId: string;
  question?: string;
  itemIds: string[];
  ended: boolean;
  audio?: Promise<RecordedTurnAudio | null>;
}

async function defaultCreateRecorder(stream: MediaStream): Promise<SpeakingTurnRecorderLike | null> {
  const recorder = new SpeakingTurnRecorder(stream);
  await recorder.start();
  return recorder.available ? recorder : null;
}

export class SpeakingCall {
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
  private pendingTranscripts = new Set<string>();
  private drainTimer?: ReturnType<typeof setTimeout>;
  private finishing = false;
  private finalizing = false;
  private recorder?: SpeakingTurnRecorderLike;
  private recordedTurns: RecordedTurn[] = [];
  private currentRecording?: RecordedTurn;
  private lastExaminerQuestion?: string;
  private deadline = 0;

  private connection = new SpeakingConnection({
    ready: voice => this.initialize(voice),
    event: event => this.receive(event),
    audio: stream => this.events.audio(stream),
    failed: reason => this.complete(null, reason),
  });

  constructor(
    private part: SpeakingPart,
    private topic: SpeakingTopic,
    private events: Events,
    private options: Options = {},
  ) {}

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
        try {
          const factory = this.options.createRecorder ?? defaultCreateRecorder;
          this.recorder = await factory(stream) ?? undefined;
        } catch (error) {
          console.warn("[speaking] turn recorder unavailable", error instanceof Error ? error.message : String(error));
          this.recorder?.dispose();
          this.recorder = undefined;
        }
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
      if (this.phase === "connecting" && this.configured) {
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
      if (this.phase === "speaking") {
        if (this.part !== 2 && !this.currentRecording) this.beginRecording(this.lastExaminerQuestion);
        this.events.status(t("speaking.status.listening"));
      }
    }
    if (type === "input_audio_buffer.speech_stopped") {
      this.learnerSpeaking = false;
      if (this.part !== 2) this.endRecording();
    }
    if (type === "input_audio_buffer.committed") {
      this.waitingCommit = false;
      this.uncommittedSpeech = false;
      if (event.item_id) {
        if (!this.confirmed.has(event.item_id)) this.pendingTranscripts.add(event.item_id);
        const turn = this.currentRecording ?? this.recordedTurns.at(-1);
        if (turn && !turn.itemIds.includes(event.item_id)) turn.itemIds.push(event.item_id);
      }
      this.finishWhenReady();
    }
    if (type === "response.created") {
      this.activeResponse = event.response?.id;
      if (this.finishing) this.connection.send("response.cancel");
    }
    this.caption(event);
    if (event.item_id && (type === "conversation.item.input_audio_transcription.completed" || type === "conversation.item.input_audio_transcription.failed")) {
      this.pendingTranscripts.delete(event.item_id);
      this.finishWhenReady();
    }
    if (type !== "response.done") return;
    if (this.activeResponse === event.response?.id) this.activeResponse = undefined;
    if (this.phase === "speaking") this.events.status(t("speaking.status.yourTurn"));
    else this.finishWhenReady();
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
      if (examiner && text.trim()) this.lastExaminerQuestion = text.trim();
    } else return;
    this.captions.set(id, { id, role: learner ? "learner" : "examiner", text });
    this.events.lines([...this.captions.values()]);
    if (examiner && this.phase === "speaking") this.events.status(t("speaking.status.examiner"));
  }

  private beginRecording(question?: string) {
    if (!this.recorder) return;
    const turn: RecordedTurn = { turnId: crypto.randomUUID(), question, itemIds: [], ended: false };
    this.recordedTurns.push(turn);
    this.currentRecording = turn;
    this.recorder.beginTurn(turn.turnId);
  }

  private endRecording(turn: RecordedTurn | undefined = this.currentRecording) {
    if (!turn || turn.ended) return;
    turn.ended = true;
    if (this.currentRecording === turn) this.currentRecording = undefined;
    turn.audio = this.recorder?.endTurn(turn.turnId) ?? Promise.resolve(null);
  }

  async beginSpeaking() {
    if (this.closed || (this.phase !== "preparing" && this.phase !== "connecting")) return;
    this.setPhase("speaking");
    clearTimeout(this.timer);
    try {
      await this.connection.attachMicrophone(!this.muted);
      if (this.closed || this.finishing) return;
      if (this.part === 2) {
        this.beginRecording(this.topic.prompt);
        this.limit(120_000, () => this.finish());
      } else {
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
    if (this.closed || this.finishing) return;
    if (this.phase !== "speaking") { this.complete(null, ""); return; }
    this.finishing = true;
    this.setPhase("reviewing");
    this.endRecording();
    this.connection.stopMicrophone();
    this.waitingCommit = this.learnerSpeaking || this.uncommittedSpeech;
    if (this.activeResponse) {
      try { this.connection.send("response.cancel"); } catch { /* channel may already be closing */ }
    }
    this.drainTimer = setTimeout(() => {
      this.drainTimer = undefined;
      this.waitingCommit = false;
      this.pendingTranscripts.clear();
      this.finishWhenReady();
    }, 4_000);
    this.finishWhenReady();
  }

  private finishWhenReady() {
    if (!this.finishing || this.finalizing || this.waitingCommit || this.pendingTranscripts.size) return;
    this.finalizing = true;
    clearTimeout(this.drainTimer);
    this.drainTimer = undefined;
    void (async () => {
      const bundle = await this.buildBundle();
      this.complete(bundle, bundle ? "" : t("speaking.error.noFeedback"));
    })();
  }

  private async buildBundle(): Promise<SpeakingPracticeBundle | null> {
    await this.recorder?.flushAll();
    const lines = this.reviewLines();
    const questions = lines.filter(line => line.role === "examiner").map(line => line.text);
    const learnerLines = new Map(lines.filter(line => line.role === "learner").map(line => [line.id, line.text]));
    const usedLineIds = new Set<string>();
    const audio: Record<string, Blob> = {};
    const answers: SpeakingPracticeBundle["answers"] = [];

    for (const turn of this.recordedTurns) {
      const recorded = await (turn.audio ?? Promise.resolve(null));
      const matchedIds = this.part === 2
        ? [...learnerLines.keys()]
        : turn.itemIds.filter(id => learnerLines.has(id));
      for (const id of matchedIds) usedLineIds.add(id);
      const transcript = matchedIds.map(id => learnerLines.get(id)?.trim() ?? "").filter(Boolean).join(" ");
      if (!recorded && !transcript) continue;
      const sampleId = `P${this.part}-${answers.length + 1}`;
      if (recorded) audio[sampleId] = recorded.blob;
      answers.push({
        sampleId,
        ...(turn.question ? { question: turn.question } : {}),
        ...(transcript ? { transcript } : {}),
        durationMs: recorded?.durationMs ?? 0,
        audio: Boolean(recorded),
      });
    }

    for (const [id, transcript] of learnerLines) {
      if (usedLineIds.has(id) || !transcript.trim()) continue;
      answers.push({
        sampleId: `P${this.part}-${answers.length + 1}`,
        transcript: transcript.trim(),
        durationMs: 0,
        audio: false,
      });
    }

    if (!answers.length) return null;
    return {
      part: this.part,
      task: [this.topic.prompt, ...(this.topic.cues ?? [])].join("\n"),
      questions,
      answers,
      audio,
    };
  }

  private reviewLines() {
    return [...this.captions.values()].filter(line => this.confirmed.has(line.id) && line.text.trim());
  }

  private complete(bundle: SpeakingPracticeBundle | null, reason: string) {
    if (this.closed) return;
    const lines = this.reviewLines();
    this.close();
    this.events.finished(lines, bundle, reason);
  }

  interrupt() { this.complete(null, t("speaking.error.interrupted")); }

  private close() {
    if (this.closed) return;
    clearTimeout(this.timer);
    clearTimeout(this.drainTimer);
    this.drainTimer = undefined;
    this.recorder?.dispose();
    this.recorder = undefined;
    this.connection.close();
  }
}
