import { translateServerMessage, type ServerLocale } from "./i18n.js";
import { StoreError } from "./store-error.js";

export class HttpError extends Error {
  constructor(message: string, readonly status = 400, readonly code?: string) {
    super(message);
    this.name = "HttpError";
  }
}

export interface ErrorResponse {
  status: number;
  body: { error: string; code?: string };
}

function fallbackMessage(status: number): string {
  if (status === 401) return "Please sign in again.";
  if (status === 403) return "This action isn't allowed.";
  if (status === 404) return "Not found.";
  if (status === 409) return "This action conflicts with the current state. Reload and try again.";
  if (status === 413) return "The request is too large.";
  if (status === 429) return "Too many requests. Try again later.";
  return "The request could not be completed. Please try again.";
}

export function errorResponse(error: unknown, locale: ServerLocale = "zh"): ErrorResponse {
  if (error instanceof HttpError || error instanceof StoreError) {
    const message = translateServerMessage(error.message, locale)
      ?? (locale === "zh" ? error.message : fallbackMessage(error.status));
    const code = error instanceof HttpError ? error.code : undefined;
    return { status: error.status, body: { error: message, ...(code ? { code } : {}) } };
  }
  return {
    status: 500,
    body: { error: translateServerMessage("服务暂时不可用，请稍后重试。", locale) ?? fallbackMessage(500) },
  };
}
