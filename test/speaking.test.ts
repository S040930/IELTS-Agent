import { test } from "node:test";
import assert from "node:assert/strict";
import type { IncomingMessage } from "node:http";
import { LearningStore } from "../server/db.js";
import { createSpeakingToken, defaultSpeakingModel, defaultSpeakingVoice, exchangeSpeakingOffer, speakingConfigurationError, speakingModel, speakingVoice } from "../server/services/speaking.js";
import { parseSpeakingRecord, type SpeakingMockRecord, type SpeakingRecord } from "../src/shared/speaking.js";

test("speaking history saves a retry once and only persists the supported text fields", () => {
  const record: SpeakingRecord = {
    id: crypto.randomUUID(), part: 2, topic: "A quiet place", endedAt: new Date().toISOString(),
    lines: [{ id: "one", role: "learner", text: "I often visit a park." }], feedback: null,
  };
  assert.deepEqual(parseSpeakingRecord({ ...record, recording: "unwanted" }), record);
  assert.equal(parseSpeakingRecord({ ...record, feedback: {} }), null);
  const store = new LearningStore(":memory:");
  try {
    store.saveSpeaking(record);
    store.saveSpeaking(record);
    assert.deepEqual(store.speakingRecord(record.id), record);
    assert.deepEqual(store.speakingHistory().map(row => ({ ...row })), [{ id: record.id, part: 2, topic: record.topic, endedAt: record.endedAt }]);
    assert.equal(store.attempts().length, 0);
  } finally { store.close(); }
});

test("mock records keep an optional scoring failure and older records still load", () => {
  const section = (title: string) => ({ title: { en: title, zh: "分段" }, lines: [] });
  const record: SpeakingMockRecord = {
    id: crypto.randomUUID(), part: 0, topic: "2026-09", endedAt: new Date().toISOString(),
    sections: { 1: section("Work and study"), 2: section("A quiet place"), 3: section("A quiet place") },
    feedback: null, reviewFailure: "timeout",
    missingAudioParts: [2], partReviews: { 1: { note: "Short answers stay on topic.", sampleIds: ["P1-1"] } },
  };
  assert.deepEqual(parseSpeakingRecord(record), record);
  for (const failure of ["no_answers", "timeout", "disconnected", "invalid", "unavailable", "payload_too_large"] as const) {
    assert.deepEqual(parseSpeakingRecord({ ...record, reviewFailure: failure }), { ...record, reviewFailure: failure });
  }
  const old = { ...record, id: crypto.randomUUID() };
  delete old.reviewFailure;
  delete old.missingAudioParts;
  delete old.partReviews;
  assert.deepEqual(parseSpeakingRecord(old), old);
  assert.equal(parseSpeakingRecord({ ...record, reviewFailure: "unknown" }), null);

  const store = new LearningStore(":memory:");
  try {
    store.saveSpeaking(record);
    assert.deepEqual(store.speakingRecord(record.id), record);
    store.saveSpeaking(old);
    assert.deepEqual(store.speakingRecord(old.id), old);
    assert.equal(store.speakingHistory().length, 2);
  } finally { store.close(); }
});

test("SDP exchange pins upstream, forwards audio offer and translates provider auth errors", async (t) => {
  t.mock.method(globalThis, "fetch", async (url: URL, init: RequestInit) => {
    assert.equal(url.href, "https://demo.cn-beijing.maas.aliyuncs.com/api/v1/webrtc/realtime?model=qwen3.8-omni-flash-realtime");
    assert.equal(new Headers(init.headers).get("authorization"), "Bearer test");
    assert.equal(init.body, offer);
    return new Response(offer);
  });
  const key = process.env.DASHSCOPE_API_KEY;
  const host = process.env.IELTS_REALTIME_HOST;
  const model = process.env.IELTS_SPEAKING_MODEL;
  const offer = "v=0\r\nm=audio 9 RTP/AVP 0\r\n";
  const request = { headers: { "content-type": "application/sdp" }, async *[Symbol.asyncIterator]() { yield Buffer.from(offer); } } as unknown as IncomingMessage;
  try {
    delete process.env.IELTS_SPEAKING_MODEL;
    process.env.DASHSCOPE_API_KEY = "  test\n";
    process.env.IELTS_REALTIME_HOST = " demo.cn-beijing.maas.aliyuncs.com ";
    assert.equal(await exchangeSpeakingOffer(request), offer);
    const logs: unknown[][] = [];
    t.mock.method(console, "error", (...args: unknown[]) => { logs.push(args); });
    t.mock.method(globalThis, "fetch", async () => {
      throw new TypeError("fetch failed", { cause: Object.assign(new Error("connect ETIMEDOUT"), { code: "ETIMEDOUT" }) });
    });
    await assert.rejects(exchangeSpeakingOffer(request), /连接百炼超时/);
    assert.equal(logs.length, 1);
    assert.match(JSON.stringify(logs[0]), /ETIMEDOUT/);
    assert.doesNotMatch(JSON.stringify(logs[0]), /test/);
    t.mock.method(globalThis, "fetch", async () => new Response("", { status: 401 }));
    await assert.rejects(exchangeSpeakingOffer(request), /鉴权失败/);
    delete process.env.DASHSCOPE_API_KEY;
    await assert.rejects(exchangeSpeakingOffer(request), /DASHSCOPE_API_KEY/);
  } finally {
    if (key === undefined) delete process.env.DASHSCOPE_API_KEY; else process.env.DASHSCOPE_API_KEY = key;
    if (host === undefined) delete process.env.IELTS_REALTIME_HOST; else process.env.IELTS_REALTIME_HOST = host;
    if (model === undefined) delete process.env.IELTS_SPEAKING_MODEL; else process.env.IELTS_SPEAKING_MODEL = model;
  }
});

