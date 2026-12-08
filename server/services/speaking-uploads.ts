import { createHash } from "node:crypto";
import type { IncomingMessage } from "node:http";
import type { MockAssessmentManifest, MockAssessmentResult } from "../../src/shared/speaking.js";
import { HttpError } from "../http-error.js";
import { readMultipart } from "../http-body.js";
import type { LearningRepository } from "../store-contract.js";
import {
  SPEAKING_MOCK_LIMITS,
  speakingMockBatchPath,
  speakingMockExamPrefix,
  type ReserveSpeakingMockResult,
} from "../speaking-mock-types.js";
import type { MeasuredUsage } from "./model-usage.js";
import { isMp3 } from "./mp3.js";
import { assessSpeakingMockAudio, type SpeakingAssessment } from "./speaking-assessment.js";
import type { SpeakingAudioStore } from "./speaking-audio-store.js";
import {
  decodeSpeakingBatch,
  encodeSpeakingBatch,
  speakingSampleIdPattern,
  SpeakingBatchFormatError,
} from "./speaking-upload-format.js";

const examIdPattern = /^[a-f0-9-]{36}$/i;
const nowIso = () => new Date().toISOString();

function stringField(form: FormData, name: string, message: string): string {
  const value = form.get(name);
  if (typeof value !== "string" || !value.trim()) throw new HttpError(message, 400);
  return value.trim();
}

function integerField(form: FormData, name: string, message: string, min: number, max: number): number {
  const value = Number(stringField(form, name, message));
  if (!Number.isInteger(value) || value < min || value > max) throw new HttpError(message, 400);
  return value;
}

function reserveError(result: ReserveSpeakingMockResult): HttpError {
  if (result.status === "busy") return new HttpError("这场考试正在终评或已完成，暂时不能上传。", 409, "assessment_busy");
  if (result.status === "expired") return new HttpError("口语上传场次已过期，请重新开始。", 410, "upload_expired");
  if (result.status === "over_limit") {
    if (result.scope === "user") return new HttpError("临时录音空间已满，请稍后重试。", 429, "upload_quota");
    if (result.scope === "global") return new HttpError("临时录音服务繁忙，请稍后重试。", 503, "upload_quota");
    return new HttpError("本场作答原声超过大小上限。", 413, "upload_too_large");
  }
  return new HttpError("本场作答原声超过大小上限。", 413, "upload_too_large");
}

export interface ReceivedSpeakingUpload {
  stored: string[];
  clipCount: number;
  totalBytes: number;
}

