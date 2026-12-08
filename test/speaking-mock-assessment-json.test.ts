import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { test } from "node:test";
import { LearningStore } from "../server/db.js";
import { HttpError } from "../server/http-error.js";
import { MemorySpeakingAudioStore } from "../server/services/speaking-audio-store.js";
import { assessSpeakingMockFromUploads, receiveSpeakingUpload } from "../server/services/speaking-uploads.js";
import type { MockAssessmentManifest } from "../src/shared/speaking.js";

const userId = "44444444-4444-4444-8444-444444444444";
const examId = "55555555-5555-4555-8555-555555555555";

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

const mp3 = (marker: number) => Buffer.concat([Buffer.from([0xff, 0xfb, 0x90, 0x64]), Buffer.alloc(300, marker)]);

function withEnvironment(t: { after: (fn: () => void) => void }) {
  const previous = {
    key: process.env.DASHSCOPE_API_KEY,
    host: process.env.IELTS_REALTIME_HOST,
    model: process.env.IELTS_SPEAKING_ASSESSMENT_MODEL,
    effort: process.env.IELTS_SPEAKING_REASONING_EFFORT,
  };
  process.env.DASHSCOPE_API_KEY = "unit-test-dashscope-key";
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

function requestOf(body: Buffer, contentType: string): IncomingMessage {
  return {
    headers: { "content-type": contentType, "content-length": String(body.length) },
    async *[Symbol.asyncIterator]() { yield body; },
  } as unknown as IncomingMessage;
}

function uploadForm(clips: Array<[string, Buffer]>) {
  const fields: Array<{ name: string; value: string | Buffer; filename?: string; type?: string }> = [
    { name: "examId", value: examId },
    { name: "batchIndex", value: "0" },
    { name: "batchCount", value: "1" },
    { name: "sampleIds", value: JSON.stringify(clips.map(([sampleId]) => sampleId)) },
  ];
  for (const [sampleId, bytes] of clips) {
    fields.push({ name: sampleId, value: bytes, filename: sampleId + ".mp3", type: "audio/mpeg" });
  }
  return multipart(fields);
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

function setup() {
  return { repository: new LearningStore(":memory:", userId), audio: new MemorySpeakingAudioStore() };
}

async function upload(clips: Array<[string, Buffer]>, repository: LearningStore, audio: MemorySpeakingAudioStore) {
  const form = uploadForm(clips);
  await receiveSpeakingUpload(requestOf(form.body, form.contentType), { userId, repository, audio });
}

test("the JSON assessment rebuilds per-turn audio in manifest order and caches the result", async (t) => {
  withEnvironment(t);
  const { repository, audio } = setup();
  const clips: Array<[string, Buffer]> = [
    ["P1-1", mp3(1)], ["P2-1", mp3(2)], ["P3-1", mp3(3)],
  ];
  await upload(clips, repository, audio);

  let fetchCount = 0;
  let body: Record<string, any> | undefined;
  t.mock.method(globalThis, "fetch", async (_url: URL | string, init: RequestInit) => {
    fetchCount += 1;
    body = JSON.parse(String(init.body)) as Record<string, any>;
    return sse(reviewFrames(JSON.stringify(assessment())));
  });

  const result = await assessSpeakingMockFromUploads({ userId, examId, manifest, repository, audio, locale: "en" });
  assert.equal(result.cached, false);
  if (result.cached) return;
  assert.equal(result.assessment.result.feedback.criteria.fluency.band, 6);
  assert.equal(result.assessment.result.feedback.criteria.pronunciation.band, 7);
  assert.deepEqual(result.assessment.result.missingAudioParts, []);

  const content = body!.messages[0].content as Array<Record<string, any>>;
  const audioBlocks = content.filter(block => block.type === "input_audio");
  assert.equal(audioBlocks.length, 3);
  const decoded = audioBlocks.map(block => Buffer.from(String(block.input_audio.data).split(",")[1]!, "base64"));
  assert.deepEqual(decoded, clips.map(([, bytes]) => bytes));

  assert.equal((await repository.speakingMockExam(examId))?.status, "completed");
  assert.equal(audio.size, 0);
  const cached = await assessSpeakingMockFromUploads({ userId, examId, manifest, repository, audio, locale: "en" });
  assert.equal(cached.cached, true);
  assert.equal(fetchCount, 1);
});

test("a provider failure keeps the audio and a retry completes", async (t) => {
  withEnvironment(t);
  const { repository, audio } = setup();
  const clips: Array<[string, Buffer]> = [
    ["P1-1", mp3(1)], ["P2-1", mp3(2)], ["P3-1", mp3(3)],
  ];
  await upload(clips, repository, audio);

  let mode: "fail" | "ok" = "fail";
  let fetchCount = 0;
  t.mock.method(globalThis, "fetch", async () => {
    fetchCount += 1;
    return mode === "fail"
      ? new Response("busy", { status: 500 })
      : sse(reviewFrames(JSON.stringify(assessment())));
  });

  await assert.rejects(
    () => assessSpeakingMockFromUploads({ userId, examId, manifest, repository, audio, locale: "en" }),
    (error: unknown) => error instanceof HttpError && error.status === 502,
  );
  const failed = await repository.speakingMockExam(examId);
  assert.equal(failed?.status, "failed");
  assert.equal(audio.size, 1);

  mode = "ok";
  const result = await assessSpeakingMockFromUploads({ userId, examId, manifest, repository, audio, locale: "en" });
  assert.equal(result.cached, false);
  assert.equal(fetchCount, 2);
  assert.equal((await repository.speakingMockExam(examId))?.status, "completed");
  assert.equal(audio.size, 0);
});

test("an incomplete stored set is rejected without calling the model", async (t) => {
  withEnvironment(t);
  const { repository, audio } = setup();
  await upload([["P1-1", mp3(1)]], repository, audio);
  let fetchCount = 0;
  t.mock.method(globalThis, "fetch", async () => { fetchCount += 1; return sse([]); });

  await assert.rejects(
    () => assessSpeakingMockFromUploads({ userId, examId, manifest, repository, audio, locale: "en" }),
    (error: unknown) => error instanceof HttpError && error.status === 422 && error.code === "upload_incomplete",
  );
  assert.equal(fetchCount, 0);
  assert.equal((await repository.speakingMockExam(examId))?.status, "failed");
  assert.equal(audio.size, 1);
});
