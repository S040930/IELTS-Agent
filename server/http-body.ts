import type { IncomingMessage } from "node:http";
import { HttpError } from "./http-error.js";

export interface ReadBodyOptions {
  tooLarge?: string;
  /** `null` accepts an empty body; a string raises 400 with that message. */
  empty?: string | null;
}

/** Reads a request body with a hard byte limit and an English-translatable 413. */
export async function readBody(
  req: IncomingMessage,
  maxBytes: number,
  options: ReadBodyOptions = {},
): Promise<Buffer> {
  const tooLarge = options.tooLarge ?? "提交的内容过大，请缩小文件后重试。";
  const declared = Number(req.headers["content-length"] ?? 0);
  if (Number.isFinite(declared) && declared > maxBytes) throw new HttpError(tooLarge, 413);
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const data of req) {
    const chunk = Buffer.isBuffer(data) ? data : Buffer.from(data);
    size += chunk.byteLength;
    if (size > maxBytes) throw new HttpError(tooLarge, 413);
    chunks.push(chunk);
  }
  const empty = options.empty === undefined ? "请求内容为空。" : options.empty;
  if (size === 0 && empty !== null) throw new HttpError(empty, 400);
  return Buffer.concat(chunks);
}

export interface ReadMultipartOptions {
  tooLarge?: string;
  empty?: string;
  notMultipart?: string;
  malformed?: string;
}

/** Reads a bounded multipart body through Node's native FormData parser. */
export async function readMultipart(
  req: IncomingMessage,
  maxBytes: number,
  options: ReadMultipartOptions = {},
): Promise<FormData> {
  const header = req.headers["content-type"];
  const contentType = Array.isArray(header) ? header[0] : header;
  if (!contentType || !contentType.toLowerCase().startsWith("multipart/form-data")) {
    throw new HttpError(options.notMultipart ?? "上传需要 multipart 表单。", 415);
  }
  const body = await readBody(req, maxBytes, {
    tooLarge: options.tooLarge,
    empty: options.empty ?? "上传请求为空。",
  });
  try {
    return await new Request("http://localhost", {
      method: "POST",
      headers: { "content-type": contentType },
      body: new Uint8Array(body),
    }).formData();
  } catch {
    throw new HttpError(options.malformed ?? "上传表单无法解析。", 400);
  }
}
