export function parseStoredJson<T>(value: unknown, fallback: T): T {
  if (typeof value !== "string") return (value as T | null | undefined) ?? fallback;
  try { return JSON.parse(value) as T; } catch { return fallback; }
}
