import assert from "node:assert/strict";
import { test } from "node:test";
import { prepareSpeakingUpload, type SpeakingUploadLimits } from "../src/shared/speaking-upload.js";
import { SpeakingUploadError, uploadSpeakingMockAudio, type UploadProgress } from "../src/services/speaking-upload.js";
import type { MockAssessmentManifest } from "../src/shared/speaking.js";

const limits: SpeakingUploadLimits = {
  batchBytes: 900, clipBytes: 600, examBytes: 2_000, maxClips: 40, maxBatches: 4,
};

const manifest: MockAssessmentManifest = {
  parts: [1, 2, 3].map(part => ({
    part: part as 1 | 2 | 3,
    task: `Part ${part}`,
    questions: [`Question ${part}`],
    answers: [{
      sampleId: `P${part}-1`, question: `Question ${part}`, transcript: `Answer ${part}`,
      durationMs: 1_000, audio: true,
    }],
  })),
};

const prepared = prepareSpeakingUpload({
  manifest,
  audio: {
    "P1-1": new Blob([Buffer.alloc(400)]),
    "P2-1": new Blob([Buffer.alloc(400)]),
    "P3-1": new Blob([Buffer.alloc(500)]),
  },
}, limits);

test("uploads prepared batches sequentially and reports progress", async () => {
  const seen: Array<{ index: string; count: string; sampleIds: string[]; files: string[] }> = [];
  const progress: UploadProgress[] = [];
  const completed = await uploadSpeakingMockAudio("exam", prepared, {
    signal: new AbortController().signal,
    completed: new Set<number>(),
    uploadBatch: async (form) => {
      const extra = [...form.keys()].filter(key => !["examId", "batchIndex", "batchCount", "sampleIds"].includes(key));
      seen.push({
        index: String(form.get("batchIndex")), count: String(form.get("batchCount")),
        sampleIds: JSON.parse(String(form.get("sampleIds"))) as string[], files: extra,
      });
    },
    onProgress: value => progress.push(value),
  });
  assert.deepEqual([...completed].sort(), [0, 1]);
  assert.deepEqual(seen.map(item => item.index), ["0", "1"]);
  assert.deepEqual(seen.map(item => item.count), ["2", "2"]);
  assert.deepEqual(seen.map(item => item.sampleIds), [["P1-1", "P2-1"], ["P3-1"]]);
  assert.deepEqual(seen.map(item => item.files), [["P1-1", "P2-1"], ["P3-1"]]);
  assert.equal(progress.at(-1)!.done, 2);
  assert.equal(progress.at(-1)!.total, 2);
});

test("resume skips batches already completed", async () => {
  const uploaded: string[] = [];
  await uploadSpeakingMockAudio("exam", prepared, {
    signal: new AbortController().signal,
    completed: new Set([0]),
    uploadBatch: async (form) => { uploaded.push(String(form.get("batchIndex"))); },
  });
  assert.deepEqual(uploaded, ["1"]);
});

test("a non-retryable failure keeps the completed batch and stops", async () => {
  const completed = new Set<number>();
  await assert.rejects(
    () => uploadSpeakingMockAudio("exam", prepared, {
      signal: new AbortController().signal,
      completed,
      uploadBatch: async (form) => {
        if (String(form.get("batchIndex")) === "1") {
          throw Object.assign(new Error("bad batch"), { status: 400 });
        }
      },
    }),
    (error: unknown) => {
      if (!(error instanceof SpeakingUploadError)) return false;
      return error.batchIndex === 1 && error.completed.has(0) && error.completed.size === 1;
    },
  );
  assert.deepEqual([...completed], [0]);
});

test("an aborted signal stops before the first request", async () => {
  let called = 0;
  await assert.rejects(
    () => uploadSpeakingMockAudio("exam", prepared, {
      signal: AbortSignal.abort(),
      completed: new Set(),
      uploadBatch: async () => { called += 1; },
    }),
  );
  assert.equal(called, 0);
});
