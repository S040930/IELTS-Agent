import type { ActivityMode, QuestionResult, Section } from "../../src/shared/domain.js";
import { parseStoredJson } from "../store-json.js";

export interface ReviewAttemptRow {
  activity_id: string;
  plugin_id: Section;
  mode: ActivityMode;
  submitted_at: string;
  responses_json: unknown;
}

export interface ReviewScheduleEntry {
  questionId: string;
  activityId: string;
  pluginId: Section;
  streak: number;
  intervalDays: number;
  dueDate: string;
  lastResult: string;
  lastSeen: string;
}

export function taipeiDateAfter(timestamp: string, days: number): string {
  const day = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Taipei",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(timestamp));
  const next = new Date(`${day}T12:00:00+08:00`);
  next.setDate(next.getDate() + days);
  return next.toISOString().slice(0, 10);
}

/**
 * Recompute review_schedule rows for affected question IDs after deleting an attempt,
 * replaying all remaining attempts in ascending submitted_at order.
 */
export function rebuildReviewScheduleEntries(
  affectedQuestionIds: ReadonlySet<string>,
  remainingAttempts: Iterable<ReviewAttemptRow>,
): ReviewScheduleEntry[] {
  if (!affectedQuestionIds.size) return [];
  const entries = new Map<string, ReviewScheduleEntry>();
  for (const attempt of remainingAttempts) {
    const responses = parseStoredJson<QuestionResult[]>(attempt.responses_json, []);
    for (const response of responses) {
      if (!affectedQuestionIds.has(response.questionId)) continue;
      const prior = entries.get(response.questionId);
      if (!prior && attempt.mode !== "review" && response.correct && response.independent) continue;
      const independentCorrect = response.correct && response.independent;
      const streak = independentCorrect ? (prior?.streak ?? 0) + 1 : 0;
      const intervalDays = independentCorrect ? [1, 3, 7, 14][Math.min(Math.max(streak - 1, 0), 3)]! : 1;
      const lastResult = independentCorrect ? "correct" : response.correct ? "hinted" : "incorrect";
      entries.set(response.questionId, {
        questionId: response.questionId,
        activityId: response.materialId || attempt.activity_id,
        pluginId: attempt.plugin_id,
        streak,
        intervalDays,
        dueDate: taipeiDateAfter(attempt.submitted_at, intervalDays),
        lastResult,
        lastSeen: attempt.submitted_at,
      });
    }
  }
  return [...entries.values()];
}
