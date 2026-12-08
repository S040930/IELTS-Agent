import type { MockAssessmentManifest, MockAssessmentTurnManifest } from "./speaking.js";

export const SPEAKING_UPLOAD_LIMITS = {
  batchBytes: 3_500_000,
  clipBytes: 3_500_000,
  examBytes: 5_500_000,
  maxClips: 40,
  maxBatches: 4,
} as const;

export interface SpeakingUploadLimits {
  batchBytes: number;
  clipBytes: number;
  examBytes: number;
  maxClips: number;
  maxBatches: number;
}

export interface SpeakingUploadSource {
  manifest: MockAssessmentManifest;
  audio: Record<string, Blob>;
}

export interface SpeakingUploadClip {
  sampleId: string;
  blob: Blob;
}

export interface SpeakingUploadBatchPlan {
  index: number;
  clips: SpeakingUploadClip[];
  bytes: number;
}

export interface PreparedSpeakingUpload {
  manifest: MockAssessmentManifest;
  audio: Record<string, Blob>;
  batches: Array<SpeakingUploadBatchPlan & { count: number }>;
  downgraded: string[];
}

/** Packs clips in order without splitting a turn across batches. */
export function planSpeakingUploadBatches(
  clips: readonly SpeakingUploadClip[],
  limit: number = SPEAKING_UPLOAD_LIMITS.batchBytes,
): SpeakingUploadBatchPlan[] {
  const batches: SpeakingUploadBatchPlan[] = [];
  let current: SpeakingUploadBatchPlan | undefined;
  for (const clip of clips) {
    if (current && current.clips.length && current.bytes + clip.blob.size > limit) {
      batches.push(current);
      current = undefined;
    }
    current ??= { index: batches.length, clips: [], bytes: 0 };
    current.clips.push(clip);
    current.bytes += clip.blob.size;
  }
  if (current) batches.push(current);
  return batches;
}

/**
 * Clones the manifest, drops unusable or oversized recordings to transcript-only,
 * and packs the rest into deterministic upload batches.
 */
export function prepareSpeakingUpload(
  source: SpeakingUploadSource,
  limits: SpeakingUploadLimits = SPEAKING_UPLOAD_LIMITS,
): PreparedSpeakingUpload {
  const manifest: MockAssessmentManifest = {
    parts: source.manifest.parts.map(part => ({
      ...part,
      questions: [...part.questions],
      answers: part.answers.map(answer => ({ ...answer })),
    })),
  };
  const answers = new Map<string, MockAssessmentTurnManifest>();
  const collected: SpeakingUploadClip[] = [];
  const downgraded: string[] = [];

  for (const part of manifest.parts) {
    for (const answer of part.answers) {
      answers.set(answer.sampleId, answer);
      if (!answer.audio) continue;
      const blob = source.audio[answer.sampleId];
      if (!blob || blob.size < 256 || blob.size > limits.clipBytes) {
        answer.audio = false;
        downgraded.push(answer.sampleId);
        continue;
      }
      collected.push({ sampleId: answer.sampleId, blob });
    }
  }

  let totalBytes = collected.reduce((sum, clip) => sum + clip.blob.size, 0);
  while (totalBytes > limits.examBytes && collected.length) {
    const dropped = collected.pop()!;
    totalBytes -= dropped.blob.size;
    const answer = answers.get(dropped.sampleId);
    if (answer) answer.audio = false;
    downgraded.push(dropped.sampleId);
  }
  if (collected.length > limits.maxClips) {
    for (const dropped of collected.splice(limits.maxClips)) {
      const answer = answers.get(dropped.sampleId);
      if (answer) answer.audio = false;
      downgraded.push(dropped.sampleId);
    }
  }

  const audio: Record<string, Blob> = {};
  for (const clip of collected) audio[clip.sampleId] = clip.blob;

  let batches = planSpeakingUploadBatches(collected, limits.batchBytes);
  while (batches.length > limits.maxBatches) {
    const dropped = batches.pop()!;
    for (const clip of dropped.clips) {
      delete audio[clip.sampleId];
      const answer = answers.get(clip.sampleId);
      if (answer) answer.audio = false;
      downgraded.push(clip.sampleId);
    }
  }

  return {
    manifest,
    audio,
    batches: batches.map((batch, index) => ({ ...batch, index, count: batches.length })),
    downgraded,
  };
}