test("speaking model defaults and can be overridden by IELTS_SPEAKING_MODEL", () => {
  const previous = process.env.IELTS_SPEAKING_MODEL;
  try {
    delete process.env.IELTS_SPEAKING_MODEL;
    assert.equal(speakingModel(), defaultSpeakingModel);
    process.env.IELTS_SPEAKING_MODEL = "custom-realtime-model";
    assert.equal(speakingModel(), "custom-realtime-model");
  } finally {
    if (previous === undefined) delete process.env.IELTS_SPEAKING_MODEL; else process.env.IELTS_SPEAKING_MODEL = previous;
  }
});

test("speaking voice defaults and can be overridden by IELTS_SPEAKING_VOICE", () => {
  const previous = process.env.IELTS_SPEAKING_VOICE;
  try {
    delete process.env.IELTS_SPEAKING_VOICE;
    assert.equal(speakingVoice(), defaultSpeakingVoice);
    process.env.IELTS_SPEAKING_VOICE = "Cherry";
    assert.equal(speakingVoice(), "Cherry");
  } finally {
    if (previous === undefined) delete process.env.IELTS_SPEAKING_VOICE; else process.env.IELTS_SPEAKING_VOICE = previous;
  }
});

test("realtime host accepts Beijing, Shanghai and Singapore workspaces", () => {
  const key = process.env.DASHSCOPE_API_KEY;
  const host = process.env.IELTS_REALTIME_HOST;
  try {
    process.env.DASHSCOPE_API_KEY = "test";
    for (const region of ["cn-beijing", "cn-shanghai", "ap-southeast-1"]) {
      process.env.IELTS_REALTIME_HOST = `demo.${region}.maas.aliyuncs.com`;
      assert.equal(speakingConfigurationError(), null);
    }
    process.env.IELTS_REALTIME_HOST = "demo.us-east-1.maas.aliyuncs.com";
    assert.match(speakingConfigurationError() ?? "", /业务空间域名/);
  } finally {
    if (key === undefined) delete process.env.DASHSCOPE_API_KEY; else process.env.DASHSCOPE_API_KEY = key;
    if (host === undefined) delete process.env.IELTS_REALTIME_HOST; else process.env.IELTS_REALTIME_HOST = host;
  }
});

test("temporary credentials use the workspace token endpoint and reject expired or malformed responses", async t => {
  const original = { ...process.env };
  Object.assign(process.env, { DASHSCOPE_API_KEY: "long-lived-server-key", IELTS_REALTIME_HOST: "demo.cn-beijing.maas.aliyuncs.com" });
  t.after(() => { process.env = original; });
  const expires = Math.floor(Date.now() / 1000) + 60;
  const upstream = t.mock.method(globalThis, "fetch", async (url: URL, init: RequestInit) => {
    assert.equal(url.href, "https://demo.cn-beijing.maas.aliyuncs.com/api/v1/tokens?expire_in_seconds=60");
    assert.equal(new Headers(init.headers).get("authorization"), "Bearer long-lived-server-key");
    assert.equal(init.redirect, "error");
    return Response.json({ token: "st-short-lived", expires_at: expires });
  });
  assert.deepEqual(await createSpeakingToken(), { token: "st-short-lived", expiresAt: expires * 1000 });
  for (const body of [{ token: "long-lived-server-key", expires_at: expires }, { token: "st-expired", expires_at: 0 }, { token: "st-long", expires_at: expires + 1800 }, {}]) {
    upstream.mock.mockImplementation(async () => Response.json(body));
    await assert.rejects(createSpeakingToken(), /临时凭据无效/);
  }
  upstream.mock.mockImplementation(async () => new Response("private provider message", { status: 403 }));
  await assert.rejects(createSpeakingToken(), error => error instanceof Error && !error.message.includes("private provider"));
});
