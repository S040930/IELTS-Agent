import { randomUUID } from "node:crypto";
import type { IncomingMessage } from "node:http";
import {
  parseMockAssessmentManifest,
  type MockAssessmentManifest,
  type MockAssessmentResult,
  type SpeakingFeedback,
  type SpeakingPart,
} from "../../src/shared/speaking.js";
import { speakingMockAssessmentRequest, speakingReviewRequest } from "../../src/shared/speaking-review.js";
import { HttpError } from "../http-error.js";
import { omniAssessmentUsage, type MeasuredUsage } from "./model-usage.js";
import {
  assessmentModel, assessmentReasoningEffort, speakingApiKey, speakingCompletionsUrl,
  speakingConfigurationError, speakingRegion,
} from "./speaking.js";

export const maxAssessmentBytes = 4 * 1024 * 1024;
const assessmentTimeoutMs = 120_000;
const maxTurnAudioBytes = 3_500_000;

export interface SpeakingAssessment {
  result: MockAssessmentResult;
  model: string;
  usage: MeasuredUsage;
  requestId: string;
  durationMs: number;
}

function isMp3(bytes: Buffer): boolean {
  if (bytes.length < 256) return false;
  if (bytes.subarray(0, 3).toString("ascii") === "ID3") return true;
  return bytes[0] === 0xff && (bytes[1]! & 0xe0) === 0xe0;
}

async function readBody(req: IncomingMessage): Promise<Buffer> {
  const declared = Number(req.headers["content-length"] ?? 0);
  if (Number.isFinite(declared) && declared > maxAssessmentBytes) {
    throw new HttpError("提交的评分原声过大，请缩短作答后重试。", 413);
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const data of req) {
    const chunk = Buffer.isBuffer(data) ? data : Buffer.from(data);
    size += chunk.byteLength;
    if (size > maxAssessmentBytes) throw new HttpError("提交的评分原声过大，请缩短作答后重试。", 413);
    chunks.push(chunk);
  }
  if (size === 0) throw new HttpError("评分请求为空。", 400);
  return Buffer.concat(chunks);
}

async function readForm(req: IncomingMessage): Promise<FormData> {
  const header = req.headers["content-type"];
  const contentType = Array.isArray(header) ? header[0] : header;
  if (!contentType || !contentType.toLowerCase().startsWith("multipart/form-data")) {
    throw new HttpError("口语终评需要 multipart 表单。", 415);
  }
  const body = await readBody(req);
  try {
    return await new Request("http://localhost", {
      method: "POST", headers: { "content-type": contentType }, body: new Uint8Array(body),
    }).formData();
  } catch {
    throw new HttpError("口语终评表单无法解析。", 400);
  }
}

async function manifestAudio(manifest: MockAssessmentManifest, form: FormData): Promise<Map<string, Buffer>> {
  const expected = new Set<string>();
  for (const part of manifest.parts) {
    for (const answer of part.answers) {
      if (answer.audio) expected.add(answer.sampleId);
    }
  }
  for (const [name, value] of form.entries()) {
    if (typeof value === "string") continue;
    if (!expected.has(name)) throw new HttpError("评分音频没有对应的作答编号。", 400);
  }

  const audio = new Map<string, Buffer>();
  let total = 0;
  for (const part of manifest.parts) {
    for (const answer of part.answers) {
      const value = form.get(answer.sampleId);
      if (!answer.audio) {
        if (value !== null) throw new HttpError(`作答 ${answer.sampleId} 标记为无音频，但提交了音频文件。`, 400);
        continue;
      }
      if (value === null || typeof value === "string") throw new HttpError(`缺少作答 ${answer.sampleId} 的音频。`, 400);
      if (value.size === 0 || value.size > maxTurnAudioBytes) throw new HttpError(`作答 ${answer.sampleId} 的音频大小无效。`, 400);
      if (value.type && !/^audio\/(?:mpeg|mp3)$/i.test(value.type) && value.type !== "application/octet-stream") {
        throw new HttpError(`作答 ${answer.sampleId} 的音频格式无效。`, 400);
      }
      const bytes = Buffer.from(await value.arrayBuffer());
      if (!isMp3(bytes)) throw new HttpError(`作答 ${answer.sampleId} 不是有效的 MP3 音频。`, 400);
      audio.set(answer.sampleId, bytes);
      total += bytes.length;
    }
  }
  if (audio.size === 0) throw new HttpError("评分需要至少一段作答原声。", 400);
  return audio;
}

