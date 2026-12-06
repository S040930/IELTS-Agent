import { Mp3Encoder } from "@breezystack/lamejs";

const targetRate = 24_000;
const bitrateKbps = 32;
const marginSeconds = 0.4;
const minimumSeconds = 0.35;

interface TurnBuffer {
  sampleRate: number;
  chunks: Float32Array[];
}

const turns = new Map<string, TurnBuffer>();
const scope = globalThis as unknown as {
  onmessage: ((event: MessageEvent) => void) | null;
  postMessage(message: unknown, transfer?: Transferable[]): void;
};

function merged(chunks: readonly Float32Array[]): Float32Array {
  const length = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  if (length === 0) return new Float32Array(0);
  if (chunks.length === 1 && chunks[0]!.length === length) return chunks[0]!;
  const output = new Float32Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    output.set(chunk, offset);
    offset += chunk.length;
  }
  return output;
}

function resample(input: Float32Array, inputRate: number): Float32Array {
  if (inputRate === targetRate || input.length === 0) return input;
  const ratio = targetRate / inputRate;
  const length = Math.max(1, Math.round(input.length * ratio));
  const output = new Float32Array(length);
  for (let index = 0; index < length; index += 1) {
    const position = index / ratio;
    const left = Math.min(input.length - 1, Math.floor(position));
    const fraction = position - left;
    const right = Math.min(input.length - 1, left + 1);
    output[index] = input[left]! * (1 - fraction) + input[right]! * fraction;
  }
  return output;
}

function trimSilence(input: Float32Array): Float32Array | null {
  const windowSize = 240; // 10 ms at 24 kHz
  const windows = Math.floor(input.length / windowSize);
  if (windows === 0) return null;
  const energies = new Float32Array(windows);
  let peak = 0;
  for (let window = 0; window < windows; window += 1) {
    let sum = 0;
    const start = window * windowSize;
    for (let index = start; index < start + windowSize; index += 1) sum += input[index]! * input[index]!;
    const rms = Math.sqrt(sum / windowSize);
    energies[window] = rms;
    if (rms > peak) peak = rms;
  }
  // A turn with no meaningful energy is not assessable and is excluded.
  if (peak < 0.0015) return null;
  const threshold = Math.max(0.0012, peak * 0.12);
  let first = -1;
  let last = -1;
  for (let window = 0; window < windows; window += 1) {
    if (energies[window]! >= threshold) {
      if (first === -1) first = window;
      last = window;
    }
  }
  if (first === -1) return null;
  const margin = Math.round(marginSeconds * targetRate);
  const start = Math.max(0, first * windowSize - margin);
  const end = Math.min(input.length, (last + 1) * windowSize + margin);
  if ((end - start) / targetRate < minimumSeconds) return null;
  return start === 0 && end === input.length ? input : input.slice(start, end);
}

function encode(input: Float32Array): Uint8Array {
  const pcm = new Int16Array(input.length);
  for (let index = 0; index < input.length; index += 1) {
    const sample = Math.max(-1, Math.min(1, input[index]!));
    pcm[index] = sample < 0 ? Math.round(sample * 0x8000) : Math.round(sample * 0x7fff);
  }
  const encoder = new Mp3Encoder(1, targetRate, bitrateKbps);
  const blocks: Uint8Array[] = [];
  const blockSize = 1152;
  for (let offset = 0; offset < pcm.length; offset += blockSize) {
    const block = encoder.encodeBuffer(pcm.subarray(offset, Math.min(pcm.length, offset + blockSize)));
    if (block.length) blocks.push(block);
  }
  const tail = encoder.flush();
  if (tail.length) blocks.push(tail);
  const length = blocks.reduce((sum, block) => sum + block.length, 0);
  const output = new Uint8Array(length);
  let offset = 0;
  for (const block of blocks) {
    output.set(block, offset);
    offset += block.length;
  }
  return output;
}

function finish(turnId: string) {
  const turn = turns.get(turnId);
  turns.delete(turnId);
  if (!turn) {
    scope.postMessage({ type: "failed", turnId, reason: "missing" });
    return;
  }
  try {
    const input = resample(merged(turn.chunks), turn.sampleRate);
    // Release the per-turn PCM chunks before the CPU-heavy encode.
    turn.chunks.length = 0;
    const trimmed = trimSilence(input);
    if (!trimmed) {
      scope.postMessage({ type: "failed", turnId, reason: "silent" });
      return;
    }
    const mp3 = encode(trimmed);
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
