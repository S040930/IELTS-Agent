import assert from "node:assert/strict";
import { mkdtemp, rm, stat } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Writable } from "node:stream";
import { test } from "node:test";
import type { AccountsStore } from "../server/accounts-store.js";
import { LearningStore } from "../server/db.js";
import { createApp } from "../server/index.js";
import type { MeasuredUsage } from "../server/services/model-usage.js";
import { FileSpeakingAudioStore } from "../server/services/speaking-audio-store.js";
import { decodeSpeakingBatch } from "../server/services/speaking-upload-format.js";
import { speakingMockBatchPath, speakingMockExamPrefix } from "../server/speaking-mock-types.js";
import { SPEAKING_UPLOAD_LIMITS, prepareSpeakingUpload } from "../src/shared/speaking-upload.js";
import { uploadSpeakingMockAudio, type UploadProgress } from "../src/services/speaking-upload.js";
import type { MockAssessmentManifest, MockAssessmentResult } from "../src/shared/speaking.js";

const userId = "88888888-8888-4888-8888-888888888888";
const examId = "99999999-9999-4999-8999-999999999999";
const uploadBodyLimit = 3_932_160;

const partSpecs = [
  { part: 1 as const, answers: 15, task: "Work, study and daily routines" },
  { part: 2 as const, answers: 3, task: "Describe a practical skill you learned" },
  { part: 3 as const, answers: 22, task: "Skills, learning and work" },
];

/** A realistic 20-minute test at 32 kbps: durations sum to just under 1200 seconds. */
function durationOf(part: 1 | 2 | 3, index: number): number {
  if (part === 1) return 9_000 + (index * 700) % 6_000;
  if (part === 2) return 95_000 - (index - 1) * 30_000;
  return 34_000 + (index * 900) % 8_000;
}

function transcriptOf(sampleId: string): string {
  if (sampleId === "P1-1") return "I work as a secondary school teacher and I enjoy the classroom energy.";
  if (sampleId === "P2-1") return "I learned to cook during university because my roommate taught me a few simple dishes.";
  return `This is my recorded answer for ${sampleId}, and it develops one clear idea.`;
}

function recordingOf(sampleId: string, durationMs: number): Buffer {
  const bytes = Buffer.alloc(Math.round(durationMs * 4));
  Buffer.from([0xff, 0xfb, 0x90, 0x64]).copy(bytes);
  const seed = sampleId.charCodeAt(0) + sampleId.charCodeAt(1) * 17 + sampleId.charCodeAt(3) * 131;
  for (let index = 4; index < bytes.length; index += 1) bytes[index] = (seed + index * 31) & 0xff;
  return bytes;
}

function fixture(): { manifest: MockAssessmentManifest; recordings: Map<string, Buffer> } {
  const recordings = new Map<string, Buffer>();
  const manifest: MockAssessmentManifest = {
    parts: partSpecs.map(({ part, answers, task }) => ({
      part,
      task,
      questions: [`Part ${part} lead-in`, `Part ${part} follow-up`],
      answers: Array.from({ length: answers }, (_, offset) => {
        const sampleId = `P${part}-${offset + 1}`;
        const durationMs = durationOf(part, offset + 1);
        recordings.set(sampleId, recordingOf(sampleId, durationMs));
        return {
          sampleId,
          question: `Part ${part} question ${offset + 1}`,
          transcript: transcriptOf(sampleId),
          durationMs,
          audio: true,
        };
      }),
    })),
  };
  return { manifest, recordings };
}

