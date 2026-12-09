import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { HttpError } from "../server/http-error.js";
import { readClip } from "../server/services/speaking-clip.js";

const mp3 = (extra = 0) => Buffer.concat([Buffer.from([0xff, 0xfb, 0x90, 0x64]), Buffer.alloc(300 + extra)]);
const file = (bytes: Buffer, type = "audio/mpeg") => new File([Uint8Array.from(bytes)], "clip.mp3", { type });

function rejectsWith(message: string) {
  return (error: unknown) => error instanceof HttpError && error.status === 400 && error.message === message;
}

describe("speaking clip uploads", () => {
  it("returns the bytes of a valid MP3 clip", async () => {
    const bytes = mp3();
    assert.deepEqual(await readClip(file(bytes), "P1-1", { maxBytes: 3_500_000, checkMime: true }), bytes);
  });

  it("rejects missing or text entries", async () => {
    await assert.rejects(readClip(null, "P1-1", { maxBytes: 1000, checkMime: true }), rejectsWith("缺少作答 P1-1 的音频。"));
    await assert.rejects(readClip("text", "P1-1", { maxBytes: 1000, checkMime: true }), rejectsWith("缺少作答 P1-1 的音频。"));
  });

  it("rejects empty and oversized clips", async () => {
    await assert.rejects(readClip(file(Buffer.alloc(0)), "P1-1", { maxBytes: 1000, checkMime: true }), rejectsWith("作答 P1-1 的音频大小无效。"));
    await assert.rejects(readClip(file(mp3(1000)), "P1-1", { maxBytes: 300, checkMime: true }), rejectsWith("作答 P1-1 的音频大小无效。"));
  });

  it("applies the batch minimum before the MP3 check", async () => {
    const short = file(mp3().subarray(0, 100));
    await assert.rejects(readClip(short, "P1-1", { minBytes: 256, maxBytes: 3_500_000, checkMime: true }), rejectsWith("作答 P1-1 的音频大小无效。"));
    await assert.rejects(readClip(short, "P1-1", { maxBytes: 3_500_000, checkMime: true }), rejectsWith("作答 P1-1 不是有效的 MP3 音频。"));
  });

  it("checks the MIME type only when requested", async () => {
    const text = file(mp3(), "text/plain");
    await assert.rejects(readClip(text, "P1-1", { maxBytes: 3_500_000, checkMime: true }), rejectsWith("作答 P1-1 的音频格式无效。"));
    assert.equal((await readClip(text, "P1-1", { maxBytes: 3_500_000, checkMime: false })).length, mp3().length);
    assert.equal((await readClip(file(mp3(), "application/octet-stream"), "P1-1", { maxBytes: 3_500_000, checkMime: true })).length, mp3().length);
  });

  it("rejects bytes that are not MP3", async () => {
    await assert.rejects(readClip(file(Buffer.alloc(400, 7)), "P2-3", { maxBytes: 3_500_000, checkMime: true }), rejectsWith("作答 P2-3 不是有效的 MP3 音频。"));
  });
});
