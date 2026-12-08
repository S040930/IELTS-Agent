import assert from "node:assert/strict";
import { access, mkdir, mkdtemp, rm, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { LearningStore } from "../server/db.js";
import { FileSpeakingAudioStore } from "../server/services/speaking-audio-store.js";
import { cleanupLocalSpeakingTemp } from "../server/services/speaking-temp-cleanup.js";
import { speakingMockBatchPath } from "../server/speaking-mock-types.js";

const limits = { maxExamBytes: 10_000, maxUserBytes: 10_000, maxGlobalBytes: 10_000 };

async function exists(path: string): Promise<boolean> {
  try { await access(path); return true; } catch { return false; }
}

test("local cleanup removes expired exams, old completed rows and orphan files", async (t) => {
  const dataDirectory = await mkdtemp(join(tmpdir(), "ielts-speaking-cleanup-"));
  t.after(() => rm(dataDirectory, { recursive: true, force: true }));
  const accountId = "cleanup-user";
  await mkdir(join(dataDirectory, "users"), { recursive: true });
  const databasePath = join(dataDirectory, "users", accountId + ".sqlite");
  const store = new LearningStore(databasePath, accountId);
  const audio = new FileSpeakingAudioStore(dataDirectory);

  const expiredId = "11111111-1111-4111-8111-111111111111";
  const freshId = "22222222-2222-4222-8222-222222222222";
  const completedId = "33333333-3333-4333-8333-333333333333";
  const now = new Date();
  const expiredAt = new Date(now.getTime() - 25 * 3_600_000).toISOString();
  const completedAt = new Date(now.getTime() - 8 * 24 * 3_600_000).toISOString();

  store.reserveSpeakingMockBatch(expiredId, { index: 0, bytes: 300, sampleIds: ["P1-1"] }, now.toISOString(), limits);
  await audio.put(speakingMockBatchPath(accountId, expiredId, 0), Buffer.from("expired"));
  store.database.prepare("UPDATE speaking_mock_exams SET updated_at=? WHERE exam_id=?").run(expiredAt, expiredId);

  store.reserveSpeakingMockBatch(freshId, { index: 0, bytes: 300, sampleIds: ["P1-1"] }, now.toISOString(), limits);
  await audio.put(speakingMockBatchPath(accountId, freshId, 0), Buffer.from("fresh"));

  store.reserveSpeakingMockBatch(completedId, { index: 0, bytes: 300, sampleIds: ["P1-1"] }, now.toISOString(), limits);
  store.database.prepare("UPDATE speaking_mock_exams SET status='completed', updated_at=? WHERE exam_id=?")
    .run(completedAt, completedId);

  await audio.put("speaking-temp/orphan/batch-0.bin", Buffer.from("orphan"));
  const orphanPath = join(dataDirectory, "speaking-temp", "orphan", "batch-0.bin");
  const orphanTime = new Date(now.getTime() - 49 * 3_600_000);
  await utimes(orphanPath, orphanTime, orphanTime);

  store.database.close();
  const counts = await cleanupLocalSpeakingTemp(dataDirectory);
  assert.equal(counts.exams, 2);
  assert.equal(counts.objects, 1);
  assert.equal(counts.orphans, 1);
  assert.equal(await exists(join(dataDirectory, "speaking-temp", accountId, expiredId)), false);
  assert.equal(await exists(join(dataDirectory, "speaking-temp", accountId, freshId)), true);
  assert.equal(await exists(orphanPath), false);

  const reopened = new LearningStore(databasePath, accountId);
  assert.equal(reopened.speakingMockExam(expiredId), undefined);
  assert.ok(reopened.speakingMockExam(freshId));
  assert.equal(reopened.speakingMockExam(completedId), undefined);
  reopened.database.close();
});
