import assert from "node:assert/strict";
import { test } from "node:test";
import { LearningStore } from "../server/db.js";
import type { MockAssessmentResult } from "../src/shared/speaking.js";
import type { MeasuredUsage } from "../server/services/model-usage.js";

const examId = "33333333-3333-4333-8333-333333333333";
const now = new Date().toISOString();
const limits = { maxExamBytes: 10_000, maxUserBytes: 10_000, maxGlobalBytes: 10_000 };

const result: MockAssessmentResult = {
  feedback: {
    advice: "Keep going.", quote: "", revision: "",
    criteria: {
      fluency: { band: null, note: "n" }, vocabulary: { band: null, note: "n" },
      grammar: { band: null, note: "n" }, pronunciation: { band: null, note: "n" },
    },
  },
  partReviews: {},
  missingAudioParts: [],
};
const usage: MeasuredUsage = { input: 1, output: 2, costCnyNanos: null };

const reserve = (store: LearningStore, index = 0, bytes = 600, sampleIds = ["P1-1"], overrides = limits) =>
  store.reserveSpeakingMockBatch(examId, { index, bytes, sampleIds }, now, overrides);

test("reserve, mark, claim, cache and manifest conflicts", () => {
  const store = new LearningStore(":memory:");
  const first = reserve(store);
  assert.equal(first.status, "ok");
  assert.equal(store.speakingMockExam(examId)?.batches[0]?.stored, false);
  store.markSpeakingMockBatchStored(examId, 0, now);
  assert.equal(store.speakingMockExam(examId)?.batches[0]?.stored, true);

  assert.equal(store.claimSpeakingMockAssessment(examId, "hash-1", now, now).status, "claimed");
  const busy = store.claimSpeakingMockAssessment(
    examId, "hash-1", now, new Date(Date.now() - 1_000).toISOString(),
  );
  assert.equal(busy.status, "busy");
  const stale = store.claimSpeakingMockAssessment(
    examId, "hash-1", now, new Date(Date.now() + 1_000).toISOString(),
  );
  assert.equal(stale.status, "claimed");

  store.completeSpeakingMockAssessment(examId, result, "qwen3.8-omni-flash", usage, now);
  const cached = store.claimSpeakingMockAssessment(examId, "hash-1", now, now);
  assert.equal(cached.status, "completed");
  if (cached.status === "completed") {
    assert.deepEqual(cached.exam.result, result);
    assert.equal(cached.exam.model, "qwen3.8-omni-flash");
    assert.deepEqual(cached.exam.usage, usage);
  }
  assert.equal(store.claimSpeakingMockAssessment(examId, "hash-2", now, now).status, "conflict");
  assert.equal(store.speakingMockActiveBytesGlobal(), 0);
});

test("failed assessments can retry and abandoned exams expire", () => {
  const store = new LearningStore(":memory:");
  reserve(store);
  store.claimSpeakingMockAssessment(examId, "hash", now, now);
  store.failSpeakingMockAssessment(examId, "timeout", now);
  assert.equal(store.speakingMockExam(examId)?.status, "failed");
  assert.equal(store.claimSpeakingMockAssessment(examId, "hash", now, now).status, "claimed");
  store.abandonSpeakingMockExam(examId, now);
  assert.equal(store.speakingMockExam(examId)?.status, "abandoned");
  assert.equal(store.claimSpeakingMockAssessment(examId, "hash", now, now).status, "expired");
});

test("exam, user, global, batch and clip limits are enforced", () => {
  const examStore = new LearningStore(":memory:");
  assert.equal(reserve(examStore, 0, 600).status, "ok");
  assert.deepEqual(reserve(examStore, 1, 600, ["P1-2"], { ...limits, maxExamBytes: 1_000 }), {
    status: "over_limit", scope: "exam",
  });

  const userStore = new LearningStore(":memory:");
  assert.equal(reserve(userStore, 0, 600).status, "ok");
  assert.deepEqual(reserve(userStore, 1, 600, ["P1-2"], { ...limits, maxUserBytes: 1_000 }), {
    status: "over_limit", scope: "user",
  });

  const globalStore = new LearningStore(":memory:");
  assert.equal(reserve(globalStore, 0, 600).status, "ok");
  assert.deepEqual(reserve(globalStore, 1, 600, ["P1-2"], { ...limits, maxGlobalBytes: 1_000 }), {
    status: "over_limit", scope: "global",
  });

  const batchStore = new LearningStore(":memory:");
  for (let index = 0; index < 4; index += 1) {
    assert.equal(reserve(batchStore, index, 100, [`P1-${index + 1}`]).status, "ok");
  }
  assert.deepEqual(reserve(batchStore, 4, 100, ["P2-1"]), { status: "over_limit", scope: "exam" });

  const clipStore = new LearningStore(":memory:");
  const many = Array.from({ length: 41 }, (_, index) => `P1-${index + 1}`);
  assert.deepEqual(reserve(clipStore, 0, 100, many), { status: "over_limit", scope: "exam" });
});

test("expired exams are listed by cutoff and can be deleted", () => {
  const store = new LearningStore(":memory:");
  reserve(store);
  const cutoff = new Date(Date.now() + 1_000).toISOString();
  const expired = store.expiredSpeakingMockExams(cutoff, ["uploading"], 10);
  assert.deepEqual(expired.map(item => item.examId), [examId]);
  assert.deepEqual(store.expiredSpeakingMockExams(new Date(0).toISOString(), ["uploading"], 10), []);
  store.deleteSpeakingMockExam(examId);
  assert.equal(store.speakingMockExam(examId), undefined);
});
