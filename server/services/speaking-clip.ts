import { HttpError } from "../http-error.js";
import { isMp3 } from "./mp3.js";

export interface SpeakingClipOptions {
  maxBytes: number;
  minBytes?: number;
  checkMime: boolean;
}

/** Reads one uploaded per-turn MP3 clip and applies the shared field checks. */
export async function readClip(
  value: FormDataEntryValue | null,
  sampleId: string,
  options: SpeakingClipOptions,
): Promise<Buffer> {
  if (value === null || typeof value === "string") throw new HttpError(`缺少作答 ${sampleId} 的音频。`, 400);
  if (value.size < (options.minBytes ?? 1) || value.size > options.maxBytes) {
    throw new HttpError(`作答 ${sampleId} 的音频大小无效。`, 400);
  }
  if (options.checkMime && value.type && !/^audio\/(?:mpeg|mp3)$/i.test(value.type) && value.type !== "application/octet-stream") {
    throw new HttpError(`作答 ${sampleId} 的音频格式无效。`, 400);
  }
  const bytes = Buffer.from(await value.arrayBuffer());
  if (!isMp3(bytes)) throw new HttpError(`作答 ${sampleId} 不是有效的 MP3 音频。`, 400);
  return bytes;
}
