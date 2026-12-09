import type { MockAssessmentResult } from "../src/shared/speaking.js";
import { parseStoredJson as parse } from "./store-json.js";
import type { MeasuredUsage } from "./services/model-usage.js";
import type {
  ClaimSpeakingMockResult,
  SpeakingMockBatchEntry,
  SpeakingMockExamRecord,
  SpeakingMockExamStatus,
} from "./speaking-mock-types.js";

/** Maps one speaking_mock_exams row from either store into the shared record shape. */
export function speakingMockExamRecord(row: Record<string, unknown>): SpeakingMockExamRecord {
  const batches = parse<SpeakingMockBatchEntry[]>(row.batches_json, []);
  const result = parse<MockAssessmentResult | null>(row.result_json, null);
  const usage = parse<MeasuredUsage | null>(row.usage_json, null);
  return {
    userId: String(row.user_id), examId: String(row.exam_id),
    status: String(row.status) as SpeakingMockExamStatus,
    batches: Array.isArray(batches) ? batches : [],
    clipCount: Number(row.clip_count ?? 0), totalBytes: Number(row.total_bytes ?? 0),
    ...(row.manifest_hash ? { manifestHash: String(row.manifest_hash) } : {}),
    ...(result ? { result } : {}),
    ...(row.model ? { model: String(row.model) } : {}),
    ...(usage ? { usage } : {}),
    ...(row.error ? { error: String(row.error) } : {}),
    createdAt: String(row.created_at), updatedAt: String(row.updated_at),
    ...(row.claimed_at ? { claimedAt: String(row.claimed_at) } : {}),
  };
}

export interface SpeakingMockBatchTotals {
  batches: SpeakingMockBatchEntry[];
  clipCount: number;
  totalBytes: number;
}

export function speakingMockBatchTotals(batches: SpeakingMockBatchEntry[]): SpeakingMockBatchTotals {
  return {
    batches,
    clipCount: batches.reduce((sum, item) => sum + item.sampleIds.length, 0),
    totalBytes: batches.reduce((sum, item) => sum + item.bytes, 0),
  };
}

/** Replaces the same-index batch and recomputes clip and byte totals. */
export function mergeSpeakingMockBatch(
  existing: SpeakingMockExamRecord | undefined,
  batch: { index: number; bytes: number; sampleIds: string[] },
): SpeakingMockBatchTotals {
  const batches = (existing?.batches ?? []).filter(item => item.index !== batch.index);
  batches.push({ index: batch.index, bytes: batch.bytes, sampleIds: [...batch.sampleIds], stored: false });
  batches.sort((left, right) => left.index - right.index);
  return speakingMockBatchTotals(batches);
}

/** Returns the quota scope exceeded after swapping the existing exam bytes for the next bytes. */
export function speakingMockQuotaScope(input: {
  userBytes: number;
  globalBytes: number;
  previousBytes: number;
  nextBytes: number;
  maxUserBytes: number;
  maxGlobalBytes: number;
}): "user" | "global" | null {
  const userBytes = input.userBytes - input.previousBytes + input.nextBytes;
  const globalBytes = input.globalBytes - input.previousBytes + input.nextBytes;
  if (userBytes > input.maxUserBytes) return "user";
  if (globalBytes > input.maxGlobalBytes) return "global";
  return null;
}

/** Returns the claim outcome that ends the transaction, or null when the store should claim. */
export function claimSpeakingMockDecision(
  record: SpeakingMockExamRecord | undefined,
  manifestHash: string,
  staleBefore: string,
): ClaimSpeakingMockResult | null {
  if (!record) return { status: "expired" };
  if (record.status === "abandoned") return { status: "expired" };
  if (record.manifestHash && record.manifestHash !== manifestHash) return { status: "conflict" };
  if (record.status === "completed") return { status: "completed", exam: record };
  if (record.status === "assessing" && record.claimedAt && record.claimedAt >= staleBefore) return { status: "busy" };
  return null;
}
