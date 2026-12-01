import { useEffect, useSyncExternalStore, type ReactNode } from "react";
import { en } from "./messages/en.js";
import { zh } from "./messages/zh.js";
import type { Locale, Message, MessageKey, MessageParams } from "./types.js";

export type { Locale, MessageKey, MessageParams } from "./types.js";

export const localeStorageKey = "ielts-locale";

function storedLocale(): Locale {
  try {
    return window.localStorage.getItem(localeStorageKey) === "en" ? "en" : "zh";
  } catch {
    return "zh";
  }
}

let current: Locale = typeof window === "undefined" ? "zh" : storedLocale();
const listeners = new Set<() => void>();

export function getLocale(): Locale {
  return current;
}

export function localeTag(locale: Locale = current): string {
  return locale === "en" ? "en-GB" : "zh-CN";
}

function applyDocumentLocale(locale: Locale): void {
  if (typeof document === "undefined") return;
  document.documentElement.lang = locale === "zh" ? "zh-Hans" : "en";
}

export function setLocale(next: Locale): void {
  if (next === current) return;
  current = next;
  try {
    window.localStorage.setItem(localeStorageKey, next);
  } catch {
    // Storage is optional; the language still applies for this page.
  }
  applyDocumentLocale(next);
  for (const listener of listeners) listener();
}

export function subscribeLocale(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useLocale(): Locale {
  return useSyncExternalStore(subscribeLocale, getLocale, getLocale);
}

/** Raw value for a key in a specific language. Used for reverse mapping stored data. */
export function messageValue(locale: Locale, key: MessageKey): Message {
  return locale === "en" ? en[key] : zh[key];
}

function interpolate(template: string, params: MessageParams): string {
  return template.replace(/\{(\w+)\}/g, (placeholder, name: string) => {
    const value = params[name];
    return value === undefined ? placeholder : String(value);
  });
}

export function translate(key: MessageKey, params: MessageParams = {}): string {
  const value = current === "en" ? en[key] ?? zh[key] : zh[key];
  const template = typeof value === "string"
    ? value
    : Number(params.count) === 1 ? value.one : value.other;
  return interpolate(template, params);
}

/** Stable function reference; it reads the active locale at call time. */
export const t = translate;

export function useI18n(): { locale: Locale; setLocale: typeof setLocale; t: typeof translate } {
  const locale = useLocale();
  return { locale, setLocale, t: translate };
}

if (typeof document !== "undefined") applyDocumentLocale(current);

/**
 * Applies document-level language metadata. UI text itself re-renders through
 * `useI18n()`; no React context is required, so non-React modules can call `t()`.
 */
export function I18nProvider({ children }: { children: ReactNode }) {
  const locale = useLocale();
  useEffect(() => {
    applyDocumentLocale(locale);
    document.title = t("app.title");
    document.querySelector('meta[name="description"]')?.setAttribute("content", t("app.description"));
  }, [locale]);
  return <>{children}</>;
}
