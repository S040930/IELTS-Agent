import assert from "node:assert/strict";
import { test } from "node:test";
import { localAudioActivity, prepareAudio, setAudioCacheAccount } from "../src/services/audio-cache.js";

class FakeAudio {
  duration = 12;
  src = "";
  preload = "";
  onloadedmetadata?: () => void;
  load() { if (this.src) queueMicrotask(() => this.onloadedmetadata?.()); }
  removeAttribute() { this.src = ""; }
}

test("complete recordings are reused offline across preparation and all mock sections, scoped to account", async t => {
  Object.defineProperty(globalThis, "Audio", { configurable: true, value: FakeAudio });
  t.after(() => { Reflect.deleteProperty(globalThis, "Audio"); setAudioCacheAccount(undefined); });
  setAudioCacheAccount("alice");
  const fetcher = t.mock.method(globalThis, "fetch", async (_url: unknown, init?: RequestInit) => {
    assert.equal(new Headers(init?.headers).get("x-ielts-account"), "alice");
    assert.equal(new Headers(init?.headers).has("range"), false);
    return new Response("full audio", { headers: { "content-type": "audio/wav", "content-length": "10" } });
  });
  const activity = { audioUrl: "/assets/one.wav", audioSections: [{ audioUrl: "/assets/one.wav" }, { audioUrl: "/assets/two.wav" }] };
  const prepared = await prepareAudio(activity, new AbortController().signal);
  assert.deepEqual(prepared.durations, [12, 12]);
  assert.equal(fetcher.mock.callCount(), 2);
  const local = localAudioActivity(activity, prepared);
  assert.ok(local.audioSections.every(section => section.audioUrl.startsWith("blob:")));
  assert.equal(activity.audioUrl, "/assets/one.wav");
  prepared.release();
  fetcher.mock.mockImplementation(async () => { throw new Error("offline"); });
  const resumed = await prepareAudio(activity, new AbortController().signal);
  assert.equal(resumed.urls.get(activity.audioUrl), local.audioUrl);
  assert.equal(fetcher.mock.callCount(), 2);
  resumed.release();
  setAudioCacheAccount("bob");
  await assert.rejects(prepareAudio(activity, new AbortController().signal), /offline/);
  setAudioCacheAccount(undefined);
});

test("failed, partial and oversized downloads never become playable cached material", async t => {
  Object.defineProperty(globalThis, "Audio", { configurable: true, value: FakeAudio });
  t.after(() => { Reflect.deleteProperty(globalThis, "Audio"); setAudioCacheAccount(undefined); });
  setAudioCacheAccount("alice");
  const fetcher = t.mock.method(globalThis, "fetch", async () => new Response("part", { status: 206 }));
  const activity = { audioUrl: "/assets/fail.wav" };
  await assert.rejects(prepareAudio(activity, new AbortController().signal));
  fetcher.mock.mockImplementation(async () => new Response("part", { headers: { "content-length": "100" } }));
  await assert.rejects(prepareAudio(activity, new AbortController().signal));
  fetcher.mock.mockImplementation(async () => new Response("part", { headers: { "content-length": String(65 * 1024 * 1024) } }));
  await assert.rejects(prepareAudio(activity, new AbortController().signal));
  assert.equal(fetcher.mock.callCount(), 3);
  await assert.rejects(prepareAudio({ audioUrl: "https://other.test/audio" }, new AbortController().signal));
  assert.equal(fetcher.mock.callCount(), 3);
  const controller = new AbortController(); controller.abort();
  await assert.rejects(prepareAudio(activity, controller.signal), { name: "AbortError" });
  assert.equal(fetcher.mock.callCount(), 3);
  setAudioCacheAccount(undefined);
});

test("cancelling a partial stream aborts the request", async t => {
  Object.defineProperty(globalThis, "Audio", { configurable: true, value: FakeAudio });
  t.after(() => { Reflect.deleteProperty(globalThis, "Audio"); setAudioCacheAccount(undefined); });
  setAudioCacheAccount("alice");
  const controller = new AbortController();
  t.mock.method(globalThis, "fetch", async (_url: unknown, init?: RequestInit) => new Response(new ReadableStream({
    start(stream) {
      stream.enqueue(new Uint8Array([1]));
      init?.signal?.addEventListener("abort", () => stream.error(new DOMException("Aborted", "AbortError")), { once: true });
    },
  })));
  await assert.rejects(prepareAudio({ audioUrl: "/assets/abort.wav" }, controller.signal, () => controller.abort()), { name: "AbortError" });
  setAudioCacheAccount(undefined);
});