function assessmentPayload() {
  return {
    advice: "Add one concrete example in Part 3.",
    quote: "I enjoy the classroom energy",
    revision: "I love the energy of the classroom.",
    criteria: {
      fluency: { band: 6, note: "Steady delivery.", evidence: [
        { sampleId: "P1-1", observation: "Keeps the answer moving." },
        { sampleId: "P3-1", observation: "Sustains the longer answer." },
      ] },
      vocabulary: { band: 7, note: "Precise classroom wording.", evidence: [
        { sampleId: "P1-1", observation: "Uses a natural collocation.", quote: "classroom energy" },
      ] },
      grammar: { band: 6, note: "The causal clause works.", evidence: [
        { sampleId: "P2-1", observation: "Links reason and result.", quote: "because my roommate taught me" },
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
  };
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

/** Reports the same usage shape as the real full-session benchmark. */
function reviewFrames(payload: string): string[] {
  const split = Math.floor(payload.length / 2);
  return [
    `data: ${JSON.stringify({ choices: [{ delta: { content: payload.slice(0, split) } }] })}\n\n`,
    `data: ${JSON.stringify({ choices: [{ delta: { content: payload.slice(split) } }] })}\n\n`,
    `data: ${JSON.stringify({ choices: [], usage: {
      prompt_tokens: 16_705,
      completion_tokens: 5_476,
      prompt_tokens_details: { audio_tokens: 8_305, text_tokens: 8_400, cached_tokens: 200 },
      completion_tokens_details: { text_tokens: 5_476, audio_tokens: 0 },
    } })}\n\n`,
    "data: [DONE]\n\n",
  ];
}

type Sink = ServerResponse & { status: number; body: string };

function createSink(): Sink {
  const chunks: Buffer[] = [];
  const sink = new Writable({ write(chunk, _encoding, callback) { chunks.push(Buffer.from(chunk)); callback(); } }) as Sink;
  sink.writeHead = ((status: number) => { sink.status = status; return sink; }) as Sink["writeHead"];
  Object.defineProperty(sink, "headersSent", { get: () => true });
  Object.defineProperty(sink, "body", { get: () => Buffer.concat(chunks).toString("utf8") });
  return sink;
}

function incoming(path: string, method: string, body: Buffer, contentType: string): IncomingMessage {
  return {
    url: path, method,
    headers: { host: "127.0.0.1", "content-type": contentType, "content-length": String(body.length) },
    async *[Symbol.asyncIterator]() { yield body; },
  } as unknown as IncomingMessage;
}

async function encodeForm(form: FormData): Promise<{ body: Buffer; contentType: string }> {
  const request = new Request("http://127.0.0.1/api/speaking/mock/uploads", { method: "POST", body: form });
  const contentType = request.headers.get("content-type");
  assert.ok(contentType?.startsWith("multipart/form-data"), "the client form must serialize as multipart");
  return { body: Buffer.from(await request.arrayBuffer()), contentType: contentType! };
}

test("a full-size 20-minute exam uploads as two batches, assesses once and removes the audio", async (t) => {
  const previous = {
    key: process.env.DASHSCOPE_API_KEY,
    host: process.env.IELTS_REALTIME_HOST,
    model: process.env.IELTS_SPEAKING_ASSESSMENT_MODEL,
    effort: process.env.IELTS_SPEAKING_REASONING_EFFORT,
  };
  process.env.DASHSCOPE_API_KEY = "unit-test-dashscope-key";
  process.env.IELTS_REALTIME_HOST = "workspace.ap-southeast-1.maas.aliyuncs.com";
  delete process.env.IELTS_SPEAKING_ASSESSMENT_MODEL;
  delete process.env.IELTS_SPEAKING_REASONING_EFFORT;
  t.after(() => {
    for (const [name, value] of [
      ["DASHSCOPE_API_KEY", previous.key],
      ["IELTS_REALTIME_HOST", previous.host],
      ["IELTS_SPEAKING_ASSESSMENT_MODEL", previous.model],
      ["IELTS_SPEAKING_REASONING_EFFORT", previous.effort],
    ] as const) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });

  const dataDirectory = await mkdtemp(join(tmpdir(), "ielts-speaking-full-"));
  t.after(() => rm(dataDirectory, { recursive: true, force: true }));
  const repository = new LearningStore(":memory:", userId);
  const audio = new FileSpeakingAudioStore(dataDirectory);
  const usageRecords: Array<{ eventId: string; category: string; model: string; usage: MeasuredUsage }> = [];
  const accounts = {
    allowAuthRequest: async () => true,
    recordUsage: async (
      _userId: string, eventId: string, category: string, model: string, usage: MeasuredUsage,
    ) => { usageRecords.push({ eventId, category, model, usage }); },
  } as unknown as AccountsStore;
  const app = await createApp({
    dataDirectory, store: repository, activities: [], deferStartupPlanning: true,
    speakingAudio: audio, user: { account: { id: userId, username: "full-size-tester" }, accounts },
  });
  try {
    const { manifest, recordings } = fixture();
    const totalDuration = manifest.parts.flatMap(part => part.answers)
      .reduce((sum, answer) => sum + answer.durationMs, 0);
    assert.ok(totalDuration > 19 * 60_000 && totalDuration <= 20 * 60_000, `duration was ${totalDuration}ms`);

    const blobs: Record<string, Blob> = {};
    for (const [sampleId, bytes] of recordings) blobs[sampleId] = new Blob([new Uint8Array(bytes)], { type: "audio/mpeg" });
    const prepared = prepareSpeakingUpload({ manifest, audio: blobs });
    assert.deepEqual(prepared.downgraded, []);
    assert.equal(prepared.batches.length, 2);
    assert.equal(recordings.size, 40);
    const orderedIds = prepared.manifest.parts
      .flatMap(part => part.answers.filter(answer => answer.audio).map(answer => answer.sampleId));
    assert.deepEqual(prepared.batches.flatMap(batch => batch.clips.map(clip => clip.sampleId)), orderedIds);
    const plannedBytes = prepared.batches.reduce((sum, batch) => sum + batch.bytes, 0);
    assert.equal(plannedBytes, [...recordings.values()].reduce((sum, bytes) => sum + bytes.length, 0));
    assert.ok(plannedBytes > SPEAKING_UPLOAD_LIMITS.examBytes * 0.8, `planned ${plannedBytes} bytes`);
    assert.ok(plannedBytes < SPEAKING_UPLOAD_LIMITS.examBytes);
    for (const batch of prepared.batches) {
      assert.ok(batch.bytes <= SPEAKING_UPLOAD_LIMITS.batchBytes, `batch ${batch.index} was ${batch.bytes} bytes`);
      assert.ok(batch.clips.length > 0);
    }

    const progress: UploadProgress[] = [];
    const uploads: Array<{ index: number; requestBytes: number; clipBytes: number; contentType: string }> = [];
    const completed = await uploadSpeakingMockAudio(examId, prepared, {
      signal: new AbortController().signal,
      completed: new Set<number>(),
      onProgress: value => progress.push(value),
      uploadBatch: async (form) => {
        const index = Number(form.get("batchIndex"));
        const sampleIds = JSON.parse(String(form.get("sampleIds"))) as string[];
        const clipBytes = sampleIds.reduce((sum, sampleId) => sum + (blobs[sampleId]?.size ?? 0), 0);
        const encoded = await encodeForm(form);
        uploads.push({ index, requestBytes: encoded.body.length, clipBytes, contentType: encoded.contentType });
        const sink = createSink();
        await app.handle(incoming("/api/speaking/mock/uploads", "POST", encoded.body, encoded.contentType), sink);
        if (sink.status !== 200) {
          throw Object.assign(new Error(`batch ${index} was rejected`), {
            status: sink.status, code: (JSON.parse(sink.body) as { code?: string }).code,
          });
        }
      },
    });
    assert.deepEqual([...completed].sort((left, right) => left - right), [0, 1]);
    assert.deepEqual(uploads.map(upload => upload.index), [0, 1]);
    assert.ok(uploads[0]!.clipBytes > uploads[1]!.clipBytes);
    for (const upload of uploads) {
      assert.ok(upload.clipBytes <= SPEAKING_UPLOAD_LIMITS.batchBytes);
      assert.ok(upload.requestBytes <= uploadBodyLimit, `request was ${upload.requestBytes} bytes`);
      assert.ok(upload.contentType.startsWith("multipart/form-data; boundary="));
    }
    const lastProgress = progress.at(-1)!;
    assert.equal(lastProgress.done, 2);
    assert.equal(lastProgress.total, 2);
    assert.equal(lastProgress.uploadedBytes, plannedBytes);

    const storedExam = await repository.speakingMockExam(examId);
    assert.equal(storedExam?.status, "uploading");
    assert.equal(storedExam?.clipCount, 40);
    assert.equal(storedExam?.totalBytes, plannedBytes);
    assert.deepEqual(storedExam?.batches.map(batch => batch.index), [0, 1]);
    assert.ok(storedExam?.batches.every(batch => batch.stored));

    const prefix = speakingMockExamPrefix(userId, examId);
    assert.equal((await audio.list(prefix)).length, 2);
    for (const batch of prepared.batches) {
      const container = await audio.get(speakingMockBatchPath(userId, examId, batch.index));
      assert.ok(container, `batch ${batch.index} was not persisted`);
      const decoded = decodeSpeakingBatch(container, { examId, batchIndex: batch.index });
      assert.deepEqual([...decoded.clips.keys()], batch.clips.map(clip => clip.sampleId));
      for (const clip of batch.clips) {
        const persisted = decoded.clips.get(clip.sampleId);
        assert.ok(persisted);
        assert.equal(Buffer.compare(persisted, recordings.get(clip.sampleId)!), 0);
      }
    }

    const modelRequests: Array<{ url: string; body: Record<string, unknown> }> = [];
    t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      modelRequests.push({ url, body: JSON.parse(String(init?.body)) as Record<string, unknown> });
      return sse(reviewFrames(JSON.stringify(assessmentPayload())));
    });

    const finalizeBody = Buffer.from(JSON.stringify({ examId, manifest: prepared.manifest }));
    assert.ok(finalizeBody.length < 300_000, `manifest request was ${finalizeBody.length} bytes`);
    const finalizeSink = createSink();
    await app.handle(incoming("/api/speaking/mock/assessment", "POST", finalizeBody, "application/json"), finalizeSink);
    assert.equal(finalizeSink.status, 200);
    const result = JSON.parse(finalizeSink.body) as MockAssessmentResult;
    assert.equal(result.feedback.criteria.fluency.band, 6);
    assert.equal(result.feedback.criteria.vocabulary.band, 7);
    assert.equal(result.feedback.criteria.pronunciation.band, 7);
    assert.deepEqual(result.missingAudioParts, []);
    assert.deepEqual(result.partReviews[1]?.sampleIds, ["P1-1"]);

    assert.equal(modelRequests.length, 1);
    assert.match(modelRequests[0]!.url, /^https:\/\/workspace\.ap-southeast-1\.maas\.aliyuncs\.com\/compatible-mode\/v1\/chat\/completions$/);
    const modelBody = modelRequests[0]!.body;
    assert.equal(modelBody.model, "qwen3.8-omni-flash");
    assert.equal(modelBody.stream, true);
    assert.deepEqual(modelBody.stream_options, { include_usage: true });
    assert.deepEqual(modelBody.modalities, ["text"]);
    assert.deepEqual(modelBody.response_format, { type: "json_object" });
    type ModelBlock = { type: string; text?: string; input_audio?: { data: string; format: string } };
    const content = ((modelBody.messages as Array<{ content: ModelBlock[] }>)[0]!).content;
    const audioBlocks = content.filter(block => block.type === "input_audio");
    assert.equal(audioBlocks.length, 40);
    for (const [index, sampleId] of orderedIds.entries()) {
      const expected = `data:audio/mp3;base64,${recordings.get(sampleId)!.toString("base64")}`;
      const actual = audioBlocks[index]?.input_audio?.data ?? "";
      assert.equal(actual.length, expected.length, `audio ${sampleId} length`);
      assert.equal(actual, expected, `audio ${sampleId} bytes`);
    }
    for (const sampleId of orderedIds) {
      assert.ok(content.some(block => block.type === "text" && block.text?.includes(`[${sampleId}]`)));
    }
    const base64Bytes = audioBlocks.reduce((sum, block) => sum + (block.input_audio?.data.length ?? 0), 0);
    assert.ok(base64Bytes > 6_000_000, `model audio payload was ${base64Bytes} base64 characters`);

    const completedExam = await repository.speakingMockExam(examId);
    assert.equal(completedExam?.status, "completed");
    assert.ok(completedExam?.manifestHash);
    assert.equal(completedExam?.result?.feedback.criteria.fluency.band, 6);
    assert.equal(completedExam?.usage?.input, 16_705);

    assert.deepEqual(await audio.list(prefix), []);
    await assert.rejects(
      stat(join(dataDirectory, "speaking-temp", userId, examId)),
      (error: unknown) => (error as { code?: string }).code === "ENOENT",
    );

    assert.equal(usageRecords.length, 1);
    assert.equal(usageRecords[0]!.eventId, `assessment:${examId}`);
    assert.equal(usageRecords[0]!.category, "voice");
    assert.equal(usageRecords[0]!.model, "qwen3.8-omni-flash");
    assert.equal(usageRecords[0]!.usage.input, 16_705);
    assert.equal(usageRecords[0]!.usage.inputAudio, 8_305);
    assert.equal(usageRecords[0]!.usage.output, 5_476);
    assert.ok((usageRecords[0]!.usage.costCnyNanos ?? 0) > 0);

    const cachedSink = createSink();
    await app.handle(incoming("/api/speaking/mock/assessment", "POST", finalizeBody, "application/json"), cachedSink);
    assert.equal(cachedSink.status, 200);
    assert.deepEqual(JSON.parse(cachedSink.body), JSON.parse(finalizeSink.body));
    assert.equal(modelRequests.length, 1);
    assert.equal(usageRecords.length, 2);
    assert.equal(usageRecords[1]!.eventId, `assessment:${examId}`);
    assert.deepEqual(usageRecords[1]!.usage, usageRecords[0]!.usage);
    assert.deepEqual(await audio.list(prefix), []);
  } finally {
    await app.close();
  }
});
