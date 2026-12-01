import assert from "node:assert/strict";
import type { LearningRepository } from "../../server/store-contract.js";
import { StoreError } from "../../server/store-error.js";
import type { Activity, PlanTask, QuestionResult } from "../../src/shared/domain.js";

export async function verifyAttemptTransitions(store: LearningRepository, otherConnection = store) {
  const activity: Activity = {
    id: "submit-transition", pluginId: "reading", title: "Test passage", description: "Practice",
    sample: false, difficulty: 2, minutes: 5, passage: { title: "Test passage", text: "A short text." },
    questions: [{ id: "submit-question", kind: "choice", prompt: "Choose one.", options: ["A", "B"], correctAnswer: "A", evidence: "The text supports A.", explanation: "The answer is A.", skillTags: ["reading.evidence"] }],
  };
  const task: PlanTask = {
    id: "submit-task", date: await store.today(), activityId: activity.id, pluginId: "reading",
    title: "Test passage", description: "Practice", minutes: 5, reason: "Practice", kind: "review",
    status: "pending", locked: false, questionIds: ["submit-question"],
  };
  await store.savePlan([task], "submission-test");
  const response: QuestionResult = {
    questionId: "submit-question", materialId: activity.id, correct: true, independent: true,
    selected: "A", correctAnswer: "A", evidence: "The text supports A.", explanation: "The answer is A.", skillTags: ["reading.evidence"],
  };

  const abandoned = await store.startAttempt(activity.id, "review", task.id);
  await otherConnection.abandonAttempt(abandoned.attemptId);
  await assert.rejects(async () => store.submitDraft(abandoned, activity, [response]), { name: StoreError.name, status: 409 });
  assert.equal(await store.attempt(abandoned.attemptId), undefined);
  assert.equal((await store.plan())[0]?.status, "pending");
  assert.deepEqual(await store.reviews("9999-12-31"), []);

  const draft = await store.startAttempt(activity.id, "review", task.id);
  const results = await Promise.all([store.submitDraft(draft, activity, [response]), otherConnection.submitDraft(draft, activity, [response])]);
  assert.deepEqual(results.map(({ attemptId, score, submittedAt }) => ({ attemptId, score, submittedAt })),
    Array.from({ length: 2 }, () => ({ attemptId: draft.attemptId, score: 1, submittedAt: results[0]!.submittedAt })));
  await assert.rejects(async () => otherConnection.abandonAttempt(draft.attemptId), { name: StoreError.name, status: 404 });
  assert.equal((await store.attempts()).length, 1);
  assert.equal((await store.plan())[0]?.status, "done");
  assert.equal((await store.reviews("9999-12-31"))[0]?.streak, 1);
  assert.deepEqual(await store.evidence(), []);

  const practice = await store.startAttempt(activity.id, "practice");
  const saved = await store.saveDraft(practice.attemptId, { "submit-question": "A" }, { "submit-question": 42 }, 1);
  await store.submitDraft(saved, activity, [response]);
  await store.saveCause(practice.attemptId, response.questionId, "reading.evidence", "reread");
  const [evidence] = await store.evidence();
  assert.equal(evidence?.total, 1);
  assert.equal(evidence?.recentIndependentCorrect, 1);
  assert.equal(evidence?.recentMedianSeconds, 42);
  assert.equal(evidence?.lifetimeMedianSeconds, 42);
  assert.equal(evidence?.userConfirmedCause, "reread");
}
