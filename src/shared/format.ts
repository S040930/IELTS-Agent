/** Rounds a part-to-whole ratio to a whole percentage; a zero total is 0%. */
export const percent = (value: number, total: number) => total ? Math.round(value / total * 100) : 0;

const taipeiDate = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Taipei", year: "numeric", month: "2-digit", day: "2-digit",
});

export const taipeiToday = (now: Date = new Date()): string => taipeiDate.format(now);

/** Adds calendar days to the Taipei day of the given instant. */
export function taipeiDateAfter(from: Date | string, days: number): string {
  const day = taipeiToday(typeof from === "string" ? new Date(from) : from);
  const next = new Date(`${day}T12:00:00+08:00`);
  next.setDate(next.getDate() + days);
  return next.toISOString().slice(0, 10);
}
