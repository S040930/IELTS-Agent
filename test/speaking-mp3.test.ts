import assert from "node:assert/strict";
import { test } from "node:test";
import { encodeMp3, targetRate, trimSilence } from "../src/workers/speaking-mp3.js";

function tone(seconds: number, amplitude: number, frequency: number): Float32Array {
  const samples = new Float32Array(Math.round(targetRate * seconds));
  for (let index = 0; index < samples.length; index += 1) {
    samples[index] = amplitude * Math.sin((2 * Math.PI * frequency * index) / targetRate);
  }
  return samples;
}

test("trimSilence keeps a full answer when one loud transient is present", () => {
  const samples = tone(2, 0.05, 220);
  const click = Math.round(targetRate * 0.01);
  for (let index = 0; index < click; index += 1) {
    samples[index] = samples[index]! + 0.8 * Math.sin((2 * Math.PI * 1000 * index) / targetRate);
  }
  const trimmed = trimSilence(samples);
  assert.ok(trimmed);
  assert.ok(trimmed.length / targetRate > 1.8, `trimmed ${(trimmed.length / targetRate).toFixed(2)}s`);
});

test("trimSilence rejects silence and clips shorter than the minimum", () => {
  assert.equal(trimSilence(new Float32Array(targetRate * 2)), null);
  assert.equal(trimSilence(tone(0.1, 0.2, 220)), null);
});

test("encodeMp3 writes a 22.05 kHz MPEG-2 frame", () => {
  const mp3 = encodeMp3(tone(0.5, 0.2, 440));
  assert.ok(mp3.length > 0);
  let offset = 0;
  if (mp3[0] === 0x49 && mp3[1] === 0x44 && mp3[2] === 0x33) {
    const size = ((mp3[6]! & 0x7f) << 21) | ((mp3[7]! & 0x7f) << 14) | ((mp3[8]! & 0x7f) << 7) | (mp3[9]! & 0x7f);
    offset = 10 + size;
  }
  while (offset + 4 <= mp3.length && !(mp3[offset] === 0xff && (mp3[offset + 1]! & 0xe0) === 0xe0)) offset += 1;
  assert.ok(offset + 4 <= mp3.length);
  const header = ((mp3[offset]! << 24) | (mp3[offset + 1]! << 16) | (mp3[offset + 2]! << 8) | mp3[offset + 3]!) >>> 0;
  assert.equal((header >>> 19) & 0x3, 2, "MPEG-2");
  assert.equal((header >>> 10) & 0x3, 0, "22050 Hz");
});
