import { readdir } from "node:fs/promises";
import { join } from "node:path";
import type { Client } from "@neondatabase/serverless";
import { LearningStore } from "../db.js";
import { PostgresLearningStore } from "../postgres-store.js";
import { SPEAKING_MOCK_LIMITS, speakingMockExamPrefix } from "../speaking-mock-types.js";
import { BlobSpeakingAudioStore, FileSpeakingAudioStore } from "./speaking-audio-store.js";

export interface SpeakingTempCleanupCounts {
  exams: number;
  objects: number;
  orphans: number;
}

const activeStatuses = ["uploading", "assessing", "failed", "abandoned"] as const;

/** Removes expired temporary recordings for every local account plus old orphan files. */
export async function cleanupLocalSpeakingTemp(
  dataDirectory: string,
  options: { ttlHours?: number; now?: number } = {},
): Promise<SpeakingTempCleanupCounts> {
  const ttlHours = Math.max(1, options.ttlHours ??
    Number(process.env.SPEAKING_TEMP_TTL_HOURS ?? SPEAKING_MOCK_LIMITS.defaultTtlHours));
  const now = options.now ?? Date.now();
  const cutoff = new Date(now - ttlHours * 3_600_000).toISOString();
  const completedCutoff = new Date(now - SPEAKING_MOCK_LIMITS.completedRetentionMs).toISOString();
  const orphanCutoff = new Date(now - SPEAKING_MOCK_LIMITS.orphanRetentionMs);
  const audio = new FileSpeakingAudioStore(dataDirectory);
  const usersDirectory = join(dataDirectory, "users");

  let accounts: string[] = [];
  try {
    accounts = (await readdir(usersDirectory))
      .filter(name => name.endsWith(".sqlite"))
      .map(name => name.slice(0, -".sqlite".length));
  } catch {
    accounts = [];
  }

  let exams = 0;
  let objects = 0;
  for (const accountId of accounts) {
    const store = new LearningStore(join(usersDirectory, accountId + ".sqlite"), accountId);
    try {
      const expired = [
        ...await store.expiredSpeakingMockExams(cutoff, activeStatuses, 100),
        ...await store.expiredSpeakingMockExams(completedCutoff, ["completed"], 100),
      ];
      for (const exam of expired) {
        const found = await audio.list(speakingMockExamPrefix(exam.userId, exam.examId));
        await audio.delete(found.map(item => item.pathname));
        store.deleteSpeakingMockExam(exam.examId);
        exams += 1;
        objects += found.length;
      }
    } finally {
      store.database.close();
    }
  }

  const all = await audio.list("speaking-temp/");
  const orphans = all.filter(item => item.uploadedAt < orphanCutoff);
  await audio.delete(orphans.map(item => item.pathname));
  return { exams, objects, orphans: orphans.length };
}

/** Removes expired temporary recordings from Postgres metadata and private Blob storage. */
export async function cleanupCloudSpeakingTemp(
  client: Client,
  options: { ttlHours?: number; now?: number } = {},
): Promise<SpeakingTempCleanupCounts> {
  const ttlHours = Math.max(1, options.ttlHours ??
    Number(process.env.SPEAKING_TEMP_TTL_HOURS ?? SPEAKING_MOCK_LIMITS.defaultTtlHours));
  const now = options.now ?? Date.now();
  const cutoff = new Date(now - ttlHours * 3_600_000).toISOString();
  const completedCutoff = new Date(now - SPEAKING_MOCK_LIMITS.completedRetentionMs).toISOString();
  const orphanCutoff = new Date(now - SPEAKING_MOCK_LIMITS.orphanRetentionMs);
  const audio = new BlobSpeakingAudioStore();
  const catalog = new PostgresLearningStore(client);

  let exams = 0;
  let objects = 0;
  const expired = [
    ...await catalog.expiredSpeakingMockExams(cutoff, activeStatuses, 100),
    ...await catalog.expiredSpeakingMockExams(completedCutoff, ["completed"], 100),
  ];
  for (const exam of expired) {
    const found = await audio.list(speakingMockExamPrefix(exam.userId, exam.examId));
    await audio.delete(found.map(item => item.pathname));
    await new PostgresLearningStore(client, exam.userId).deleteSpeakingMockExam(exam.examId);
    exams += 1;
    objects += found.length;
  }

  const all = await audio.list("speaking-temp/");
  const orphans = all.filter(item => item.uploadedAt < orphanCutoff);
  await audio.delete(orphans.map(item => item.pathname));
  return { exams, objects, orphans: orphans.length };
}
