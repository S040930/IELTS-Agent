export type SpeakingPart = 1 | 2 | 3;

export type SpeakingTopicTitle = Readonly<{ zh: string; en: string }>;
export type SpeakingQuestionSet = readonly [string, string, string, string];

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
  readonly discussion: SpeakingQuestionSet;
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

export interface SpeakingMockRecord extends SpeakingMockSummary {
  sections: SpeakingMockSections;
  feedback: SpeakingFeedback | null;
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

export function parseSpeakingRecord(value: unknown): SpeakingSessionRecord | null {
  if (!object(value) || typeof value.id !== "string" || !/^[a-f0-9-]{36}$/i.test(value.id) ||
      !shortText(value.topic, 150) || !value.topic.trim() || !shortText(value.endedAt, 30) ||
      !Number.isFinite(Date.parse(value.endedAt))) return null;
  const feedback = parseFeedback(value.feedback);
  if (value.feedback !== null && !feedback) return null;
  const summary = { id: value.id, topic: value.topic, endedAt: new Date(value.endedAt).toISOString(), feedback };
  if (value.part === 0 && object(value.sections)) {
    const first = parseSection(value.sections[1]), second = parseSection(value.sections[2]), third = parseSection(value.sections[3]);
    if (!first || !second || !third) return null;
    return { ...summary, part: 0, sections: { 1: first, 2: second, 3: third } };
  }
  if (value.part !== 1 && value.part !== 2 && value.part !== 3) return null;
  const lines = parseLines(value.lines);
  return lines && { ...summary, part: value.part, lines };
}
