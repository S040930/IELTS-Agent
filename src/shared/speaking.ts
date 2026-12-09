import { uuidPattern } from "./validation.js";

export type SpeakingPart = 1 | 2 | 3;

export type SpeakingTopicTitle = Readonly<{ zh: string; en: string }>;
export type SpeakingQuestionSet = readonly [string, string, string, string];
// Six general discussion questions in two thematic groups of three: the first group
// explores concrete everyday angles of the topic; the second widens to broader
// comparative, institutional, or societal issues.
export type SpeakingDiscussionSet = readonly [string, string, string, string, string, string];

export interface SpeakingQuestionGroup {
  readonly id: string;
  readonly title: SpeakingTopicTitle;
  readonly questions: SpeakingQuestionSet;
}

export interface SpeakingCueCard {
  readonly id: string;
  readonly title: SpeakingTopicTitle;
  readonly prompt: string;
  readonly cues: SpeakingQuestionSet;
  readonly discussion: SpeakingDiscussionSet;
}

export interface SpeakingTopicBank {
  readonly version: string;
  readonly season: SpeakingTopicTitle;
  readonly part1: readonly SpeakingQuestionGroup[];
  readonly cards: readonly SpeakingCueCard[];
}

export interface SpeakingLine {
  id: string;
  role: "learner" | "examiner";
  text: string;
}

export const criteria = {
  fluency: "流利度与连贯性",
  vocabulary: "词汇",
  grammar: "语法",
  pronunciation: "发音",
} as const;

export interface SpeakingFeedback {
  advice: string;
  quote: string;
  revision: string;
  criteria: Record<keyof typeof criteria, { band: number | null; note: string }>;
}

export interface SpeakingSummary {
  id: string;
  part: SpeakingPart;
  topic: string;
  endedAt: string;
}

export interface SpeakingRecord extends SpeakingSummary {
  lines: SpeakingLine[];
  feedback: SpeakingFeedback | null;
}

export interface SpeakingMockSummary extends Omit<SpeakingSummary, "part"> {
  part: 0;
}

export interface SpeakingMockSection {
  title: SpeakingTopicTitle;
  lines: SpeakingLine[];
}

export type SpeakingMockSections = Record<SpeakingPart, SpeakingMockSection>;

export type SpeakingReviewFailure =
  | "no_answers"
  | "timeout"
  | "disconnected"
  | "invalid"
  | "unavailable"
  | "payload_too_large";

export interface SpeakingPartReview {
  note: string;
  sampleIds: string[];
}

export interface SpeakingMockRecord extends SpeakingMockSummary {
  reviewFailure?: SpeakingReviewFailure;
  partReviews?: Partial<Record<SpeakingPart, SpeakingPartReview>>;
  missingAudioParts?: SpeakingPart[];
  sections: SpeakingMockSections;
  feedback: SpeakingFeedback | null;
}

/** One recorded answer turn sent to the post-exam full-recording assessment. */
export interface MockAssessmentTurnManifest {
  sampleId: string;
  question: string;
  transcript?: string;
  durationMs: number;
  audio: boolean;
  /** Part 2 continuation turns share the group of the original long turn. */
  groupId?: string;
}

export interface MockAssessmentPart {
  part: SpeakingPart;
  task: string;
  questions: string[];
  answers: MockAssessmentTurnManifest[];
}

export interface MockAssessmentManifest {
  parts: MockAssessmentPart[];
}

export interface MockAssessmentResult {
  feedback: SpeakingFeedback;
  partReviews: Partial<Record<SpeakingPart, SpeakingPartReview>>;
  missingAudioParts: SpeakingPart[];
}

export type SpeakingSessionSummary = SpeakingSummary | SpeakingMockSummary;
export type SpeakingSessionRecord = SpeakingRecord | SpeakingMockRecord;

export function speakingBand(feedback: SpeakingFeedback): number | null {
  const bands = Object.values(feedback.criteria).map(rating => rating.band);
  if (bands.some(band => band === null)) return null;
  const average = bands.reduce<number>((sum, band) => sum + (band ?? 0), 0) / bands.length;
  return Math.round(average * 2) / 2;
}

