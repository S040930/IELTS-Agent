import { speakingSampleIdPattern } from "../../src/shared/speaking.js";
import { isMp3 } from "./mp3.js";

export const speakingBatchMagic = Buffer.from("IUP1", "ascii");
export const speakingBatchVersion = 1;
export const speakingBatchMaxHeaderBytes = 64 * 1024;

export interface SpeakingUploadBatchHeader {
  version: 1;
  examId: string;
  batchIndex: number;
  payloadBytes: number;
  clips: Array<{ sampleId: string; offset: number; length: number }>;
}

export class SpeakingBatchFormatError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SpeakingBatchFormatError";
  }
}

export interface SpeakingBatchClip {
  sampleId: string;
  bytes: Buffer;
}

/** Packs validated per-turn MP3 bytes into one self-describing batch object. */
export function encodeSpeakingBatch(examId: string, batchIndex: number, clips: readonly SpeakingBatchClip[]): Buffer {
  let offset = 0;
  const headerClips = clips.map((clip) => {
    const entry = { sampleId: clip.sampleId, offset, length: clip.bytes.length };
    offset += clip.bytes.length;
    return entry;
  });
  const header: SpeakingUploadBatchHeader = {
    version: speakingBatchVersion, examId, batchIndex, payloadBytes: offset, clips: headerClips,
  };
  const headerBytes = Buffer.from(JSON.stringify(header), "utf8");
  if (headerBytes.length > speakingBatchMaxHeaderBytes) throw new SpeakingBatchFormatError("批次头过大");
  const body = Buffer.allocUnsafe(8 + headerBytes.length + offset);
  speakingBatchMagic.copy(body, 0);
  body.writeUInt32BE(headerBytes.length, 4);
  headerBytes.copy(body, 8);
  let at = 8 + headerBytes.length;
  for (const clip of clips) {
    clip.bytes.copy(body, at);
    at += clip.bytes.length;
  }
  return body;
}

/** Decodes a batch object and returns only the original per-turn MP3 slices. */
export function decodeSpeakingBatch(
  body: Buffer,
  expected: { examId: string; batchIndex: number },
): { header: SpeakingUploadBatchHeader; clips: Map<string, Buffer> } {
  if (body.length < 10) throw new SpeakingBatchFormatError("批次对象过短");
  if (!body.subarray(0, 4).equals(speakingBatchMagic)) throw new SpeakingBatchFormatError("批次对象标识无效");
  const headerLength = body.readUInt32BE(4);
  if (headerLength < 2 || headerLength > speakingBatchMaxHeaderBytes || 8 + headerLength > body.length) {
    throw new SpeakingBatchFormatError("批次头长度无效");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(body.subarray(8, 8 + headerLength).toString("utf8"));
  } catch {
    throw new SpeakingBatchFormatError("批次头不是有效 JSON");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new SpeakingBatchFormatError("批次头格式无效");
  const header = parsed as Partial<SpeakingUploadBatchHeader>;
  if (header.version !== speakingBatchVersion) throw new SpeakingBatchFormatError("批次版本无效");
  if (header.examId !== expected.examId) throw new SpeakingBatchFormatError("批次场次不匹配");
  if (header.batchIndex !== expected.batchIndex || !Number.isInteger(header.batchIndex)) {
    throw new SpeakingBatchFormatError("批次编号不匹配");
  }
  if (typeof header.payloadBytes !== "number" || !Number.isInteger(header.payloadBytes) || header.payloadBytes < 0) {
    throw new SpeakingBatchFormatError("批次音频长度无效");
  }
  if (!Array.isArray(header.clips) || header.clips.length === 0 || header.clips.length > 40) {
    throw new SpeakingBatchFormatError("批次片段数量无效");
  }
  const payload = body.subarray(8 + headerLength);
  if (payload.length !== header.payloadBytes) throw new SpeakingBatchFormatError("批次音频长度不匹配");

  const clips = new Map<string, Buffer>();
  let cursor = 0;
  for (const candidate of header.clips) {
    if (!candidate || typeof candidate !== "object") throw new SpeakingBatchFormatError("批次片段格式无效");
    const clip = candidate as { sampleId?: unknown; offset?: unknown; length?: unknown };
    if (typeof clip.sampleId !== "string" || !speakingSampleIdPattern.test(clip.sampleId)) {
      throw new SpeakingBatchFormatError("批次片段编号无效");
    }
    if (clips.has(clip.sampleId)) throw new SpeakingBatchFormatError("批次片段编号重复");
    if (clip.offset !== cursor || typeof clip.offset !== "number" || !Number.isInteger(clip.offset)) {
      throw new SpeakingBatchFormatError("批次片段偏移无效");
    }
    if (typeof clip.length !== "number" || !Number.isInteger(clip.length) || clip.length < 256) {
      throw new SpeakingBatchFormatError("批次片段长度无效");
    }
    if (clip.offset + clip.length > payload.length) throw new SpeakingBatchFormatError("批次片段越界");
    const bytes = Buffer.from(payload.subarray(clip.offset, clip.offset + clip.length));
    if (!isMp3(bytes)) throw new SpeakingBatchFormatError("批次片段不是有效 MP3");
    clips.set(clip.sampleId, bytes);
    cursor += clip.length;
  }
  if (cursor !== payload.length) throw new SpeakingBatchFormatError("批次片段未覆盖全部音频");
  return { header: header as SpeakingUploadBatchHeader, clips };
}
