import { encodeMp3, mergeChunks, resample, targetRate, trimSilence } from "./speaking-mp3.js";

interface TurnBuffer {
  sampleRate: number;
  chunks: Float32Array[];
}

const turns = new Map<string, TurnBuffer>();
const scope = globalThis as unknown as {
  onmessage: ((event: MessageEvent) => void) | null;
  postMessage(message: unknown, transfer?: Transferable[]): void;
};

function finish(turnId: string) {
  const turn = turns.get(turnId);
  turns.delete(turnId);
  if (!turn) {
    scope.postMessage({ type: "failed", turnId, reason: "missing" });
    return;
  }
  try {
    const input = resample(mergeChunks(turn.chunks), turn.sampleRate);
    // Release the per-turn PCM chunks before the CPU-heavy encode.
    turn.chunks.length = 0;
    const trimmed = trimSilence(input);
    if (!trimmed) {
      scope.postMessage({ type: "failed", turnId, reason: "silent" });
      return;
    }
    const mp3 = encodeMp3(trimmed);
    const durationMs = Math.round((trimmed.length / targetRate) * 1000);
    if (!mp3.length || durationMs < 300) {
      scope.postMessage({ type: "failed", turnId, reason: "empty" });
      return;
    }
    const transferred = mp3.buffer.slice(mp3.byteOffset, mp3.byteOffset + mp3.byteLength);
    scope.postMessage({ type: "encoded", turnId, mp3: transferred, durationMs }, [transferred]);
  } catch (error) {
    scope.postMessage({ type: "failed", turnId, reason: error instanceof Error ? error.message : "encode" });
  }
}

scope.onmessage = (event: MessageEvent) => {
  const data = event.data as {
    type?: string; turnId?: string; sampleRate?: number; samples?: Float32Array;
  } | null;
  if (!data?.type || typeof data.turnId !== "string") return;
  if (data.type === "begin") {
    turns.set(data.turnId, { sampleRate: data.sampleRate || targetRate, chunks: [] });
    return;
  }
  if (data.type === "chunk") {
    if (data.samples instanceof Float32Array) turns.get(data.turnId)?.chunks.push(data.samples);
    return;
  }
  if (data.type === "finish") {
    finish(data.turnId);
    return;
  }
  if (data.type === "discard") turns.delete(data.turnId);
};
