import type { SpeakingTopicBank } from "../../src/shared/speaking.js";
import { cueCards } from "./speaking-cards.js";
import { part1 } from "./speaking-part1.js";

export const speakingBank: SpeakingTopicBank = {
  version: "2026-09",
  season: { en: "September–December 2026", zh: "2026 年 9–12 月" },
  part1,
  cards: cueCards,
};