const object = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const shortText = (value: unknown, max: number): value is string =>
  typeof value === "string" && value.length <= max;

export function parseFeedback(value: unknown): SpeakingFeedback | null {
  if (!object(value) || !shortText(value.advice, 2000) || !value.advice.trim() ||
      !shortText(value.quote, 2000) || !shortText(value.revision, 2000) || !object(value.criteria)) return null;
  const ratings = {} as SpeakingFeedback["criteria"];
  for (const key of Object.keys(criteria) as (keyof typeof criteria)[]) {
    const rating = value.criteria[key];
    if (!object(rating) || !shortText(rating.note, 2000) || !rating.note.trim()) return null;
    const band = rating.band;
    if (band !== null && (typeof band !== "number" || band < 0 || band > 9 || !Number.isInteger(band * 2))) return null;
    ratings[key] = { band, note: rating.note };
  }
  return { advice: value.advice, quote: value.quote, revision: value.revision, criteria: ratings };
}

function parseLines(value: unknown): SpeakingLine[] | null {
  if (!Array.isArray(value) || value.length > 500) return null;
  const lines: SpeakingLine[] = [];
  for (const line of value) {
    if (!object(line) || !shortText(line.id, 160) || !shortText(line.text, 16000) ||
        (line.role !== "examiner" && line.role !== "learner")) return null;
    lines.push({ id: line.id, role: line.role, text: line.text });
  }
  return lines;
}

function parseSection(value: unknown): SpeakingMockSection | null {
  if (!object(value) || !object(value.title)) return null;
  const { zh, en } = value.title;
  if (!shortText(zh, 150) || !zh.trim() || !shortText(en, 150) || !en.trim()) return null;
  const lines = parseLines(value.lines);
  return lines && { title: { zh, en }, lines };
}

const reviewFailures = new Set<SpeakingReviewFailure>([
  "no_answers", "timeout", "disconnected", "invalid", "unavailable", "payload_too_large",
]);
export const speakingSampleIdPattern = /^P([123])-(\d{1,2})$/;

function parseSampleIds(value: unknown, part: SpeakingPart): string[] | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > 40) return null;
  const ids: string[] = [];
  for (const id of value) {
    if (!shortText(id, 20)) return null;
    const match = speakingSampleIdPattern.exec(id);
    if (!match || Number(match[1]) !== part || ids.includes(id)) return null;
    ids.push(id);
  }
  return ids;
}

export function parsePartReviews(value: unknown): Partial<Record<SpeakingPart, SpeakingPartReview>> | null {
  if (!object(value)) return null;
  if (Object.keys(value).some(key => key !== "1" && key !== "2" && key !== "3")) return null;
  const reviews: Partial<Record<SpeakingPart, SpeakingPartReview>> = {};
  for (const part of [1, 2, 3] as const) {
    if (value[part] === undefined) continue;
    const review = value[part];
    if (!object(review) || !shortText(review.note, 2000) || !review.note.trim()) return null;
    const sampleIds = parseSampleIds(review.sampleIds, part);
    if (!sampleIds) return null;
    reviews[part] = { note: review.note, sampleIds };
  }
  return reviews;
}

function parseMissingAudioParts(value: unknown): SpeakingPart[] | null {
  if (!Array.isArray(value) || value.length > 3) return null;
  const parts: SpeakingPart[] = [];
  for (const item of value) {
    if (item !== 1 && item !== 2 && item !== 3) return null;
    if (!parts.includes(item)) parts.push(item);
  }
  return parts.sort();
}