function consumeLine(line: string, state: { text: string; usage: unknown }): void {
  const trimmed = line.trim();
  if (!trimmed.startsWith("data:")) return;
  const payload = trimmed.slice(5).trim();
  if (!payload || payload === "[DONE]") return;
  let parsed: Record<string, unknown>;
  try { parsed = JSON.parse(payload) as Record<string, unknown>; }
  catch { return; }
  if (parsed.usage && typeof parsed.usage === "object") state.usage = parsed.usage;
  const choices = parsed.choices as Array<{ delta?: { content?: unknown; reasoning_content?: unknown } }> | undefined;
  const content = choices?.[0]?.delta?.content;
  if (typeof content === "string") state.text += content;
}

async function streamContent(response: Response): Promise<{ text: string; usage: unknown }> {
  const reader = response.body?.getReader();
  if (!reader) throw new HttpError("评分服务返回了空响应。", 502);
  const decoder = new TextDecoder();
  const state = { text: "", usage: null as unknown };
  let buffer = "";
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? "";
      for (const line of lines) consumeLine(line, state);
    }
    buffer += decoder.decode();
    if (buffer.trim()) consumeLine(buffer, state);
    return state;
  } catch (error) {
    if (error instanceof Error && (error.name === "AbortError" || error.name === "TimeoutError")) {
      throw new HttpError("口语终评超时，请重试。", 504);
    }
    throw new HttpError("读取口语终评结果失败，请重试。", 502);
  } finally {
    reader.releaseLock();
  }
}

function failureDetails(error: unknown): Record<string, string> {
  if (!(error instanceof Error)) return { error: String(error) };
  const cause = (error as Error & { cause?: unknown }).cause;
  const code = cause && typeof cause === "object" && "code" in cause && typeof cause.code === "string" ? cause.code : undefined;
  return { name: error.name, ...(code ? { causeCode: code } : {}) };
}

export interface SpeakingPracticeAssessment {
  feedback: SpeakingFeedback;
  model: string;
  usage: MeasuredUsage;
  requestId: string;
  durationMs: number;
}

