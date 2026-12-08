import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Writable } from "node:stream";
import { test } from "node:test";
import type { AccountsStore } from "../server/accounts-store.js";
import { LearningStore } from "../server/db.js";
import { createApp } from "../server/index.js";
import { MemorySpeakingAudioStore } from "../server/services/speaking-audio-store.js";
import type { MockAssessmentManifest } from "../src/shared/speaking.js";

const userId = "66666666-6666-4666-8666-666666666666";
const examId = "77777777-7777-4777-8777-777777777777";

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
    key: process.env.DASHSCOPE_API_KEY, host: process.env.IELTS_REALTIME_HOST,
    model: process.env.IELTS_SPEAKING_ASSESSMENT_MODEL, effort: process.env.IELTS_SPEAKING_REASONING_EFFORT,
  };
  process.env.DASHSCOPE_API_KEY = "unit-test-dashscope-key";
  process.env.IELTS_REALTIME_HOST = "workspace.cn-beijing.maas.aliyuncs.com";
  delete process.env.IELTS_SPEAKING_ASSESSMENT_MODEL;
  delete process.env.IELTS_SPEAKING_REASONING_EFFORT;
  t.after(() => {
    for (const [key, value] of [
      ["DASHSCOPE_API_KEY", previous.key], ["IELTS_REALTIME_HOST", previous.host],
      ["IELTS_SPEAKING_ASSESSMENT_MODEL", previous.model], ["IELTS_SPEAKING_REASONING_EFFORT", previous.effort],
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

function httpRequest(path: string, method: string, body: Buffer, contentType: string): IncomingMessage {
  return {
    url: path, method,
    headers: { host: "127.0.0.1", "content-type": contentType, "content-length": String(body.length) },
    async *[Symbol.asyncIterator]() { yield body; },
  } as unknown as IncomingMessage;
}

type Sink = ServerResponse & { status: number; body: string; chunks: Buffer[] };

function createSink(): Sink {
  const chunks: Buffer[] = [];
  const sink = new Writable({ write(chunk, _encoding, callback) { chunks.push(Buffer.from(chunk)); callback(); } }) as Sink;
  sink.chunks = chunks;
  sink.writeHead = ((status: number) => { sink.status = status; return sink; }) as Sink["writeHead"];
  Object.defineProperty(sink, "headersSent", { get: () => true });
  Object.defineProperty(sink, "body", { get: () => Buffer.concat(chunks).toString("utf8") });
  return sink;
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
    `data: ${JSON.stringify({ choices: [{ delta: { content: payload.slice(0, split) } }] })}\n\n`,
    `data: ${JSON.stringify({ choices: [{ delta: { content: payload.slice(split) } }] })}\n\n`,
    `data: ${JSON.stringify({ choices: [], usage: {
      prompt_tokens: 120, completion_tokens: 80,
      prompt_tokens_details: { audio_tokens: 100, text_tokens: 20, cached_tokens: 20 },
      completion_tokens_details: { text_tokens: 80, audio_tokens: 0 },
    } })}\n\n`,
    "data: [DONE]\n\n",
  ];
}

test("HTTP routes upload batches, assess them and clean up", async (t) => {
  withEnvironment(t);
  const dataDirectory = await mkdtemp(join(tmpdir(), "ielts-speaking-routes-"));
  t.after(() => rm(dataDirectory, { recursive: true, force: true }));
  const repository = new LearningStore(":memory:", userId);
  const audio = new MemorySpeakingAudioStore();
  const recorded: string[] = [];
  const accounts = {
    allowAuthRequest: async () => true,
    recordUsage: async (_userId: string, eventId: string) => { recorded.push(eventId); },
  } as unknown as AccountsStore;
  const app = await createApp({
    dataDirectory, store: repository, activities: [], deferStartupPlanning: true,
    speakingAudio: audio, user: { account: { id: userId, username: "route-tester" }, accounts },
  });
  try {
    const clips: Array<[string, Buffer]> = [["P1-1", mp3(1)], ["P2-1", mp3(2)], ["P3-1", mp3(3)]];
    const fields: Array<{ name: string; value: string | Buffer; filename?: string; type?: string }> = [
      { name: "examId", value: examId },
      { name: "batchIndex", value: "0" },
      { name: "batchCount", value: "1" },
      { name: "sampleIds", value: JSON.stringify(clips.map(([sampleId]) => sampleId)) },
    ];
    for (const [sampleId, bytes] of clips) {
      fields.push({ name: sampleId, value: bytes, filename: sampleId + ".mp3", type: "audio/mpeg" });
    }
    const form = multipart(fields);
    const uploadSink = createSink();
    await app.handle(
      httpRequest("/api/speaking/mock/uploads", "POST", form.body, form.contentType),
      uploadSink,
    );
    assert.equal(uploadSink.status, 200);
    assert.deepEqual(JSON.parse(uploadSink.body).stored, ["P1-1", "P2-1", "P3-1"]);

    t.mock.method(globalThis, "fetch", async () => sse(reviewFrames(JSON.stringify(assessment()))));
    const finalizeSink = createSink();
    await app.handle(
      httpRequest("/api/speaking/mock/assessment", "POST",
        Buffer.from(JSON.stringify({ examId, manifest })), "application/json"),
      finalizeSink,
    );
    assert.equal(finalizeSink.status, 200);
    const body = JSON.parse(finalizeSink.body) as { feedback: { criteria: { fluency: { band: number } } } };
    assert.equal(body.feedback.criteria.fluency.band, 6);
    assert.equal((await repository.speakingMockExam(examId))?.status, "completed");
    assert.equal(audio.size, 0);
    assert.deepEqual(recorded, ["assessment:" + examId]);

    const deleteSink = createSink();
    await app.handle(
      httpRequest("/api/speaking/mock/uploads/" + examId, "DELETE", Buffer.alloc(0), "application/json"),
      deleteSink,
    );
    assert.equal(deleteSink.status, 200);
    assert.equal(await repository.speakingMockExam(examId), undefined);
  } finally {
    await app.close();
  }
});
