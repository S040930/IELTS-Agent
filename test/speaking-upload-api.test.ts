import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { test } from "node:test";
import { HttpError } from "../server/http-error.js";
import { LearningStore } from "../server/db.js";
import { MemorySpeakingAudioStore } from "../server/services/speaking-audio-store.js";
import {
  assessSpeakingMockFromUploads,
  deleteSpeakingMockUploads,
  receiveSpeakingUpload,
} from "../server/services/speaking-uploads.js";
import { decodeSpeakingBatch } from "../server/services/speaking-upload-format.js";
import { speakingMockBatchPath } from "../server/speaking-mock-types.js";

const userId = "11111111-1111-4111-8111-111111111111";
const examId = "22222222-2222-4222-8222-222222222222";

const mp3 = () => Buffer.concat([Buffer.from([0xff, 0xfb, 0x90, 0x64]), Buffer.alloc(300)]);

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

function formFor(sampleIds: string[], options: {
  omitFile?: string;
  duplicateJson?: boolean;
  body?: (sampleId: string) => Buffer;
} = {}) {
  const fields: Array<{ name: string; value: string | Buffer; filename?: string; type?: string }> = [
    { name: "examId", value: examId },
    { name: "batchIndex", value: "0" },
    { name: "batchCount", value: "1" },
    { name: "sampleIds", value: JSON.stringify(options.duplicateJson ? [...sampleIds, sampleIds[0]] : sampleIds) },
  ];
  for (const sampleId of sampleIds) {
    if (sampleId === options.omitFile) continue;
    fields.push({
      name: sampleId, value: options.body?.(sampleId) ?? mp3(),
      filename: sampleId + ".mp3", type: "audio/mpeg",
    });
  }
  return multipart(fields);
}

function setup() {
  const repository = new LearningStore(":memory:", userId);
  const audio = new MemorySpeakingAudioStore();
  return { repository, audio };
}

test("a valid batch is stored once and can be decoded back to its clips", async () => {
  const { repository, audio } = setup();
  const sampleIds = ["P1-1", "P2-1"];
  const form = formFor(sampleIds);
  const result = await receiveSpeakingUpload(requestOf(form.body, form.contentType), {
    userId, repository, audio,
  });
  assert.deepEqual(result.stored, sampleIds);
  assert.equal(result.clipCount, 2);
  assert.equal(audio.size, 1);
  const exam = await repository.speakingMockExam(examId);
  assert.equal(exam?.status, "uploading");
  assert.deepEqual(exam?.batches, [{ index: 0, bytes: result.totalBytes, sampleIds, stored: true }]);

  const stored = await audio.get(speakingMockBatchPath(userId, examId, 0));
  assert.ok(stored);
  const decoded = decodeSpeakingBatch(stored, { examId, batchIndex: 0 });
  assert.deepEqual([...decoded.clips.keys()], sampleIds);
});

test("re-uploading the same batch is idempotent", async () => {
  const { repository, audio } = setup();
  const form = formFor(["P1-1", "P2-1"]);
  await receiveSpeakingUpload(requestOf(form.body, form.contentType), { userId, repository, audio });
  await receiveSpeakingUpload(requestOf(form.body, form.contentType), { userId, repository, audio });
  const exam = await repository.speakingMockExam(examId);
  assert.equal(exam?.batches.length, 1);
  assert.equal(exam?.clipCount, 2);
  assert.equal(audio.size, 1);
});

test("missing, duplicate and malformed clips are rejected before storage", async () => {
  const { repository, audio } = setup();
  const missing = formFor(["P1-1", "P2-1"], { omitFile: "P2-1" });
  await assert.rejects(
    () => receiveSpeakingUpload(requestOf(missing.body, missing.contentType), { userId, repository, audio }),
    (error: unknown) => error instanceof HttpError && error.status === 400,
  );
  const duplicate = formFor(["P1-1", "P2-1"], { duplicateJson: true });
  await assert.rejects(
    () => receiveSpeakingUpload(requestOf(duplicate.body, duplicate.contentType), { userId, repository, audio }),
    (error: unknown) => error instanceof HttpError && error.status === 400,
  );
  const invalid = formFor(["P1-1"], { body: () => Buffer.alloc(300) });
  await assert.rejects(
    () => receiveSpeakingUpload(requestOf(invalid.body, invalid.contentType), { userId, repository, audio }),
    (error: unknown) => error instanceof HttpError && error.status === 400,
  );
  assert.equal(audio.size, 0);
  assert.equal(await repository.speakingMockExam(examId), undefined);
});

test("uploads are rejected while an assessment lease is live", async () => {
  const { repository, audio } = setup();
  const form = formFor(["P1-1"]);
  await receiveSpeakingUpload(requestOf(form.body, form.contentType), { userId, repository, audio });
  const now = new Date().toISOString();
  const claim = await repository.claimSpeakingMockAssessment(examId, "hash", now, new Date(Date.now() - 60_000).toISOString());
  assert.equal(claim.status, "claimed");
  await assert.rejects(
    () => receiveSpeakingUpload(requestOf(form.body, form.contentType), { userId, repository, audio }),
    (error: unknown) => error instanceof HttpError && error.status === 409 && error.code === "assessment_busy",
  );
});

test("deleting an exam removes its objects and row; a live lease is protected", async () => {
  const { repository, audio } = setup();
  const form = formFor(["P1-1"]);
  await receiveSpeakingUpload(requestOf(form.body, form.contentType), { userId, repository, audio });
  const now = new Date().toISOString();
  await repository.claimSpeakingMockAssessment(examId, "hash", now, new Date(Date.now() - 60_000).toISOString());
  await assert.rejects(
    () => deleteSpeakingMockUploads({ userId, examId, repository, audio }),
    (error: unknown) => error instanceof HttpError && error.status === 409,
  );
  await repository.failSpeakingMockAssessment(examId, "model failed", new Date().toISOString());
  await deleteSpeakingMockUploads({ userId, examId, repository, audio });
  assert.equal(await repository.speakingMockExam(examId), undefined);
  assert.equal(audio.size, 0);
});

test("the JSON assessment path rejects an incomplete upload set", async () => {
  const { repository, audio } = setup();
  const form = formFor(["P1-1"]);
  await receiveSpeakingUpload(requestOf(form.body, form.contentType), { userId, repository, audio });
  await assert.rejects(
    () => assessSpeakingMockFromUploads({
      userId, examId, repository, audio, locale: "en",
      manifest: {
        parts: [{
          part: 1, task: "Work", questions: ["Do you work?"],
          answers: [{ sampleId: "P1-1", question: "Do you work?", durationMs: 1000, audio: true },
            { sampleId: "P1-2", question: "Why?", durationMs: 1000, audio: true }],
        }],
      },
    }),
    (error: unknown) => error instanceof HttpError && error.status === 422 && error.code === "upload_incomplete",
  );
  assert.equal((await repository.speakingMockExam(examId))?.status, "failed");
});
