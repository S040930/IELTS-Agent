import type { IncomingMessage, ServerResponse } from "node:http";
import { readBody } from "./http-body.js";
import { HttpError } from "./http-error.js";

export function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff", "x-server-time": String(Date.now()) });
  res.end(JSON.stringify(payload));
}

export async function readJson(req: IncomingMessage, maxBytes = 1_500_000): Promise<Record<string, unknown>> {
  const body = await readBody(req, maxBytes, { empty: null });
  try {
    const parsed: unknown = JSON.parse(body.toString("utf8") || "{}");
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error();
    return parsed as Record<string, unknown>;
  } catch { throw new HttpError("请求内容不是有效 JSON。"); }
}