/** Validates one multipart batch and stores it as a single private object. */
export async function receiveSpeakingUpload(req: IncomingMessage, input: {
  userId: string;
  repository: LearningRepository;
  audio: SpeakingAudioStore;
}): Promise<ReceivedSpeakingUpload> {
  const form = await readMultipart(req, SPEAKING_MOCK_LIMITS.maxUploadBodyBytes, {
    tooLarge: "提交的作答原声过大，请缩小题量后重试。",
    notMultipart: "口语上传需要 multipart 表单。",
    malformed: "口语上传表单无法解析。",
    empty: "口语上传请求为空。",
  });

  const examId = stringField(form, "examId", "口语上传场次编号无效。").toLowerCase();
  if (!examIdPattern.test(examId)) throw new HttpError("口语上传场次编号无效。", 400);
  const batchIndex = integerField(form, "batchIndex", "口语上传批次编号无效。", 0, SPEAKING_MOCK_LIMITS.maxBatches - 1);
  const batchCount = integerField(form, "batchCount", "口语上传批次数量无效。", 1, SPEAKING_MOCK_LIMITS.maxBatches);
  if (batchIndex >= batchCount) throw new HttpError("口语上传批次编号无效。", 400);

  const rawSampleIds = stringField(form, "sampleIds", "作答原声编号无效。");
  let parsed: unknown;
  try { parsed = JSON.parse(rawSampleIds); }
  catch { throw new HttpError("作答原声编号无效。", 400); }
  if (!Array.isArray(parsed) || parsed.length === 0 || parsed.length > SPEAKING_MOCK_LIMITS.maxClips) {
    throw new HttpError("作答原声编号无效。", 400);
  }
  const sampleIds: string[] = [];
  for (const item of parsed) {
    if (typeof item !== "string" || !speakingSampleIdPattern.test(item) || sampleIds.includes(item)) {
      throw new HttpError("作答原声编号无效或重复。", 400);
    }
    sampleIds.push(item);
  }

  const files = new Map<string, File>();
  for (const [name, value] of form.entries()) {
    if (typeof value === "string") continue;
    if (!speakingSampleIdPattern.test(name) || files.has(name)) {
      throw new HttpError("作答原声编号无效或重复。", 400);
    }
    files.set(name, value);
  }
  if (files.size !== sampleIds.length) throw new HttpError("上传的音频与片段编号不一致。", 400);

  const clips: Array<{ sampleId: string; bytes: Buffer }> = [];
  let totalBytes = 0;
  for (const sampleId of sampleIds) {
    const file = files.get(sampleId);
    if (!file) throw new HttpError("上传的音频与片段编号不一致。", 400);
    if (file.size < 256 || file.size > SPEAKING_MOCK_LIMITS.maxClipBytes) {
      throw new HttpError(`作答 ${sampleId} 的音频大小无效。`, 400);
    }
    if (file.type && !/^audio\/(?:mpeg|mp3)$/i.test(file.type) && file.type !== "application/octet-stream") {
      throw new HttpError(`作答 ${sampleId} 的音频格式无效。`, 400);
    }
    const bytes = Buffer.from(await file.arrayBuffer());
    if (!isMp3(bytes)) throw new HttpError(`作答 ${sampleId} 不是有效的 MP3 音频。`, 400);
    totalBytes += bytes.length;
    clips.push({ sampleId, bytes });
  }
  if (totalBytes > SPEAKING_MOCK_LIMITS.maxBatchBytes) {
    throw new HttpError("本批作答原声超过大小上限。", 413, "upload_too_large");
  }

  const body = encodeSpeakingBatch(examId, batchIndex, clips);
  const reserved = await input.repository.reserveSpeakingMockBatch(examId, {
    index: batchIndex, bytes: totalBytes, sampleIds,
  }, nowIso(), {
    maxExamBytes: SPEAKING_MOCK_LIMITS.maxExamBytes,
    maxUserBytes: SPEAKING_MOCK_LIMITS.maxUserBytes,
    maxGlobalBytes: SPEAKING_MOCK_LIMITS.maxGlobalBytes,
  });
  if (reserved.status !== "ok") throw reserveError(reserved);

  try {
    await input.audio.put(speakingMockBatchPath(input.userId, examId, batchIndex), body);
  } catch (error) {
    try { await input.repository.removeSpeakingMockBatch(examId, batchIndex, nowIso()); } catch { /* cleanup is best-effort */ }
    console.error("[speaking:upload] audio store put failed", error instanceof Error ? error.message : String(error));
    throw new HttpError("临时录音存储失败，请重试。", 502);
  }
  try {
    await input.repository.markSpeakingMockBatchStored(examId, batchIndex, nowIso());
  } catch (error) {
    console.error("[speaking:upload] marking batch stored failed", error instanceof Error ? error.message : String(error));
    throw new HttpError("临时录音状态保存失败，请重试。", 502);
  }
  return { stored: sampleIds, clipCount: reserved.exam.clipCount, totalBytes: reserved.exam.totalBytes };
}

export type SpeakingMockUploadAssessment =
  | { cached: false; assessment: SpeakingAssessment }
  | { cached: true; result: MockAssessmentResult; model?: string; usage?: MeasuredUsage };

