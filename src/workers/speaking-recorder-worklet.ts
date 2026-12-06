// Compiled to /speaking-recorder-worklet.js by vite.config.ts. It runs in the
// AudioWorkletGlobalScope, which is why the needed globals are declared here.
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
  constructor(options?: unknown);
  process(inputs: Float32Array[][], outputs: Float32Array[][], parameters: Record<string, Float32Array>): boolean;
}

declare function registerProcessor(name: string, processorCtor: new (options?: unknown) => AudioWorkletProcessor): void;

const chunkFrames = 4096;

class SpeakingRecorderProcessor extends AudioWorkletProcessor {
  private activeTurn: string | null = null;
  private readonly buffer = new Float32Array(chunkFrames);
  private buffered = 0;

  constructor() {
    super();
    this.port.onmessage = (event: MessageEvent) => {
      const data = event.data as { type?: string; turnId?: string } | null;
      if (data?.type === "start" && typeof data.turnId === "string") {
        this.flush();
        this.activeTurn = data.turnId;
      } else if (data?.type === "stop") {
        const stopped = this.activeTurn;
        this.flush();
        this.activeTurn = null;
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

  process(inputs: Float32Array[][]): boolean {
    const source = inputs[0]?.[0];
    if (!this.activeTurn || !source?.length) return true;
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
