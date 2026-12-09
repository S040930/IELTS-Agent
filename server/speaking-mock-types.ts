import type { MockAssessmentResult } from "../src/shared/speaking.js";
import { SPEAKING_UPLOAD_LIMITS } from "../src/shared/speaking-upload.js";
import type { MeasuredUsage } from "./services/model-usage.js";

export const SPEAKING_MOCK_LIMITS = {
  maxBatchBytes: SPEAKING_UPLOAD_LIMITS.batchBytes,
  maxClipBytes: SPEAKING_UPLOAD_LIMITS.clipBytes,
  maxExamBytes: SPEAKING_UPLOAD_LIMITS.examBytes,
  maxUploadBodyBytes: 3_932_160,
  maxClips: SPEAKING_UPLOAD_LIMITS.maxClips,
  maxBatches: SPEAKING_UPLOAD_LIMITS.maxBatches,
  maxUserBytes: 12 * 1024 * 1024,
  maxGlobalBytes: 120 * 1024 * 1024,
  assessmentStaleMs: 240_000,
  completedRetentionMs: 7 * 24 * 60 * 60_000,
  orphanRetentionMs: 48 * 60 * 60_000,
  defaultTtlHours: 24,
} as const;

export type SpeakingMockExamStatus = "uploading" | "assessing" | "completed" | "failed" | "abandoned";

export interface SpeakingMockBatchEntry {
  index: number;
  bytes: number;
  sampleIds: string[];
  stored: boolean;
}

export interface SpeakingMockExamRecord {
  userId: string;
  examId: string;
  status: SpeakingMockExamStatus;
  batches: SpeakingMockBatchEntry[];
  clipCount: number;
  totalBytes: number;
  manifestHash?: string;
  result?: MockAssessmentResult;
  model?: string;
  usage?: MeasuredUsage;
  error?: string;
  createdAt: string;
  updatedAt: string;
  claimedAt?: string;
}

export type ReserveSpeakingMockResult =
  | { status: "ok"; exam: SpeakingMockExamRecord }
  | { status: "busy" }
  | { status: "expired" }
  | { status: "over_limit"; scope: "exam" | "user" | "global" };

export type ClaimSpeakingMockResult =
  | { status: "claimed" }
  | { status: "completed"; exam: SpeakingMockExamRecord }
  | { status: "busy" }
  | { status: "expired" }
  | { status: "conflict" };

export const activeSpeakingMockStatuses: readonly SpeakingMockExamStatus[] = [
  "uploading", "assessing", "failed", "abandoned",
];

export const speakingMockBatchPath = (userId: string, examId: string, batchIndex: number): string =>
  `speaking-temp/${userId}/${examId}/batch-${batchIndex}.bin`;

export const speakingMockExamPrefix = (userId: string, examId: string): string =>
  `speaking-temp/${userId}/${examId}/`;
