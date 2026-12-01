import type { PlanTask, Section } from "../shared/domain.js";
import { getLocale, messageValue, t } from "./index.js";
import type { Locale, MessageKey } from "./types.js";

const sectionKeys: Record<Section, MessageKey> = {
  listening: "section.listening",
  reading: "section.reading",
  vocabulary: "section.vocabulary",
};

const difficultyKeys: Record<1 | 2 | 3, MessageKey> = {
  1: "difficulty.1",
  2: "difficulty.2",
  3: "difficulty.3",
};

const modeKeys: Record<"practice" | "mock" | "review", MessageKey> = {
  mock: "mode.mock",
  review: "mode.review",
  practice: "mode.practice",
};

const kindKeys: Record<PlanTask["kind"], MessageKey> = {
  review: "kind.review",
  diagnostic: "kind.diagnostic",
  practice: "kind.practice",
};

const questionKindKeys: Record<NonNullable<PlanTask["questionKind"]>, MessageKey> = {
  choice: "qkind.choice",
  tfng: "qkind.tfng",
  completion: "qkind.completion",
};

const confidenceKeys: Record<"emerging" | "developing" | "established", MessageKey> = {
  emerging: "profile.confidence.emerging",
  developing: "profile.confidence.developing",
  established: "profile.confidence.established",
};

export const sectionLabel = (section: Section) => t(sectionKeys[section]);
export const difficultyLabel = (level: 1 | 2 | 3) => t(difficultyKeys[level]);
export const modeLabel = (mode: "practice" | "mock" | "review") => t(modeKeys[mode]);
export const kindLabel = (kind: PlanTask["kind"]) => t(kindKeys[kind]);
export const questionKindLabel = (kind: NonNullable<PlanTask["questionKind"]>) => t(questionKindKeys[kind]);
export const confidenceLabel = (value: "emerging" | "developing" | "established") => t(confidenceKeys[value]);

const questionTypeKeys: Record<string, MessageKey> = {
  completion: "qtype.completion",
  "note-completion": "qtype.noteCompletion",
  "table-completion": "qtype.tableCompletion",
  "sentence-completion": "qtype.sentenceCompletion",
  "summary-completion": "qtype.summaryCompletion",
  "flowchart-completion": "qtype.flowchartCompletion",
  "short-answer": "qtype.shortAnswer",
  "multiple-choice": "qtype.multipleChoice",
  "multiple-select": "qtype.multipleSelect",
  matching: "qtype.matching",
  "matching-information": "qtype.matchingInformation",
  "heading-matching": "qtype.headingMatching",
  tfng: "qtype.tfng",
  "true-false-not-given": "qtype.tfng",
  ynng: "qtype.ynng",
  "map-labelling": "qtype.mapLabelling",
  "diagram-labelling": "qtype.diagramLabelling",
  classification: "qtype.classification",
};

const englishSkillLabels: Record<string, string> = {
  "reading.tfng": "True / False / Not Given",
  "reading.paraphrase": "Recognise paraphrase",
  "reading.locating": "Locate relevant information",
  "reading.qualifiers": "Recognise scope and qualifiers",
  "listening.locating": "Locate information in speech",
  "listening.paraphrase": "Hear paraphrases",
  "listening.detail": "Catch specific details",
  "listening.time": "Understand dates and times",
  "listening.location": "Understand places",
  "listening.number": "Understand numbers and quantities",
};

const humanizeTag = (tag: string) => tag.replace(/^[a-z]+\./, "").replace(/[-_]+/g, " ").replace(/\b[a-z]/g, (letter) => letter.toUpperCase());

/** Plugin-provided labels are Chinese; the English UI uses the built-in tag map with a readable fallback. */
export function skillName(labels: Record<string, string>, tag: string): string {
  if (getLocale() === "en") return englishSkillLabels[tag] ?? humanizeTag(tag);
  const suffix = tag.replace(/^[a-z]+\./, "");
  const key = questionTypeKeys[suffix];
  return labels[tag] ?? (key ? t(key) : humanizeTag(tag));
}

const causeKeys = [
  "cause.locating",
  "cause.paraphrase",
  "cause.qualifiers",
  "cause.listeningDetail",
  "cause.time",
  "cause.other",
] as const;

/** Cause values are stored as the canonical Chinese label; display maps either language back to a key. */
const causeKeyByValue = new Map<string, MessageKey>();
for (const key of causeKeys) {
  causeKeyByValue.set(String(messageValue("zh", key)), key);
  causeKeyByValue.set(String(messageValue("en", key)), key);
}

export const causeOptions = causeKeys.map((key) => ({ key, value: String(messageValue("zh", key)) }));
export const causeLabel = (value: string) => {
  const key = causeKeyByValue.get(value);
  return key ? t(key) : value;
};

const topicKeys = [
  "speaking.topic.hometown",
  "speaking.topic.studies",
  "speaking.topic.afternoons",
  "speaking.topic.quietPlace",
  "speaking.topic.firstTry",
  "speaking.topic.gift",
  "speaking.topic.publicSpace",
  "speaking.topic.digitalBooks",
  "speaking.topic.festivals",
] as const;

const topicKeyByValue = new Map<string, MessageKey>();
for (const key of topicKeys) {
  topicKeyByValue.set(String(messageValue("zh", key)), key);
  topicKeyByValue.set(String(messageValue("en", key)), key);
}

/** Saved speaking records store the title in the language active at the time. */
export const topicLabel = (stored: string) => {
  const key = topicKeyByValue.get(stored);
  return key ? t(key) : stored;
};

export const partTitle = (part: 1 | 2 | 3) => t(("speaking.part" + part + ".title") as MessageKey);

/** Activity descriptions are imported content (often Chinese topic + English question types). */
export function descriptionDetails(description: string, segment?: string): string[] {
  const parts = description.split("·").map((detail) => detail.trim()).filter((detail) => detail && detail !== segment);
  if (getLocale() !== "en") return parts;
  return parts.flatMap((detail) => {
    const questionTypes = detail.match(/^题型[:：]\s*(.*)$/);
    if (questionTypes) return [t("library.questionTypes") + questionTypes[1]];
    return /[一-鿿]/.test(detail) ? [] : [detail];
  });
}

/** AI task reasons are generated in Chinese and, when available, English. */
export const taskReason = (task: PlanTask, locale: Locale = getLocale()) =>
  locale === "en" && task.reasonEn ? task.reasonEn : task.reason;