/** Claims one exam, rebuilds its per-turn audio, and runs the existing whole-test assessment. */
export async function assessSpeakingMockFromUploads(input: {
  userId: string;
  examId: string;
  manifest: MockAssessmentManifest;
  repository: LearningRepository;
  audio: SpeakingAudioStore;
  locale: "zh" | "en";
}): Promise<SpeakingMockUploadAssessment> {
  const exam = await input.repository.speakingMockExam(input.examId);
  if (!exam) throw new HttpError("口语上传场次已过期，请重新开始。", 410, "upload_expired");

  const manifestHash = createHash("sha256").update(JSON.stringify(input.manifest)).digest("hex");
  const claim = await input.repository.claimSpeakingMockAssessment(
    input.examId, manifestHash, nowIso(),
    new Date(Date.now() - SPEAKING_MOCK_LIMITS.assessmentStaleMs).toISOString(),
  );
  if (claim.status === "busy") throw new HttpError("这场考试的终评仍在进行，请稍后重试。", 409, "assessment_busy");
  if (claim.status === "conflict") throw new HttpError("这场考试提交了不同的评分清单，请重新开始。", 409, "manifest_conflict");
  if (claim.status === "expired") throw new HttpError("口语上传场次已过期，请重新开始。", 410, "upload_expired");
  if (claim.status === "completed") {
    if (!claim.exam.result) throw new HttpError("口语上传场次已过期，请重新开始。", 410, "upload_expired");
    return { cached: true, result: claim.exam.result, model: claim.exam.model, usage: claim.exam.usage };
  }

  const current = await input.repository.speakingMockExam(input.examId);
  if (!current) throw new HttpError("口语上传场次已过期，请重新开始。", 410, "upload_expired");

  let assessment: SpeakingAssessment;
  try {
    const expected = new Set<string>();
    for (const part of input.manifest.parts) {
      for (const answer of part.answers) if (answer.audio) expected.add(answer.sampleId);
    }
    const stored = current.batches.filter(batch => batch.stored);
    const bySample = new Map<string, number>();
    for (const batch of stored) {
      for (const sampleId of batch.sampleIds) {
        if (bySample.has(sampleId)) throw new HttpError("作答原声编号重复，请重新上传。", 422, "upload_incomplete");
        bySample.set(sampleId, batch.index);
      }
    }
    const totalBytes = stored.reduce((sum, batch) => sum + batch.bytes, 0);
    if (expected.size === 0 || bySample.size !== expected.size ||
        [...expected].some(sampleId => !bySample.has(sampleId)) ||
        totalBytes > SPEAKING_MOCK_LIMITS.maxExamBytes) {
      throw new HttpError("作答原声尚未完整上传，请重新上传。", 422, "upload_incomplete");
    }

    const loaded = await Promise.all(stored.map(async (batch) => {
      const body = await input.audio.get(speakingMockBatchPath(input.userId, input.examId, batch.index));
      if (!body) throw new HttpError("作答原声尚未完整上传，请重新上传。", 422, "upload_incomplete");
      try {
        return { batch, decoded: decodeSpeakingBatch(body, { examId: input.examId, batchIndex: batch.index }) };
      } catch (error) {
        if (error instanceof SpeakingBatchFormatError) {
          throw new HttpError("上传的作答原声已损坏，请重新上传。", 422, "upload_incomplete");
        }
        throw error;
      }
    }));

    const audio = new Map<string, Buffer>();
    for (const { batch, decoded } of loaded) {
      if (decoded.clips.size !== batch.sampleIds.length ||
          batch.sampleIds.some(sampleId => !decoded.clips.has(sampleId))) {
        throw new HttpError("作答原声尚未完整上传，请重新上传。", 422, "upload_incomplete");
      }
      for (const [sampleId, bytes] of decoded.clips) audio.set(sampleId, bytes);
    }
    if (audio.size !== expected.size || [...expected].some(sampleId => !audio.has(sampleId))) {
      throw new HttpError("作答原声尚未完整上传，请重新上传。", 422, "upload_incomplete");
    }

    assessment = await assessSpeakingMockAudio({
      manifest: input.manifest, audio, requestId: input.examId, locale: input.locale,
    });
  } catch (error) {
    try {
      await input.repository.failSpeakingMockAssessment(
        input.examId, error instanceof Error ? error.message : String(error), nowIso(),
      );
    } catch { /* keep the original failure */ }
    throw error;
  }

  let completed = false;
  try {
    await input.repository.completeSpeakingMockAssessment(
      input.examId, assessment.result, assessment.model, assessment.usage, nowIso(),
    );
    completed = true;
  } catch (error) {
    console.error("[speaking:upload] could not cache assessment", error instanceof Error ? error.message : String(error));
  }

  if (completed) {
    try {
      const prefix = speakingMockExamPrefix(input.userId, input.examId);
      const objects = await input.audio.list(prefix);
      await input.audio.delete(objects.map(object => object.pathname));
    } catch (error) {
      console.error("[speaking:upload] could not delete temporary audio", error instanceof Error ? error.message : String(error));
    }
  }
  return { cached: false, assessment };
}

/** Removes one exam's temporary audio; a fresh assessing lease is left to finish. */
export async function deleteSpeakingMockUploads(input: {
  userId: string;
  examId: string;
  repository: LearningRepository;
  audio: SpeakingAudioStore;
}): Promise<void> {
  const exam = await input.repository.speakingMockExam(input.examId);
  if (!exam) return;
  if (exam.status === "assessing" &&
      (!exam.claimedAt || Date.now() - Date.parse(exam.claimedAt) < SPEAKING_MOCK_LIMITS.assessmentStaleMs)) {
    throw new HttpError("这场考试的终评仍在进行，请稍后重试。", 409, "assessment_busy");
  }
  try {
    const objects = await input.audio.list(speakingMockExamPrefix(input.userId, input.examId));
    await input.audio.delete(objects.map(object => object.pathname));
  } catch (error) {
    console.error("[speaking:upload] could not delete temporary audio", error instanceof Error ? error.message : String(error));
    try { await input.repository.abandonSpeakingMockExam(input.examId, nowIso()); } catch { /* cleanup will retry */ }
    return;
  }
  await input.repository.deleteSpeakingMockExam(input.examId);
}
