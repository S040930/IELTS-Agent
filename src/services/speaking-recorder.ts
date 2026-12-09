export interface RecordedTurnAudio {
  blob: Blob;
  durationMs: number;
}

/** The mock exam only needs these operations; tests can provide a lightweight fake. */
export interface SpeakingTurnRecorderLike {
  beginTurn(turnId: string): void;
  endTurn(turnId: string): Promise<RecordedTurnAudio | null>;
  discardTurn(turnId: string): void;
  flushAll(): Promise<void>;
  dispose(): void;
}

interface PendingTurn {
  promise: Promise<RecordedTurnAudio | null>;
  resolve: (value: RecordedTurnAudio | null) => void;
  timer?: ReturnType<typeof setTimeout>;
}

const encodeTimeout = 10_000;

/**
 * Records the candidate's in-memory microphone stream per formal answer turn,
 * resamples and MP3-encodes off the main thread, and releases raw PCM immediately.
 */
export class SpeakingTurnRecorder implements SpeakingTurnRecorderLike {
  private context?: AudioContext;
  private source?: MediaStreamAudioSourceNode;
  private node?: AudioWorkletNode;
  private sink?: GainNode;
  private worker?: Worker;
  private active?: string;
  private ready = false;
  private disposed = false;
  private readonly pending = new Map<string, PendingTurn>();
  private readonly results = new Map<string, RecordedTurnAudio | null>();
  private readonly discarded = new Set<string>();
  private readonly finishing = new Set<string>();

  constructor(private readonly stream: MediaStream) {}

  get available() { return this.ready; }

  async start(): Promise<void> {
    if (typeof AudioWorkletNode === "undefined" || typeof Worker === "undefined") return;
    try {
      const context = new AudioContext();
      this.context = context;
      await context.audioWorklet.addModule("/speaking-recorder-worklet.js");
      if (this.disposed) return;
      const worker = new Worker(new URL("../workers/speaking-mp3.worker.ts", import.meta.url), { type: "module" });
      this.worker = worker;
      worker.onmessage = (event: MessageEvent) => this.receive(event);
      worker.onerror = (event) => {
        console.warn("[speaking] MP3 worker failed", event.message || "unknown error");
        this.failAll();
      };
      const source = context.createMediaStreamSource(this.stream);
      const node = new AudioWorkletNode(context, "speaking-recorder");
      const sink = context.createGain();
      sink.gain.value = 0;
      node.port.onmessage = (event: MessageEvent) => this.fromWorklet(event);
      source.connect(node);
      node.connect(sink);
      sink.connect(context.destination);
      this.source = source;
      this.node = node;
      this.sink = sink;
      await context.resume();
      this.ready = !this.disposed;
    } catch (error) {
      console.warn("[speaking] recorder unavailable", error instanceof Error ? error.message : String(error));
      this.dispose();
    }
  }

  beginTurn(turnId: string): void {
    if (!this.ready || this.disposed) return;
    if (this.active && this.active !== turnId) this.endTurn(this.active);
    this.active = turnId;
    this.discarded.delete(turnId);
    this.worker?.postMessage({ type: "begin", turnId, sampleRate: this.context?.sampleRate ?? 48_000 });
    this.node?.port.postMessage({ type: "start", turnId });
  }

  endTurn(turnId: string): Promise<RecordedTurnAudio | null> {
    if (!this.ready || this.disposed || this.discarded.has(turnId)) return Promise.resolve(null);
    if (this.results.has(turnId)) return Promise.resolve(this.results.get(turnId) ?? null);
    const existing = this.pending.get(turnId);
    if (existing) return existing.promise;
    let resolve!: (value: RecordedTurnAudio | null) => void;
    const promise = new Promise<RecordedTurnAudio | null>((done) => { resolve = done; });
    const pending: PendingTurn = { promise, resolve };
    this.pending.set(turnId, pending);
    pending.timer = setTimeout(() => this.settle(turnId, null), encodeTimeout);
    if (this.active === turnId) {
      this.active = undefined;
      this.node?.port.postMessage({ type: "stop", turnId });
      // If the worklet has already stopped (for example after an error), finish now.
      // Otherwise its "stopped" acknowledgement asks the worker to encode first.
      // Give the main thread a full second to deliver the final chunk before
      // falling back to finishing without it.
      setTimeout(() => {
        if (this.pending.has(turnId) && !this.discarded.has(turnId)) this.finishOnce(turnId);
      }, 1_000);
    } else {
      this.finishOnce(turnId);
    }
    return promise;
  }

