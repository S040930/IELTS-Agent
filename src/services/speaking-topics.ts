import { getLocale, messageValue } from "../i18n/index.js";
import type { MessageKey } from "../i18n/types.js";
import type { SpeakingPart, SpeakingTopicBank, SpeakingTopicTitle } from "../shared/speaking.js";
import type { DemoId } from "./speaking-demo.js";

interface SpeakingPrompt {
  prompt: string;
  cues?: readonly string[];
  followUps?: readonly string[];
}

export interface SpeakingDemoTopic extends SpeakingPrompt {
  demo: DemoId;
  titleKey: MessageKey;
}

interface SpeakingBankTopic extends SpeakingPrompt {
  id: string;
  title: SpeakingTopicTitle;
}

export type SpeakingTopic = SpeakingDemoTopic | SpeakingBankTopic;

export const parts: Record<SpeakingPart, { titleKey: MessageKey; topics: SpeakingDemoTopic[] }> = {
  1: { titleKey: "speaking.part1.title", topics: [
    { titleKey: "speaking.topic.hometown", demo: "hometown", prompt: "What do you like about your hometown?" },
    { titleKey: "speaking.topic.studies", demo: "studies", prompt: "What are you studying at the moment?" },
    { titleKey: "speaking.topic.afternoons", demo: "afternoons", prompt: "What do you like doing on a free afternoon?" },
  ] },
  2: { titleKey: "speaking.part2.title", topics: [
    { titleKey: "speaking.topic.quietPlace", demo: "quiet-place", prompt: "Describe a quiet place you like to visit.", cues: ["Where it is", "When you go there", "What you do there", "And explain why you enjoy spending time there."] },
    { titleKey: "speaking.topic.firstTry", demo: "first-try", prompt: "Describe a time you tried something new.", cues: ["What you tried", "Who was with you", "What happened", "And explain how you felt afterwards."] },
    { titleKey: "speaking.topic.gift", demo: "gift", prompt: "Describe a gift that meant a lot to you.", cues: ["What it was", "Who gave it to you", "When you received it", "And explain why it was special."] },
  ] },
  3: { titleKey: "speaking.part3.title", topics: [
    { titleKey: "speaking.topic.publicSpace", demo: "public-space", prompt: "Some cities are turning car parks into public squares. How might this change life for residents?" },
    { titleKey: "speaking.topic.digitalBooks", demo: "digital-books", prompt: "Schools increasingly use digital textbooks. How does technology change the way people learn?" },
    { titleKey: "speaking.topic.festivals", demo: "festivals", prompt: "Some local festivals now attract international visitors. What effect can tourism have on traditions?" },
  ] },
};

export function bankTopics(bank: SpeakingTopicBank, part: SpeakingPart): SpeakingBankTopic[] {
  if (part === 1) {
    return bank.part1.map(({ id, title, questions: [prompt, ...followUps] }) => ({ id, title, prompt, followUps }));
  }
  if (part === 2) return bank.cards.map(({ id, title, prompt, cues }) => ({ id, title, prompt, cues }));
  return bank.cards.map(({ id, title, discussion: [prompt, ...followUps] }) => ({ id, title, prompt, followUps }));
}

export interface SpeakingMockSegment {
  readonly title: SpeakingTopicTitle;
  readonly questions: readonly string[];
}

interface SpeakingMockTopic extends SpeakingBankTopic {
  readonly segments?: readonly SpeakingMockSegment[];
}

export type SpeakingMockPaper = Record<SpeakingPart, SpeakingMockTopic>;

// The real interview opens Part 1 with where the candidate lives, studies or works.
const openingTopics = new Set(["p1-work-study", "p1-home", "p1-hometown"]);

export function drawSpeakingMock(bank: SpeakingTopicBank, random = Math.random): SpeakingMockPaper {
  const pool = [...bank.part1];
  const opening = pool.filter(group => openingTopics.has(group.id));
  const first = opening.length
    ? opening[Math.floor(random() * opening.length)]
    : pool[Math.floor(random() * pool.length)];
  const remaining = pool.filter(group => !openingTopics.has(group.id) && group.id !== "p1-neighbourhood");
  const pick = () => remaining.splice(Math.floor(random() * remaining.length), 1)[0];
  const chosen = [first, pick(), pick()];
  const segments = chosen.map(group => ({ title: group.title, questions: group.questions }));
  const questions = segments.flatMap(segment => segment.questions);
  const cardIndex = Math.floor(random() * bank.cards.length);
  return {
    1: {
      id: chosen.map(group => group.id).join("+"),
      title: { zh: chosen.map(group => group.title.zh).join(" / "), en: chosen.map(group => group.title.en).join(" / ") },
      prompt: questions[0],
      followUps: questions.slice(1),
      segments,
    },
    2: bankTopics(bank, 2)[cardIndex],
    3: bankTopics(bank, 3)[cardIndex],
  };
}

export function speakingTopicTitle(topic: SpeakingTopic, locale = getLocale()): string {
  return "titleKey" in topic ? String(messageValue(locale, topic.titleKey)) : topic.title[locale];
}

export function examinerInstructions(part: SpeakingPart, topic: SpeakingTopic): string {
  const followUps = topic.followUps?.length
    ? `After the learner answers, continue through these questions in order, one per turn:\n${topic.followUps.map((question, index) => `${index + 2}. ${question}`).join("\n")}\nWhen needed, ask one brief follow-up about a detail the learner mentioned before returning to the list. After the list, keep follow-ups on the same topic.`
    : "Ask only one question at a time. Listen to each answer and follow up on a specific detail the learner actually mentioned.";
  const progression = part === 3 && (topic.followUps?.length ?? 0) >= 5
    ? "Questions 1–3 explore concrete everyday angles of the topic; at about two minutes, move on to questions 4–6, which widen to broader comparative, public, or societal issues. Ask no more than two brief follow-ups of your own."
    : "";
  return `Conduct IELTS Speaking Part ${part} in English. Start with this question exactly: ${topic.prompt}
${followUps}
${progression}
${part === 3 ? "Explore reasons, comparisons and implications." : "Use everyday language suitable for this part."}
During the interview give no scores, corrections or sample answers.`;
}
