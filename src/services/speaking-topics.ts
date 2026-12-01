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
    { titleKey: "speaking.topic.quietPlace", demo: "quiet-place", prompt: "Describe a quiet place you like to visit.", cues: ["Where it is", "When you go there", "What you do there", "Why you enjoy spending time there"] },
    { titleKey: "speaking.topic.firstTry", demo: "first-try", prompt: "Describe a time you tried something new.", cues: ["What you tried", "Who was with you", "What happened", "How you felt afterwards"] },
    { titleKey: "speaking.topic.gift", demo: "gift", prompt: "Describe a gift that meant a lot to you.", cues: ["What it was", "Who gave it to you", "When you received it", "Why it was special"] },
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

export type SpeakingMockPaper = Record<SpeakingPart, SpeakingBankTopic>;

export function drawSpeakingMock(bank: SpeakingTopicBank, random = Math.random): SpeakingMockPaper {
  const groups = bank.part1;
  const firstIndex = Math.floor(random() * groups.length);
  const otherIndex = Math.floor(random() * (groups.length - 1));
  const first = groups[firstIndex];
  const second = groups[otherIndex < firstIndex ? otherIndex : otherIndex + 1];
  const [prompt, ...followUps] = first.questions;
  const cardIndex = Math.floor(random() * bank.cards.length);
  return {
    1: {
      id: first.id + "+" + second.id,
      title: { zh: first.title.zh + " / " + second.title.zh, en: first.title.en + " / " + second.title.en },
      prompt,
      followUps: [...followUps, ...second.questions],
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
  return `Conduct IELTS Speaking Part ${part} in English. Start with this question exactly: ${topic.prompt}
${followUps}
${part === 3 ? "Explore reasons, comparisons and implications." : "Use everyday language suitable for this part."}
During the interview give no scores, corrections or sample answers.`;
}
