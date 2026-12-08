import assert from "node:assert/strict";
import { test } from "node:test";
import {
  decodeSpeakingBatch,
  encodeSpeakingBatch,
  SpeakingBatchFormatError,
  speakingBatchMagic,
} from "../server/services/speaking-upload-format.js";

const mp3 = (extra = 0) => Buffer.concat([Buffer.from([0xff, 0xfb, 0x90, 0x64]), Buffer.alloc(300 + extra)]);
const examId = "4d4f4f8d-6b5e-4d9f-a9c2-9f814f60a1f2";

test("batch objects round-trip the exact per-turn MP3 bytes", () => {
  const first = mp3(10);
  const second = mp3(20);
  const body = encodeSpeakingBatch(examId, 1, [
    { sampleId: "P1-1", bytes: first },
    { sampleId: "P1-2", bytes: second },
  ]);
  assert.deepEqual(body.subarray(0, 4), speakingBatchMagic);
  const decoded = decodeSpeakingBatch(body, { examId, batchIndex: 1 });
  assert.equal(decoded.header.examId, examId);
  assert.equal(decoded.header.batchIndex, 1);
  assert.equal(decoded.header.payloadBytes, first.length + second.length);
  assert.deepEqual([...decoded.clips.keys()], ["P1-1", "P1-2"]);
  assert.deepEqual(decoded.clips.get("P1-1"), first);
  assert.deepEqual(decoded.clips.get("P1-2"), second);
});

test("invalid magic, payload lengths and expected identity are rejected", () => {
  const body = encodeSpeakingBatch(examId, 0, [{ sampleId: "P1-1", bytes: mp3() }]);
  const badMagic = Buffer.from(body);
  badMagic[0] = 0;
  assert.throws(() => decodeSpeakingBatch(badMagic, { examId, batchIndex: 0 }), SpeakingBatchFormatError);
  assert.throws(() => decodeSpeakingBatch(body.subarray(0, body.length - 1), { examId, batchIndex: 0 }), SpeakingBatchFormatError);
  assert.throws(() => decodeSpeakingBatch(body, { examId, batchIndex: 1 }), SpeakingBatchFormatError);
  assert.throws(() => decodeSpeakingBatch(body, { examId: "00000000-0000-4000-8000-000000000000", batchIndex: 0 }), SpeakingBatchFormatError);
});

test("duplicate and non-MP3 clips are rejected", () => {
  const duplicate = encodeSpeakingBatch(examId, 0, [
    { sampleId: "P1-1", bytes: mp3() },
    { sampleId: "P1-1", bytes: mp3() },
  ]);
  assert.throws(() => decodeSpeakingBatch(duplicate, { examId, batchIndex: 0 }), SpeakingBatchFormatError);
  const invalid = encodeSpeakingBatch(examId, 0, [
    { sampleId: "P1-1", bytes: Buffer.alloc(300) },
  ]);
  assert.throws(() => decodeSpeakingBatch(invalid, { examId, batchIndex: 0 }), SpeakingBatchFormatError);
});