  discardTurn(turnId: string): void {
    if (this.discarded.has(turnId)) return;
    this.discarded.add(turnId);
    if (this.active === turnId) {
      this.active = undefined;
      this.node?.port.postMessage({ type: "stop", turnId });
    }
    this.worker?.postMessage({ type: "discard", turnId });
    this.results.delete(turnId);
    this.settle(turnId, null);
  }

  async flushAll(): Promise<void> {
    const promises = [...this.pending.values()].map(turn => turn.promise);
    if (!promises.length) return;
    await Promise.race([
      Promise.all(promises),
      new Promise<void>(resolve => setTimeout(resolve, encodeTimeout + 1_000)),
    ]);
    // A stuck encode must not hold the exam on the result page; treat it as unavailable.
    for (const turnId of [...this.pending.keys()]) this.settle(turnId, null);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.ready = false;
    if (this.active) {
      this.active = undefined;
      this.node?.port.postMessage({ type: "stop" });
    }
    this.node?.port.close();
    this.worker?.terminate();
    this.worker = undefined;
    this.node?.disconnect();
    this.source?.disconnect();
    this.sink?.disconnect();
    if (this.context && this.context.state !== "closed") void this.context.close().catch(() => undefined);
    this.context = undefined;
    for (const turn of [...this.pending.keys()]) this.settle(turn, null);
  }

  private fromWorklet(event: MessageEvent) {
    const data = event.data as { type?: string; turnId?: string; samples?: Float32Array } | null;
    if (data?.type === "chunk" && typeof data.turnId === "string" && data.samples instanceof Float32Array) {
      this.worker?.postMessage({ type: "chunk", turnId: data.turnId, samples: data.samples }, [data.samples.buffer]);
      return;
    }
    if (data?.type === "stopped" && typeof data.turnId === "string") {
      if (this.pending.has(data.turnId) && !this.discarded.has(data.turnId)) this.finishOnce(data.turnId);
    }
  }

  private finishOnce(turnId: string) {
    if (this.finishing.has(turnId) || this.discarded.has(turnId)) return;
    this.finishing.add(turnId);
    this.worker?.postMessage({ type: "finish", turnId });
  }

  private receive(event: MessageEvent) {
    const data = event.data as { type?: string; turnId?: string; mp3?: ArrayBuffer; durationMs?: number } | null;
    if (!data?.type || typeof data.turnId !== "string" || this.discarded.has(data.turnId)) return;
    if (data.type === "encoded" && data.mp3 instanceof ArrayBuffer) {
      const audio: RecordedTurnAudio = {
        blob: new Blob([data.mp3], { type: "audio/mpeg" }),
        durationMs: Math.max(0, Math.round(data.durationMs ?? 0)),
      };
      this.results.set(data.turnId, audio);
      this.settle(data.turnId, audio);
      return;
    }
    if (data.type === "failed") {
      this.results.set(data.turnId, null);
      this.settle(data.turnId, null);
    }
  }

  private settle(turnId: string, value: RecordedTurnAudio | null) {
    const pending = this.pending.get(turnId);
    if (!pending) return;
    this.pending.delete(turnId);
    if (pending.timer) clearTimeout(pending.timer);
    pending.resolve(value);
  }

  private failAll() {
    for (const turnId of [...this.pending.keys()]) this.settle(turnId, null);
  }
}

/** Creates and starts the default recorder; returns null when Web Audio recording is unavailable. */
export async function startSpeakingRecorder(stream: MediaStream): Promise<SpeakingTurnRecorderLike | null> {
  const recorder = new SpeakingTurnRecorder(stream);
  await recorder.start();
  return recorder.available ? recorder : null;
}
