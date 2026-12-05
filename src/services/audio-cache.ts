import { t } from "../i18n/index.js";

type AudioMaterial = { audioUrl?: string; audioSections?: Array<{ audioUrl: string }> };
type Entry = { url: string; bytes: number; duration: number; pins: number };
export type AudioProgress = { completed: number; total: number; bytes: number };
export type PreparedAudio = { urls: Map<string, string>; durations: number[]; release: () => void };
const MAX_FILE_BYTES = 64 * 1024 * 1024;
const MAX_CACHE_BYTES = 128 * 1024 * 1024;
const entries = new Map<string, Entry>();
let account: string | undefined;
let generation = 0;

// Keep only media in memory, never keys or answer data. URLs stay stable across
// preparation, practice and result mounts; pinned recordings cannot be evicted.
export function setAudioCacheAccount(id?: string): void {
  if (account === id) return;
  account = id;
  generation++;
  for (const entry of entries.values()) URL.revokeObjectURL(entry.url);
  entries.clear();
}

export function audioSources(activity: AudioMaterial): string[] {
  return activity.audioSections?.length ? activity.audioSections.map(part => part.audioUrl) : activity.audioUrl ? [activity.audioUrl] : [];
}

export function localAudioActivity<T extends AudioMaterial>(activity: T, prepared: PreparedAudio): T {
  const local = (source: string) => {
    const url = prepared.urls.get(source);
    if (!url) throw new Error(t("audio.cacheFailed"));
    return url;
  };
  return { ...activity, ...(activity.audioUrl && { audioUrl: local(activity.audioUrl) }),
    ...(activity.audioSections && { audioSections: activity.audioSections.map(part => ({ ...part, audioUrl: local(part.audioUrl) })) }) };
}

function durationOf(url: string, signal: AbortSignal): Promise<number> {
  return new Promise((resolve, reject) => {
    const audio = new Audio();
    const cleanup = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
      audio.onloadedmetadata = null; audio.ondurationchange = null; audio.onerror = null;
      audio.removeAttribute("src"); audio.load();
    };
    const fail = () => { cleanup(); reject(new Error(t("audio.cacheFailed"))); };
    const abort = () => { cleanup(); reject(new DOMException("Aborted", "AbortError")); };
    const timer = setTimeout(fail, 20_000);
    const ready = () => { if (Number.isFinite(audio.duration) && audio.duration > 0) { const value = audio.duration; cleanup(); resolve(value); } };
    if (signal.aborted) { abort(); return; }
    signal.addEventListener("abort", abort, { once: true });
    audio.preload = "metadata";
    audio.onloadedmetadata = ready; audio.ondurationchange = ready; audio.onerror = fail;
    audio.src = url; audio.load();
  });
}

async function download(source: string, signal: AbortSignal, progress: (bytes: number) => void): Promise<Blob> {
  // Authenticated media must never send our account header to another origin.
  if (!/^\/(?:media|api\/media|assets)\/[\w./-]+$/.test(source) || source.includes("..")) throw new Error(t("audio.cacheFailed"));
  const controller = new AbortController();
  const abort = () => controller.abort();
  const timer = setTimeout(abort, 180_000);
  signal.addEventListener("abort", abort, { once: true });
  if (signal.aborted) abort();
  try {
    const response = await fetch(source, { signal: controller.signal, credentials: "same-origin", redirect: "error",
      headers: account ? { "x-ielts-account": account } : {} });
    if (response.status !== 200 || !response.body) throw new Error(t("audio.cacheFailed"));
    const expected = Number(response.headers.get("content-length")) || 0;
    if (expected > MAX_FILE_BYTES) { await response.body.cancel(); throw new Error(t("audio.tooLarge")); }
    const reader = response.body.getReader();
    const parts: BlobPart[] = [];
    let bytes = 0;
    try {
      while (true) {
        const next = await reader.read();
        if (next.done) break;
        bytes += next.value.byteLength;
        if (bytes > MAX_FILE_BYTES) throw new Error(t("audio.tooLarge"));
        parts.push(next.value as Uint8Array<ArrayBuffer>);
        progress(bytes);
      }
    } finally { await reader.cancel().catch(() => undefined); }
    if (!bytes || (expected && !response.headers.get("content-encoding") && expected !== bytes)) throw new Error(t("audio.cacheFailed"));
    return new Blob(parts, { type: response.headers.get("content-type") ?? "application/octet-stream" });
  } finally { clearTimeout(timer); signal.removeEventListener("abort", abort); }
}

export async function prepareAudio(activity: AudioMaterial, signal: AbortSignal, progress?: (value: AudioProgress) => void): Promise<PreparedAudio> {
  const sources = audioSources(activity);
  const requested = [...new Set([...sources, ...(activity.audioUrl ? [activity.audioUrl] : [])])];
  const pinned = new Map<string, Entry>();
  const startedGeneration = generation;
  let released = false;
  let bytes = 0;
  const release = () => { if (!released) { released = true; for (const entry of pinned.values()) entry.pins--; } };
  const check = () => { if (signal.aborted || generation !== startedGeneration) throw new DOMException("Aborted", "AbortError"); };
  try {
    for (const source of requested) {
      check();
      if (pinned.has(source)) continue;
      let entry = entries.get(source);
      if (!entry) {
        const blob = await download(source, signal, current => progress?.({ completed: pinned.size, total: requested.length, bytes: bytes + current }));
        check();
        const url = URL.createObjectURL(blob);
        let duration: number;
        try { duration = await durationOf(url, signal); check(); }
        catch (error) { URL.revokeObjectURL(url); throw error; }
        // Another consumer may have finished the same recording while we awaited metadata.
        entry = entries.get(source);
        if (entry) URL.revokeObjectURL(url);
        else {
          let size = [...entries.values()].reduce((sum, value) => sum + value.bytes, 0);
          for (const [key, value] of entries) {
            if (size + blob.size <= MAX_CACHE_BYTES) break;
            if (value.pins) continue;
            entries.delete(key); URL.revokeObjectURL(value.url); size -= value.bytes;
          }
          if (size + blob.size > MAX_CACHE_BYTES) { URL.revokeObjectURL(url); throw new Error(t("audio.tooLarge")); }
          entry = { url, duration, bytes: blob.size, pins: 0 };
          entries.set(source, entry);
        }
      }
      entries.delete(source); entries.set(source, entry);
      entry.pins++; pinned.set(source, entry); bytes += entry.bytes;
      progress?.({ completed: pinned.size, total: requested.length, bytes });
    }
    check();
    return { urls: new Map([...pinned].map(([source, entry]) => [source, entry.url])), durations: sources.map(source => pinned.get(source)!.duration), release };
  } catch (error) { release(); throw error; }
}