export function parseMockAssessmentManifest(value: unknown): MockAssessmentManifest | null {
  if (!object(value) || !Array.isArray(value.parts) || value.parts.length === 0 || value.parts.length > 3) return null;
  const parts: MockAssessmentPart[] = [];
  const seenParts = new Set<number>();
  const seenSamples = new Set<string>();
  let turns = 0;
  let totalDuration = 0;
  for (const candidate of value.parts) {
    if (!object(candidate) || (candidate.part !== 1 && candidate.part !== 2 && candidate.part !== 3) || seenParts.has(candidate.part)) return null;
    const part = candidate.part;
    seenParts.add(part);
    if (!shortText(candidate.task, 4000)) return null;
    if (!Array.isArray(candidate.questions) || candidate.questions.length > 40) return null;
    const questions: string[] = [];
    for (const question of candidate.questions) {
      if (!shortText(question, 2000)) return null;
      questions.push(question);
    }
    if (!Array.isArray(candidate.answers) || candidate.answers.length > 40) return null;
    const answers: MockAssessmentTurnManifest[] = [];
    for (const answer of candidate.answers) {
      if (!object(answer) || !shortText(answer.sampleId, 20)) return null;
      const match = speakingSampleIdPattern.exec(answer.sampleId);
      if (!match || Number(match[1]) !== part || seenSamples.has(answer.sampleId)) return null;
      if (!shortText(answer.question, 2000)) return null;
      if (answer.transcript !== undefined && !shortText(answer.transcript, 16_000)) return null;
      if (answer.groupId !== undefined && !shortText(answer.groupId, 64)) return null;
      if (typeof answer.durationMs !== "number" || !Number.isFinite(answer.durationMs) || answer.durationMs < 0 || answer.durationMs > 300_000) return null;
      if (typeof answer.audio !== "boolean") return null;
      seenSamples.add(answer.sampleId);
      turns += 1;
      totalDuration += answer.durationMs;
      answers.push({
        sampleId: answer.sampleId, question: answer.question,
        ...(typeof answer.transcript === "string" && answer.transcript.trim() ? { transcript: answer.transcript } : {}),
        ...(typeof answer.groupId === "string" && answer.groupId ? { groupId: answer.groupId } : {}),
        durationMs: answer.durationMs, audio: answer.audio,
      });
    }
    parts.push({ part, task: candidate.task, questions, answers });
  }
  if (turns === 0 || turns > 40 || totalDuration > 20 * 60_000) return null;
  return { parts };
}

export function parseMockAssessmentResult(value: unknown): MockAssessmentResult | null {
  if (!object(value)) return null;
  const feedback = parseFeedback(value.feedback);
  if (!feedback || value.partReviews === undefined || value.missingAudioParts === undefined) return null;
  const partReviews = parsePartReviews(value.partReviews);
  const missingAudioParts = parseMissingAudioParts(value.missingAudioParts);
  return partReviews && missingAudioParts ? { feedback, partReviews, missingAudioParts } : null;
}

export function parseSpeakingRecord(value: unknown): SpeakingSessionRecord | null {
  if (!object(value) || typeof value.id !== "string" || !uuidPattern.test(value.id) ||
      !shortText(value.topic, 150) || !value.topic.trim() || !shortText(value.endedAt, 30) ||
      !Number.isFinite(Date.parse(value.endedAt))) return null;
  const feedback = parseFeedback(value.feedback);
  if (value.feedback !== null && !feedback) return null;
  const summary = { id: value.id, topic: value.topic, endedAt: new Date(value.endedAt).toISOString(), feedback };
  if (value.part === 0 && object(value.sections)) {
    const first = parseSection(value.sections[1]), second = parseSection(value.sections[2]), third = parseSection(value.sections[3]);
    if (!first || !second || !third) return null;
    const failure = value.reviewFailure;
    if (failure !== undefined && !reviewFailures.has(failure as SpeakingReviewFailure)) return null;
    const partReviews = value.partReviews === undefined ? undefined : parsePartReviews(value.partReviews);
    if (value.partReviews !== undefined && !partReviews) return null;
    const missingAudioParts = value.missingAudioParts === undefined ? undefined : parseMissingAudioParts(value.missingAudioParts);
    if (value.missingAudioParts !== undefined && !missingAudioParts) return null;
    return {
      ...summary, part: 0,
      ...(failure ? { reviewFailure: failure as SpeakingReviewFailure } : {}),
      ...(partReviews ? { partReviews } : {}),
      ...(missingAudioParts ? { missingAudioParts } : {}),
      sections: { 1: first, 2: second, 3: third },
    };
  }
  if (value.part !== 1 && value.part !== 2 && value.part !== 3) return null;
  const lines = parseLines(value.lines);
  return lines && { ...summary, part: value.part, lines };
}