async function requestOmniStream(
  content: string | Array<{ type: "text"; text: string } | { type: "input_audio"; input_audio: { data: string; format: string } }>,
  logTag: string,
): Promise<{ text: string; usage: MeasuredUsage; model: string; region: string; reasoningEffort: string; durationMs: number }> {
  const configurationError = speakingConfigurationError();
  if (configurationError) throw new HttpError(configurationError, 503);
  const model = assessmentModel();
  const region = speakingRegion();
  const reasoningEffort = assessmentReasoningEffort();
  const startedAt = Date.now();
  let response: Response;
  try {
    response = await fetch(speakingCompletionsUrl(), {
      method: "POST",
      headers: { Authorization: `Bearer ${speakingApiKey()}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model,
        stream: true,
        stream_options: { include_usage: true },
        modalities: ["text"],
        reasoning_effort: reasoningEffort,
        messages: [{ role: "user", content }],
      }),
      redirect: "error",
      signal: AbortSignal.timeout(assessmentTimeoutMs),
    });
  } catch (error) {
    const details = failureDetails(error);
    console.error(`[${logTag}] request failed`, { model, region, ...details });
    if (details.name === "TimeoutError" || details.name === "AbortError") {
      throw new HttpError("口语终评超时，请重试。", 504);
    }
    throw new HttpError("连接百炼终评服务失败，请重试。", 502);
  }

  if (response.status === 401 || response.status === 403) {
    console.error(`[${logTag}] provider auth failed`, { model, region, status: response.status });
    throw new HttpError("百炼鉴权失败，请核对业务空间、地域、密钥和模型权限。", 502);
  }
  if (response.status === 429) {
    console.error(`[${logTag}] provider rate limited`, { model, region, status: response.status });
    throw new HttpError("百炼评分服务繁忙，请稍后再试。", 429);
  }
  if (!response.ok) {
    console.error(`[${logTag}] provider rejected request`, { model, region, status: response.status });
    throw new HttpError("百炼评分服务暂时不可用，请稍后重试。", 502);
  }

  const streamed = await streamContent(response);
  return {
    text: streamed.text,
    usage: omniAssessmentUsage(streamed.usage, model, region),
    model,
    region,
    reasoningEffort,
    durationMs: Date.now() - startedAt,
  };
}

/**
 * Generates a fallback practice review from confirmed learner transcripts
 * or a multipart audio+transcript upload using the non-realtime Omni endpoint.
 */
export async function assessSpeakingPractice(
  req: IncomingMessage,
  locale: "zh" | "en",
  loadAdviceContext: (topic: string) => Promise<string>,
): Promise<SpeakingPracticeAssessment> {
  const header = req.headers["content-type"];
  const contentType = Array.isArray(header) ? header[0] : header ?? "";
  if (contentType.toLowerCase().startsWith("multipart/form-data")) {
    const form = await readForm(req);
    const rawManifest = form.get("manifest");
    if (typeof rawManifest !== "string" || rawManifest.length > 100_000) throw new HttpError("口语复盘清单无效。", 400);
    let parsed: unknown;
    try { parsed = JSON.parse(rawManifest); }
    catch { throw new HttpError("口语复盘清单不是有效 JSON。", 400); }
    return assessSpeakingPracticePayload(parsed, locale, loadAdviceContext, form);
  }
  const body = await readBody(req);
  let parsed: unknown;
  try { parsed = JSON.parse(body.toString("utf8")); }
  catch { throw new HttpError("口语复盘请求不是有效 JSON。", 400); }
  return assessSpeakingPracticePayload(parsed, locale, loadAdviceContext);
}

export async function assessSpeakingPracticePayload(
  body: unknown,
  locale: "zh" | "en",
  loadAdviceContext: string | ((topic: string) => Promise<string>) = "",
  form?: FormData,
): Promise<SpeakingPracticeAssessment> {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new HttpError("口语复盘请求无效。", 400);
  const input = body as Record<string, unknown>;
  const part = input.part;
  if (part !== 1 && part !== 2 && part !== 3) throw new HttpError("口语练习 Part 无效。", 400);
  const topic = typeof input.topic === "string" ? input.topic.trim().slice(0, 500) : "";
  const task = typeof input.task === "string" ? input.task.trim().slice(0, 4000) : "";
  if (!task) throw new HttpError("缺少口语题目。", 400);
  const questions = Array.isArray(input.questions)
    ? input.questions.filter((item): item is string => typeof item === "string" && Boolean(item.trim())).slice(0, 30)
    : [];

  type NormalizedAnswer = { sampleId: string; transcript?: string; question?: string; audio: boolean };
  const answers: NormalizedAnswer[] = [];
  if (Array.isArray(input.answers)) {
    for (const [index, item] of input.answers.slice(0, 30).entries()) {
      if (typeof item === "string") {
        if (item.trim()) answers.push({ sampleId: `P${part}-${answers.length + 1}`, transcript: item.trim(), audio: false });
      } else if (item && typeof item === "object" && !Array.isArray(item)) {
        const entry = item as Record<string, unknown>;
        const sampleId = typeof entry.sampleId === "string" && /^P[123]-\d{1,2}$/.test(entry.sampleId)
          ? entry.sampleId
          : `P${part}-${index + 1}`;
        const transcript = typeof entry.transcript === "string" && entry.transcript.trim() ? entry.transcript.trim() : undefined;
        const question = typeof entry.question === "string" && entry.question.trim() ? entry.question.trim() : undefined;
        const audio = entry.audio === true && Boolean(form);
        if (transcript || audio) answers.push({ sampleId, transcript, question, audio });
      }
    }
  }
  if (!answers.length) throw new HttpError("缺少可评分的作答内容。", 400);

  const audioMap = new Map<string, Buffer>();
  if (form) {
    for (const answer of answers) {
      if (!answer.audio) continue;
      const value = form.get(answer.sampleId);
      if (value === null || typeof value === "string") throw new HttpError(`缺少作答 ${answer.sampleId} 的音频。`, 400);
      if (value.size === 0 || value.size > maxTurnAudioBytes) throw new HttpError(`作答 ${answer.sampleId} 的音频大小无效。`, 400);
      const bytes = Buffer.from(await value.arrayBuffer());
      if (!isMp3(bytes)) throw new HttpError(`作答 ${answer.sampleId} 不是有效的 MP3 音频。`, 400);
      audioMap.set(answer.sampleId, bytes);
    }
  }

  const adviceContext = typeof loadAdviceContext === "function" ? await loadAdviceContext(topic) : loadAdviceContext;
  const review = speakingReviewRequest(locale, "practice", [{
    part: part as SpeakingPart,
    task,
    questions,
    answers: answers.map(answer => ({
      itemId: answer.sampleId,
      transcript: answer.transcript,
      audioCommitted: audioMap.has(answer.sampleId),
    })),
  }], adviceContext);

  const content: Array<{ type: "text"; text: string } | { type: "input_audio"; input_audio: { data: string; format: string } }> = [
    { type: "text", text: review.instructions },
  ];
  for (const answer of answers) {
    const audioBytes = audioMap.get(answer.sampleId);
    if (!audioBytes) continue;
    content.push({
      type: "text",
      text: `\n[${answer.sampleId}]${answer.question ? ` Examiner question: ${JSON.stringify(answer.question)}` : ""} Candidate transcript: ${JSON.stringify(answer.transcript ?? "")}\n`,
    });
    content.push({
      type: "input_audio",
      input_audio: { data: `data:audio/mp3;base64,${audioBytes.toString("base64")}`, format: "mp3" },
    });
  }

  const requestId = randomUUID();
  const completion = await requestOmniStream(content.length > 1 ? content : review.instructions, "speaking:review");
  const feedback = review.parse(completion.text);
  if (!feedback) throw new HttpError("评分服务未返回可用的复盘结果。", 502);
  return {
    feedback,
    model: completion.model,
    usage: completion.usage,
    requestId,
    durationMs: completion.durationMs,
  };
}

/**
 * Reads a bounded multipart upload of per-turn MP3 recordings, asks the
 * non-realtime Omni model to assess the whole test, and returns validated output.
 */
export async function assessSpeakingMock(req: IncomingMessage, locale: "zh" | "en"): Promise<SpeakingAssessment> {
  const form = await readForm(req);
  const rawManifest = form.get("manifest");
  if (typeof rawManifest !== "string" || rawManifest.length > 200_000) throw new HttpError("口语终评清单无效。", 400);
  let parsed: unknown;
  try { parsed = JSON.parse(rawManifest); }
  catch { throw new HttpError("口语终评清单不是有效 JSON。", 400); }
  const manifest = parseMockAssessmentManifest(parsed);
  if (!manifest) throw new HttpError("口语终评清单无效。", 400);
  const audio = await manifestAudio(manifest, form);

  const requestIdValue = form.get("requestId");
  const requestId = typeof requestIdValue === "string" && /^[a-f0-9-]{36}$/i.test(requestIdValue)
    ? requestIdValue.toLowerCase()
    : randomUUID();

  const review = speakingMockAssessmentRequest(locale, manifest);
  if (!review.hasAudio) throw new HttpError("评分需要至少一段作答原声。", 400);
  const content = review.content.map(block => block.type === "text"
    ? { type: "text" as const, text: block.text }
    : {
        type: "input_audio" as const,
        input_audio: {
          data: `data:audio/mp3;base64,${audio.get(block.sampleId)!.toString("base64")}`,
          format: "mp3",
        },
      });

  const completion = await requestOmniStream(content, "speaking:assessment");
  const result = review.parse(completion.text);
  console.info("[speaking:assessment]", JSON.stringify({
    model: completion.model,
    region: completion.region,
    reasoningEffort: completion.reasoningEffort,
    durationMs: completion.durationMs,
    audioBytes: [...audio.values()].reduce((sum, value) => sum + value.length, 0),
    parts: manifest.parts.map(part => ({
      part: part.part, turns: part.answers.length,
      audioTurns: part.answers.filter(answer => answer.audio).length,
      durationMs: part.answers.reduce((sum, answer) => sum + answer.durationMs, 0),
    })),
    missingAudioParts: result?.missingAudioParts ?? null,
    usage: completion.usage.input === null ? null : { input: completion.usage.input, output: completion.usage.output, inputAudio: completion.usage.inputAudio },
    outcome: result ? "ok" : "invalid",
  }));
  if (!result) throw new HttpError("评分服务未返回可用的终评结果。", 502);
  return { result, model: completion.model, usage: completion.usage, requestId, durationMs: completion.durationMs };
}
