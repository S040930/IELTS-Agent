import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { test } from "node:test";
import { HttpError } from "../server/http-error.js";
import { assessSpeakingMock, assessSpeakingPractice } from "../server/services/speaking-assessment.js";
import { speakingMockAssessmentRequest } from "../src/shared/speaking-review.js";
import type { MockAssessmentManifest } from "../src/shared/speaking.js";

function withEnvironment(t: { after: (fn: () => void) => void }) {
  const previous = {
    key: process.env.DASHSCOPE_API_KEY,
    host: process.env.IELTS_REALTIME_HOST,
    model: process.env.IELTS_SPEAKING_ASSESSMENT_MODEL,
    effort: process.env.IELTS_SPEAKING_REASONING_EFFORT,
  };
  process.env.DASHSCOPE_API_KEY = "test-key";
  process.env.IELTS_REALTIME_HOST = "workspace.cn-beijing.maas.aliyuncs.com";
  delete process.env.IELTS_SPEAKING_ASSESSMENT_MODEL;
  delete process.env.IELTS_SPEAKING_REASONING_EFFORT;
  t.after(() => {
    for (const [key, value] of [
      ["DASHSCOPE_API_KEY", previous.key],
      ["IELTS_REALTIME_HOST", previous.host],
      ["IELTS_SPEAKING_ASSESSMENT_MODEL", previous.model],
      ["IELTS_SPEAKING_REASONING_EFFORT", previous.effort],
    ] as const) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
}

const manifest: MockAssessmentManifest = {
  parts: [
    { part: 1, task: "Work", questions: ["Do you work?"], answers: [
      { sampleId: "P1-1", question: "Do you work?", transcript: "I work as a teacher and I enjoy it.", durationMs: 12_000, audio: true },
    ] },
    { part: 2, task: "A skill", questions: ["Describe a skill."], answers: [
      { sampleId: "P2-1", question: "Describe a skill.", transcript: "I learned to cook during university.", durationMs: 90_000, audio: true },
    ] },
    { part: 3, task: "Skills", questions: ["Why are skills important?"], answers: [
      { sampleId: "P3-1", question: "Why are skills important?", transcript: "Skills help people adapt to new jobs.", durationMs: 15_000, audio: true },
    ] },
  ],
};

const assessment = () => ({
  advice: "Add one concrete example in Part 3.", quote: "I work as a teacher", revision: "I teach at a secondary school.",
  criteria: {
    fluency: { band: 6, note: "Steady delivery.", evidence: [
      { sampleId: "P1-1", observation: "Keeps the answer moving." },
      { sampleId: "P2-1", observation: "Connects the long turn." },
    ] },
    vocabulary: { band: 6, note: "Names the job directly.", evidence: [
      { sampleId: "P1-1", observation: "Suitable noun.", quote: "I work as a teacher" },
    ] },
    grammar: { band: 6, note: "Time phrase.", evidence: [
      { sampleId: "P2-1", observation: "Uses a prepositional phrase.", quote: "during university" },
    ] },
    pronunciation: { band: 7, note: "Clear stress.", evidence: [
      { sampleId: "P2-1", observation: "Groups the opening clause." },
      { sampleId: "P3-1", observation: "Stresses the contrast." },
    ] },
  },
  partReviews: {
    1: { note: "Short answers are clear.", sampleIds: ["P1-1"] },
    2: { note: "The long turn develops one example.", sampleIds: ["P2-1"] },
    3: { note: "The discussion widens.", sampleIds: ["P3-1"] },
  },
});

function audioBytes(): Buffer {
  return Buffer.concat([Buffer.from([0xff, 0xfb, 0x90, 0x64]), Buffer.alloc(320)]);
}

function multipart(fields: Array<{ name: string; value: string | Buffer; filename?: string; type?: string }>) {
  const boundary = "----ielts" + randomUUID().replace(/-/g, "");
  const chunks: Buffer[] = [];
  for (const field of fields) {
    chunks.push(Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="${field.name}"` +
      `${field.filename ? `; filename="${field.filename}"` : ""}\r\n` +
      `${field.type ? `Content-Type: ${field.type}\r\n` : ""}\r\n`,
    ));
    chunks.push(Buffer.isBuffer(field.value) ? field.value : Buffer.from(field.value));
    chunks.push(Buffer.from("\r\n"));
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`));
  return { body: Buffer.concat(chunks), contentType: `multipart/form-data; boundary=${boundary}` };
}

function formFor(value: MockAssessmentManifest = manifest, include: string[] = ["P1-1", "P2-1", "P3-1"]) {
  const fields: Array<{ name: string; value: string | Buffer; filename?: string; type?: string }> = [
    { name: "manifest", value: JSON.stringify(value) },
  ];
  for (const sampleId of include) {
    fields.push({ name: sampleId, value: audioBytes(), filename: sampleId + ".mp3", type: "audio/mpeg" });
  }
  return multipart(fields);
}

function requestOf(body: Buffer, contentType: string): IncomingMessage {
  return {
    headers: { "content-type": contentType, "content-length": String(body.length) },
    async *[Symbol.asyncIterator]() { yield body; },
  } as unknown as IncomingMessage;
}

function sse(frames: string[]): Response {
  const encoder = new TextEncoder();
  return new Response(new ReadableStream({
    start(controller) {
      for (const frame of frames) controller.enqueue(encoder.encode(frame));
      controller.close();
    },
  }), { status: 200, headers: { "content-type": "text/event-stream" } });
}

function reviewFrames(payload: string): string[] {
  const split = Math.floor(payload.length / 2);
  return [
    `data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: "Check the rubric first." } }] })}\n\n`,
    `data: ${JSON.stringify({ choices: [{ delta: { content: payload.slice(0, split) } }] })}\n\n`,
    `data: ${JSON.stringify({ choices: [{ delta: { content: payload.slice(split) } }] })}\n\n`,
    `data: ${JSON.stringify({
      choices: [],
      usage: {
        prompt_tokens: 120, completion_tokens: 80,
        prompt_tokens_details: { audio_tokens: 100, text_tokens: 20, cached_tokens: 20 },
        completion_tokens_details: { text_tokens: 80, audio_tokens: 0 },
      },
    })}\n\n`,
    "data: [DONE]\n\n",
  ];
}

test("full-recording assessment streams content only and records regional audio usage", async t => {
  withEnvironment(t);
  const form = formFor();
  const payload = JSON.stringify(assessment());
  let body: Record<string, any> | undefined;
  let seenUrl = "";
  let seenAuth = "";
  t.mock.method(globalThis, "fetch", async (url: URL | string, init: RequestInit) => {
    seenUrl = typeof url === "string" ? url : url.href;
    seenAuth = new Headers(init.headers).get("authorization") ?? "";
    body = JSON.parse(String(init.body));
    return sse(reviewFrames(payload));
  });

  const result = await assessSpeakingMock(requestOf(form.body, form.contentType), "en");
  assert.equal(seenUrl, "https://workspace.cn-beijing.maas.aliyuncs.com/compatible-mode/v1/chat/completions");
  assert.equal(seenAuth, "Bearer test-key");
  assert.equal(result.result.feedback.criteria.fluency.band, 6);
  assert.equal(result.result.feedback.criteria.pronunciation.band, 7);
  assert.deepEqual(result.result.missingAudioParts, []);
  assert.equal(result.model, "qwen3.8-omni-flash");
  assert.deepEqual(result.usage, {
    input: 120, output: 80, inputAudio: 100, outputAudio: 0, costCnyNanos: 972_000,
  });
  assert.ok(body);
  assert.equal(body!.model, "qwen3.8-omni-flash");
  assert.equal(body!.stream, true);
  assert.deepEqual(body!.stream_options, { include_usage: true });
  assert.deepEqual(body!.modalities, ["text"]);
  assert.deepEqual(body!.response_format, { type: "json_object" });
  assert.equal(body!.reasoning_effort, "medium");
  const content = body!.messages[0].content as Array<Record<string, any>>;
  assert.equal(content.filter(block => block.type === "input_audio").length, 3);
  assert.ok(content.filter(block => block.type === "input_audio")
    .every(block => block.input_audio.data.startsWith("data:audio/mp3;base64,")));
  const review = speakingMockAssessmentRequest("en", manifest);
  assert.equal(review.hasAudio, true);
});

test("the assessment rejects request bodies over 4 MB before parsing", async t => {
  withEnvironment(t);
  const contentType = "multipart/form-data; boundary=----large";
  const request = {
    headers: { "content-type": contentType, "content-length": String(4 * 1024 * 1024 + 1) },
    async *[Symbol.asyncIterator]() {
      yield Buffer.alloc(2 * 1024 * 1024);
      yield Buffer.alloc(2 * 1024 * 1024 + 1);
    },
  } as unknown as IncomingMessage;
  await assert.rejects(assessSpeakingMock(request, "en"), (error: unknown) =>
    error instanceof HttpError && error.status === 413);
});

test("missing, malformed and mismatched MP3 files are rejected without calling the model", async t => {
  withEnvironment(t);
  let calls = 0;
  t.mock.method(globalThis, "fetch", async () => { calls += 1; return new Response("{}"); });

  const missing = formFor(manifest, ["P1-1", "P2-1"]);
  await assert.rejects(assessSpeakingMock(requestOf(missing.body, missing.contentType), "en"), (error: unknown) =>
    error instanceof HttpError && error.status === 400 && /P3-1/.test(error.message));

  const badFields = [
    { name: "manifest", value: JSON.stringify(manifest) },
    { name: "P1-1", value: Buffer.from("not an mp3 file but long enough to pass the length check"), filename: "P1-1.mp3", type: "audio/mpeg" },
    { name: "P2-1", value: audioBytes(), filename: "P2-1.mp3", type: "audio/mpeg" },
    { name: "P3-1", value: audioBytes(), filename: "P3-1.mp3", type: "audio/mpeg" },
  ];
  const bad = multipart(badFields);
  await assert.rejects(assessSpeakingMock(requestOf(bad.body, bad.contentType), "en"), (error: unknown) =>
    error instanceof HttpError && error.status === 400 && /MP3/.test(error.message));

  const mismatched = formFor(manifest, ["P1-1", "P2-1", "wrong-1"]);
  await assert.rejects(assessSpeakingMock(requestOf(mismatched.body, mismatched.contentType), "en"), (error: unknown) =>
    error instanceof HttpError && error.status === 400);
  assert.equal(calls, 0);
});

test("provider auth, rate limits and unusable model output map to clear failures", async t => {
  withEnvironment(t);
  const form = formFor();
  t.mock.method(globalThis, "fetch", async () => new Response("", { status: 429 }));
  await assert.rejects(assessSpeakingMock(requestOf(form.body, form.contentType), "en"), (error: unknown) =>
    error instanceof HttpError && error.status === 429);

  t.mock.method(globalThis, "fetch", async () => new Response("", { status: 401 }));
  await assert.rejects(assessSpeakingMock(requestOf(form.body, form.contentType), "en"), (error: unknown) =>
    error instanceof HttpError && error.status === 502 && /鉴权/.test(error.message));

  t.mock.method(globalThis, "fetch", async () => sse([
    `data: ${JSON.stringify({ choices: [{ delta: { content: "This is not JSON." } }] })}\n\n`,
    "data: [DONE]\n\n",
  ]));
  await assert.rejects(assessSpeakingMock(requestOf(form.body, form.contentType), "en"), (error: unknown) =>
    error instanceof HttpError && error.status === 502 && /终评结果/.test(error.message));
});

test("the reasoning effort can be overridden and invalid values fall back to medium", async t => {
  withEnvironment(t);
  const form = formFor();
  let body: Record<string, any> | undefined;
  t.mock.method(globalThis, "fetch", async (_url: URL, init: RequestInit) => {
    body = JSON.parse(String(init.body));
    return sse(reviewFrames(JSON.stringify(assessment())));
  });
  process.env.IELTS_SPEAKING_REASONING_EFFORT = "high";
  await assessSpeakingMock(requestOf(form.body, form.contentType), "en");
  assert.equal(body!.reasoning_effort, "high");
  process.env.IELTS_SPEAKING_REASONING_EFFORT = "extreme";
  await assessSpeakingMock(requestOf(form.body, form.contentType), "en");
  assert.equal(body!.reasoning_effort, "medium");
});

test("assessSpeakingPractice generates fallback feedback from confirmed transcripts", async t => {
  withEnvironment(t);
  t.mock.method(globalThis, "fetch", async () => sse(reviewFrames(JSON.stringify({
    advice: "Extend your example with one concrete detail.",
    quote: "she used flashcards daily",
    revision: "she reviewed spaced-repetition flashcards every day",
    criteria: {
      fluency: { band: null, note: "缺少可核实的音频证据。", evidence: [] },
      vocabulary: { band: 6, note: "Clear everyday phrasing.", evidence: [{ sampleId: "P2-1", observation: "Natural collocation", quote: "she used flashcards daily" }] },
      grammar: { band: 6, note: "Accurate past tense.", evidence: [{ sampleId: "P2-1", observation: "Correct simple past", quote: "she used flashcards daily" }] },
      pronunciation: { band: null, note: "缺少可核实的音频证据。", evidence: [] },
    },
  }))));
  const payload = {
    part: 2,
    task: "Talk about someone whose way of picking up a new language impressed you.",
    questions: [],
    answers: ["I know my friend Lily because she used flashcards daily."],
  };
  const body = JSON.stringify(payload);
  const req = requestOf(Buffer.from(body), "application/json");
  const result = await assessSpeakingPractice(req, "zh", async () => "");
  assert.equal(result.feedback.criteria.fluency.band, null);
  assert.equal(result.feedback.criteria.vocabulary.band, 6);
  assert.equal(result.feedback.quote, "she used flashcards daily");
});

test("assessSpeakingPractice scores multipart MP3 audio and transcripts across all four criteria", async t => {
  withEnvironment(t);
  let sentBody: Record<string, any> | undefined;
  t.mock.method(globalThis, "fetch", async (_url: URL, init: RequestInit) => {
    sentBody = JSON.parse(String(init.body));
    return sse(reviewFrames(JSON.stringify({
      advice: "Extend your example with one concrete detail.",
      quote: "she used flashcards daily",
      revision: "she reviewed spaced-repetition flashcards every day",
      criteria: {
        fluency: { band: 6, note: "Steady pace.", evidence: [{ sampleId: "P2-1", observation: "Smooth delivery." }] },
        vocabulary: { band: 6, note: "Clear everyday phrasing.", evidence: [{ sampleId: "P2-1", observation: "Natural collocation", quote: "she used flashcards daily" }] },
        grammar: { band: 6, note: "Accurate past tense.", evidence: [{ sampleId: "P2-1", observation: "Correct simple past", quote: "she used flashcards daily" }] },
        pronunciation: { band: 6, note: "Clear stress.", evidence: [{ sampleId: "P2-1", observation: "Clear consonants." }] },
      },
    })));
  });
  const mp3 = Buffer.concat([Buffer.from("ID3"), Buffer.alloc(300, 0xaa)]);
  const form = multipart([
    { name: "manifest", value: JSON.stringify({
      part: 2,
      topic: "Language learner",
      task: "Talk about someone whose way of picking up a new language impressed you.",
      questions: [],
      answers: [{ sampleId: "P2-1", transcript: "I know my friend Lily because she used flashcards daily.", durationMs: 3200, audio: true }],
    }) },
    { name: "P2-1", filename: "P2-1.mp3", type: "audio/mpeg", value: mp3 },
  ]);
  const result = await assessSpeakingPractice(requestOf(form.body, form.contentType), "zh", async () => "");
  assert.equal(result.feedback.criteria.fluency.band, 6);
  assert.equal(result.feedback.criteria.pronunciation.band, 6);
  assert.ok(sentBody!.messages[0].content.some((block: any) => block.type === "input_audio"));
});
