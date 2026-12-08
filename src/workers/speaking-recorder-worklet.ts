// Compiled to /speaking-recorder-worklet.js by vite.config.ts. It runs in the
// AudioWorkletGlobalScope, which is why the needed globals are declared here.
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
  constructor(options?: unknown);
  process(inputs: Float32Array[][], outputs: Float32Array[][], parameters: Record<string, Float32Array>): boolean;
}

declare function registerProcessor(name: string, processorCtor: new (options?: unknown) => AudioWorkletProcessor): void;
declare const sampleRate: number;

const chunkFrames = 4096;
// Keep the audio just before a turn starts so a VAD event's network latency does
// not clip the first word of a short answer.
const preRollFrames = Math.max(chunkFrames, Math.round(sampleRate * 0.8));

class SpeakingRecorderProcessor extends AudioWorkletProcessor {
  private activeTurn: string | null = null;
  private readonly buffer = new Float32Array(chunkFrames);
  private buffered = 0;
  private readonly preRoll = new Float32Array(preRollFrames);
  private preRollLength = 0;
  private preRollStart = 0;

  constructor() {
    super();
    this.port.onmessage = (event: MessageEvent) => {
      const data = event.data as { type?: string; turnId?: string } | null;
      if (data?.type === "start" && typeof data.turnId === "string") {
        this.flush();
        this.activeTurn = data.turnId;
        const preRoll = this.takePreRoll();
        if (preRoll) this.port.postMessage({ type: "chunk", turnId: data.turnId, samples: preRoll }, [preRoll.buffer]);
      } else if (data?.type === "stop") {
        const stopped = this.activeTurn;
        this.flush();
        this.activeTurn = null;
        this.preRollLength = 0;
        // Acknowledging after the final flush lets the main thread forward every
        // chunk before it tells the encoder to finish this turn.
        if (stopped) this.port.postMessage({ type: "stopped", turnId: stopped });
      }
    };
  }

  private flush() {
    if (!this.activeTurn || this.buffered === 0) return;
    const samples = this.buffer.slice(0, this.buffered);
    this.port.postMessage({ type: "chunk", turnId: this.activeTurn, samples }, [samples.buffer]);
    this.buffered = 0;
  }

  private remember(source: Float32Array) {
    for (let index = 0; index < source.length; index += 1) {
      if (this.preRollLength < preRollFrames) {
        this.preRoll[(this.preRollStart + this.preRollLength) % preRollFrames] = source[index]!;
        this.preRollLength += 1;
      } else {
        this.preRoll[this.preRollStart] = source[index]!;
        this.preRollStart = (this.preRollStart + 1) % preRollFrames;
      }
    }
  }

  private takePreRoll(): Float32Array | null {
    if (this.preRollLength === 0) return null;
    const output = new Float32Array(this.preRollLength);
    for (let index = 0; index < output.length; index += 1) {
      output[index] = this.preRoll[(this.preRollStart + index) % preRollFrames]!;
    }
    this.preRollLength = 0;
    this.preRollStart = 0;
    return output;
  }

  process(inputs: Float32Array[][]): boolean {
    const source = inputs[0]?.[0];
    if (!source?.length) return true;
    if (!this.activeTurn) {
      this.remember(source);
      return true;
    }
    let offset = 0;
    while (offset < source.length) {
      const take = Math.min(source.length - offset, chunkFrames - this.buffered);
      this.buffer.set(source.subarray(offset, offset + take), this.buffered);
      this.buffered += take;
      offset += take;
      if (this.buffered === chunkFrames) this.flush();
    }
    return true;
  }
}

registerProcessor("speaking-recorder", SpeakingRecorderProcessor);
