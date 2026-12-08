import type { PreparedSpeakingUpload } from "../shared/speaking-upload.js";

export interface UploadProgress {
  done: number;
  total: number;
  uploadedBytes: number;
  totalBytes: number;
}

export class SpeakingUploadError extends Error {
  constructor(
    message: string,
    readonly batchIndex: number,
    readonly completed: Set<number>,
    readonly cause?: unknown,
  ) {
    super(message);
    this.name = "SpeakingUploadError";
  }
}

const retryDelays = [800, 1600];

function retryable(error: unknown): boolean {
  if (error && typeof error === "object" && "status" in error && typeof (error as { status: unknown }).status === "number") {
    const status = (error as { status: number }).status;
    const code = (error as { code?: unknown }).code;
    if (code === "upload_quota" || code === "upload_expired" || code === "upload_incomplete") return false;
    return status === 408 || status === 429 || status >= 500;
  }
  return true;
}

function abortError(signal: AbortSignal): unknown {
  return signal.reason ?? new DOMException("Aborted", "AbortError");
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) { reject(abortError(signal)); return; }
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", abort);
      resolve();
    }, ms);
    const abort = () => {
      clearTimeout(timer);
      reject(abortError(signal));
    };
    signal.addEventListener("abort", abort, { once: true });
  });
}

/**
 * Uploads prepared batches sequentially, resuming after the last completed batch.
 * The caller owns the `completed` set so a failed page attempt can continue later.
 */
export async function uploadSpeakingMockAudio(
  examId: string,
  prepared: PreparedSpeakingUpload,
  options: {
    signal: AbortSignal;
    completed: Set<number>;
    uploadBatch: (form: FormData, signal: AbortSignal) => Promise<unknown>;
    onProgress?: (progress: UploadProgress) => void;
  },
): Promise<Set<number>> {
  const completed = options.completed;
  const total = prepared.batches.length;
  const totalBytes = prepared.batches.reduce((sum, batch) => sum + batch.bytes, 0);
  let uploadedBytes = prepared.batches
    .filter(batch => completed.has(batch.index))
    .reduce((sum, batch) => sum + batch.bytes, 0);
  const report = () => options.onProgress?.({ done: completed.size, total, uploadedBytes, totalBytes });
  report();

  for (const batch of prepared.batches) {
    if (completed.has(batch.index)) continue;
    if (options.signal.aborted) throw abortError(options.signal);

    const form = new FormData();
    form.append("examId", examId);
    form.append("batchIndex", String(batch.index));
    form.append("batchCount", String(total));
    form.append("sampleIds", JSON.stringify(batch.clips.map(clip => clip.sampleId)));
    for (const clip of batch.clips) form.append(clip.sampleId, clip.blob, clip.sampleId + ".mp3");

    for (let attempt = 0; ; attempt += 1) {
      try {
        await options.uploadBatch(form, options.signal);
        completed.add(batch.index);
        uploadedBytes += batch.bytes;
        report();
        break;
      } catch (error) {
        if (options.signal.aborted) throw error;
        if (attempt >= retryDelays.length || !retryable(error)) {
          throw new SpeakingUploadError(
            error instanceof Error ? error.message : String(error),
            batch.index, completed, error,
          );
        }
        await sleep(retryDelays[attempt]!, options.signal);
      }
    }
  }
  return completed;
}
