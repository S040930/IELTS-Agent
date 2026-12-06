import assert from "node:assert/strict";
import { test } from "node:test";
import { speakingBank } from "../server/content/speaking-bank.js";
import { bankTopics, drawSpeakingMock, examinerInstructions, parts, speakingTopicTitle } from "../src/services/speaking-topics.js";

test("the seasonal bank contains complete, distinct English practice material", () => {
  assert.equal(speakingBank.version, "2026-09");
  assert.equal(speakingBank.part1.length, 59);
  assert.equal(speakingBank.cards.length, 95);

  const seen = new Set(Object.values(parts).flatMap(({ topics }) => topics.map(topic => String(topic.demo))));
  for (const { id, title } of [...speakingBank.part1, ...speakingBank.cards]) {
    assert.match(id, /^(p1|card)-[a-z0-9-]+$/);
    assert.ok(!seen.has(id), `Duplicate topic ID ${id}`);
    seen.add(id);
    assert.match(title.en, /[A-Za-z]/);
    assert.match(title.zh, /\p{Script=Han}/u);
    assert.ok(title.en.length <= 150 && title.zh.length <= 150);
  }

  const english = /^[\p{Script=Latin}\p{Number}\p{Punctuation}\p{Zs}]+$/u;
  const uniqueQuestions = new Set<string>();
  for (const [length, groups] of [
    [4, speakingBank.part1.map(group => group.questions)],
    [6, speakingBank.cards.map(card => card.discussion)],
  ] as const) {
    for (const questions of groups) {
      assert.equal(questions.length, length);
      for (const question of questions) {
        assert.match(question, english);
        assert.match(question, /\?$/);
        assert.ok(!uniqueQuestions.has(question), `Duplicate question: ${question}`);
        uniqueQuestions.add(question);
      }
    }
  }
  for (const card of speakingBank.cards) {
    assert.match(card.prompt, english);
    assert.match(card.prompt, /^(Describe|Talk about|Tell us about|Imagine) /);
    assert.equal(card.cues.length, 4);
    assert.equal(new Set(card.cues).size, 4);
    for (const cue of card.cues) assert.match(cue, english);
    assert.match(card.cues[3], /^And explain .+\.$/);
    for (const cue of card.cues.slice(0, 3)) assert.doesNotMatch(cue, /^And explain /);
    for (const question of card.discussion) {
      assert.doesNotMatch(question, /\b(this person|this athlete|this city|this building|this place|this dish|this item|this book|this film|this video|this course|this programme|this trip|this rule|this law|this goal|this object|this job|this message|this party|this skill|this story|this celebration|this interview|this performance|this activity|this spot|this change|this issue|this decision|this occasion|this conversation|this journey|this river|that place|that meeting|that picture|that trip|that day|that setback|that occasion|that view|the two of you|your friend|your home|when you last|when you saw|when you first|when you were|did you|were you|have you)\b/i);
    }
    assert.ok(!uniqueQuestions.has(card.prompt), `Duplicate prompt: ${card.prompt}`);
    uniqueQuestions.add(card.prompt);
  }
  assert.equal(uniqueQuestions.size, 901);
});

test("each selected topic supplies its own title, card and questions to practice", () => {
  const shortAnswers = bankTopics(speakingBank, 1);
  const longTurns = bankTopics(speakingBank, 2);
  const discussions = bankTopics(speakingBank, 3);
  assert.deepEqual(longTurns.map(topic => topic.id), discussions.map(topic => topic.id));

  for (const [index, card] of speakingBank.cards.entries()) {
    assert.equal(longTurns[index].prompt, card.prompt);
    assert.deepEqual(longTurns[index].cues, card.cues);
    assert.equal(longTurns[index].followUps, undefined);
    assert.equal(discussions[index].cues, undefined);
    assert.deepEqual([discussions[index].prompt, ...discussions[index].followUps!], card.discussion);
  }

  for (const [part, topic, questions] of [
    [1, shortAnswers[7], speakingBank.part1[7].questions],
    [3, discussions[11], speakingBank.cards[11].discussion],
  ] as const) {
    assert.equal(speakingTopicTitle(topic, "en"), topic.title.en);
    assert.equal(speakingTopicTitle(topic, "zh"), topic.title.zh);
    const instructions = examinerInstructions(part, topic);
    assert.ok(instructions.includes(`Start with this question exactly: ${questions[0]}`));
    assert.ok(instructions.includes(questions.slice(1).map((question, index) => `${index + 2}. ${question}`).join("\n")));
  }
});

test("a speaking mock draws three distinct interview topics and keeps the cue card with its discussion", () => {
  const draws = [0, 0, 0, 0.999];
  const mock = drawSpeakingMock(speakingBank, () => draws.shift()!);
  const [first] = speakingBank.part1;
  const second = speakingBank.part1.find(group => group.id === "p1-mornings")!;
  const third = speakingBank.part1.find(group => group.id === "p1-tidiness")!;
  const card = speakingBank.cards.at(-1)!;
  assert.equal(mock[1].id, [first.id, second.id, third.id].join("+"));
  const segments = mock[1].segments!;
  assert.deepEqual(segments.map(segment => segment.title.en), [first.title.en, second.title.en, third.title.en]);
  assert.deepEqual(segments.flatMap(segment => segment.questions), [first, second, third].flatMap(group => group.questions));
  assert.equal(mock[1].prompt, first.questions[0]);
  assert.deepEqual([mock[1].prompt, ...mock[1].followUps!], segments.flatMap(segment => segment.questions));
  assert.equal(mock[2].id, card.id);
  assert.equal(mock[2].prompt, card.prompt);
  assert.deepEqual(mock[2].cues, card.cues);
  assert.equal(mock[3].id, card.id);
  assert.deepEqual([mock[3].prompt, ...mock[3].followUps!], card.discussion);
});
