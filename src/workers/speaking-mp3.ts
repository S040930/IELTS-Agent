import { Mp3Encoder } from "@breezystack/lamejs";

// At 24 kHz and 32 kbps, this encoder produces nearly silent audio.
export const targetRate = 22_050;
export const bitrateKbps = 32;
const marginSeconds = 0.4;
const minimumSeconds = 0.35;

export function mergeChunks(chunks: readonly Float32Array[]): Float32Array {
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

export function resample(input: Float32Array, inputRate: number): Float32Array {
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

export function trimSilence(input: Float32Array): Float32Array | null {
  const windowSize = Math.round(targetRate * 0.01);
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
  // A single click or microphone bump can be the loudest window in a turn.
  // Use a high percentile instead of the peak so one transient cannot raise
  // the gate above normal speech and cut the answer down to that transient.
  const sorted = Array.from(energies).sort((left, right) => left - right);
  const reference = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.9))]!;
  const threshold = Math.max(0.0012, reference * 0.1);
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

export function encodeMp3(input: Float32Array): Uint8Array {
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
