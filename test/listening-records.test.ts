import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Activity, BootstrapData, ListeningAttemptSummary, Question } from "../src/shared/domain.js";
import { LearningStore } from "../server/db.js";
import { PostgresLearningStore } from "../server/postgres-store.js";
import { createApp } from "../server/index.js";

let directory = "";
let store: LearningStore;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "ielts-listening-records-"));
  store = new LearningStore(join(directory, "test.sqlite"));
});

afterEach(async () => {
  if (store.database.isOpen) store.close();
  await rm(directory, { recursive: true, force: true });
});

function makeQuestion(id: string, skillTag: string, correctAnswer = "A"): Question {
  return {
    id,
    prompt: `Question ${id}`,
    kind: "choice",
    options: ["A", "B"],
    skillTags: [skillTag],
    correctAnswer,
    evidence: "Recording evidence.",
    explanation: "Explanation.",
  };
}

function makeListeningActivity(id = "listen-1", part: 1 | 2 | 3 | 4 = 2): Activity {
  return {
    id,
    pluginId: "listening",
    title: `P${part} Harbour Museum Guide`,
    description: "Details",
    minutes: 10,
    difficulty: 2,
    part,
    audioUrl: "/media/sample.wav",
    transcript: "Welcome to Harbour Museum.",
    sample: false,
    questions: [
      makeQuestion(`${id}-q1`, "listening.detail"),
      makeQuestion(`${id}-q2`, "listening.locating"),
    ],
  };
}

function makeReadingActivity(id = "read-1"): Activity {
  return {
    id,
    pluginId: "reading",
    title: "Passage 1 Urban Trees",
    description: "Reading",
    minutes: 15,
    difficulty: 1,
    part: 1,
    passage: { title: "Urban Trees", text: "Trees cool cities." },
    sample: false,
    questions: [makeQuestion(`${id}-q1`, "reading.locating")],
  };
}

function makeDispatcher(app: Awaited<ReturnType<typeof createApp>>) {
  return async (method: string, path: string, payload?: unknown, headers: Record<string, string> = {}) => {
    let status = 200;
    let bodyText = "";
    let headersSent = false;
    const raw = payload === undefined ? "" : JSON.stringify(payload);
    const req = {
      url: path,
      method,
      headers: { host: "127.0.0.1", "content-type": "application/json", ...headers },
      async *[Symbol.asyncIterator]() {
        if (raw) yield Buffer.from(raw);
      },
    } as unknown as IncomingMessage;
    const res = {
      get headersSent() { return headersSent; },
      writeHead(code: number) { status = code; headersSent = true; return res; },
      end(value?: string) { bodyText = String(value ?? ""); },
    } as unknown as ServerResponse;
    try {
      await app.handle(req, res);
    } catch (error) {
      status = Number((error as { status?: number }).status ?? 500);
      bodyText = JSON.stringify({ error: error instanceof Error ? error.message : "error" });
    }
    return { status, body: JSON.parse(bodyText || "{}") as Record<string, unknown> };
  };
}

describe("listening records & deletion", () => {
  it("lists only submitted listening records with enriched metadata and deletes cleanly", async () => {
    const listening = makeListeningActivity();
    const reading = makeReadingActivity();
    const app = await createApp({ store, activities: [listening, reading], deferStartupPlanning: true });
    try {
      const dispatch = makeDispatcher(app);

      // Submit a listening practice with 1 wrong answer, 1 hint, and per-question times
      const startedListen = await dispatch("POST", "/api/attempts", { activityId: listening.id, mode: "practice" });
      assert.equal(startedListen.status, 201);
      const attemptId = (startedListen.body.draft as { attemptId: string }).attemptId;
      await dispatch("POST", `/api/attempts/${attemptId}/hint`, { questionId: "listen-1-q1" });
      const submittedListen = await dispatch("POST", `/api/attempts/${attemptId}/submit`, {
        answers: { "listen-1-q1": "A", "listen-1-q2": "B" },
        questionTimeSeconds: { "listen-1-q1": 18, "listen-1-q2": 24 },
      });
      assert.equal(submittedListen.status, 200);

      // Confirm an error cause and persist a coach turn tied to this attempt
      const caused = await dispatch("POST", `/api/attempts/${attemptId}/cause`, {
        questionId: "listen-1-q2",
        skillTag: "listening.locating",
        cause: "没定位到关键信息",
      });
      assert.equal(caused.status, 200);
      store.saveCoachTurn(`coach-${attemptId}`, "11111111-1111-4111-8111-111111111111", "listen-1-q2", "Why?", "Because B is wrong.");

      // Also start an unsubmitted listening draft and submit a reading attempt (neither should appear in listening records)
      const draftOnly = await dispatch("POST", "/api/attempts", { activityId: listening.id, mode: "practice" });
      assert.equal(draftOnly.status, 201);
      const startedRead = await dispatch("POST", "/api/attempts", { activityId: reading.id, mode: "practice" });
      const readId = (startedRead.body.draft as { attemptId: string }).attemptId;
      await dispatch("POST", `/api/attempts/${readId}/submit`, { answers: { "read-1-q1": "B" } });

      // List listening records
      const listRes = await dispatch("GET", "/api/listening/records");
      assert.equal(listRes.status, 200);
      const records = listRes.body.records as ListeningAttemptSummary[];
      assert.equal(records.length, 1);
      assert.equal(records[0]!.attemptId, attemptId);
      assert.equal(records[0]!.activityTitle, listening.title);
      assert.equal(records[0]!.part, 2);
      assert.equal(records[0]!.difficulty, 2);
      assert.equal(records[0]!.score, 1);
      assert.equal(records[0]!.total, 2);
      assert.equal(records[0]!.hintedCount, 1);
      assert.equal(records[0]!.durationSeconds, 42);

      // Before deletion: listening evidence & review queue contain listen-1-q1 / listen-1-q2
      assert.equal(store.reviews("9999-12-31").length, 3); // listen-1-q1 (hinted), listen-1-q2 (wrong), read-1-q1 (wrong)
      assert.ok(store.evidence().some((item) => item.pluginId === "listening"));
      assert.equal(store.coachHistory(`coach-${attemptId}`).length, 2);

      // Delete the listening attempt via API
      const deleteRes = await dispatch("DELETE", `/api/attempts/${attemptId}`);
      assert.equal(deleteRes.status, 200);
      const boot = deleteRes.body as unknown as BootstrapData;
      assert.ok(!boot.attempts.some((item) => item.attemptId === attemptId));
      assert.ok(boot.attempts.some((item) => item.attemptId === readId));
      assert.equal(boot.evidence.some((item) => item.pluginId === "listening"), false);
      assert.deepEqual(store.reviews("9999-12-31").map((item) => item.questionId), ["read-1-q1"]);
      assert.equal(store.coachHistory(`coach-${attemptId}`).length, 0);

      // Listing listening records is now empty
      const afterList = await dispatch("GET", "/api/listening/records");
      assert.equal((afterList.body.records as ListeningAttemptSummary[]).length, 0);

      // Resuming or deleting again returns 404
      const resumeDeleted = await dispatch("GET", `/api/attempts/${attemptId}`);
      assert.equal(resumeDeleted.status, 404);
      const deleteMissing = await dispatch("DELETE", `/api/attempts/${attemptId}`);
      assert.equal(deleteMissing.status, 404);
    } finally {
      await app.close();
    }
  });

  it("rebuilds review schedule from earlier attempts when a later attempt is deleted", async () => {
    const listening = makeListeningActivity();
    const firstDraft = store.startAttempt(listening.id, "practice");
    const firstResult = store.submitDraft(firstDraft, listening, [
      { questionId: "listen-1-q1", correct: false, independent: true, selected: "B", correctAnswer: "A", evidence: "e", explanation: "x", skillTags: ["listening.detail"], materialId: listening.id },
      { questionId: "listen-1-q2", correct: true, independent: true, selected: "A", correctAnswer: "A", evidence: "e", explanation: "x", skillTags: ["listening.locating"], materialId: listening.id },
    ]);

    const secondDraft = store.startAttempt(listening.id, "review", undefined, ["listen-1-q1"], ["listen-1-q1"]);
    const secondResult = store.submitDraft(secondDraft, { ...listening, questions: [listening.questions[0]!] }, [
      { questionId: "listen-1-q1", correct: true, independent: true, selected: "A", correctAnswer: "A", evidence: "e", explanation: "x", skillTags: ["listening.detail"], materialId: listening.id },
    ]);

    let due = store.reviews("9999-12-31").find((item) => item.questionId === "listen-1-q1");
    assert.equal(due?.streak, 1);
    assert.equal(due?.lastResult, "correct");

    const deleted = store.deleteAttempt(secondResult.attemptId);
    assert.equal(deleted?.attemptId, secondResult.attemptId);

    // Review item must revert to the earlier attempt's incorrect state (streak 0)
    due = store.reviews("9999-12-31").find((item) => item.questionId === "listen-1-q1");
    assert.equal(due?.streak, 0);
    assert.equal(due?.lastResult, "incorrect");

    // Deleting the remaining first attempt removes the review item completely
    store.deleteAttempt(firstResult.attemptId);
    assert.equal(store.reviews("9999-12-31").length, 0);
  });

  it("uses parameterized delete and review rebuild queries in PostgresLearningStore", async () => {
    const queries: string[] = [];
    const client = {
      async query(sql: string) {
        queries.push(sql);
        if (sql.includes("SELECT * FROM attempts WHERE user_id=$2 AND id=$1")) {
          return {
            rows: [{
              id: "att-1",
              activity_id: "listen-1",
              plugin_id: "listening",
              mode: "practice",
              answers_json: "{}",
              hinted_json: "[]",
              started_at: "2026-12-01T10:00:00.000Z",
              submitted_at: "2026-12-01T10:05:00.000Z",
              score: 0,
              total: 1,
              responses_json: JSON.stringify([{ questionId: "listen-1-q1", correct: false, independent: true, selected: "B", correctAnswer: "A", evidence: "e", explanation: "x", skillTags: ["listening.detail"], materialId: "listen-1" }]),
              question_time_seconds_json: "{}",
              sample: false,
              exam_timing_json: null,
            }],
            rowCount: 1,
          };
        }
        return { rows: [], rowCount: 0 };
      },
    };
    const pg = new PostgresLearningStore(
      client as unknown as ConstructorParameters<typeof PostgresLearningStore>[0],
      "user-1",
    );
    const removed = await pg.deleteAttempt("att-1");
    assert.equal(removed?.attemptId, "att-1");
    assert.ok(queries.some((sql) => sql.includes("DELETE FROM attempts WHERE user_id=$2 AND id=$1")));
    assert.ok(queries.some((sql) => sql.includes("DELETE FROM causes WHERE user_id=$2 AND attempt_id=$1")));
    assert.ok(queries.some((sql) => sql.includes("DELETE FROM review_schedule WHERE user_id=$1 AND question_id = ANY")));
    assert.ok(queries.some((sql) => sql === "COMMIT"));
  });
});

describe("reading & speaking records & deletion", () => {
  it("lists reading records via /api/reading/records and deletes reading attempts cleanly", async () => {
    const listening = makeListeningActivity();
    const reading = makeReadingActivity();
    const app = await createApp({ store, activities: [listening, reading], deferStartupPlanning: true });
    try {
      const dispatch = makeDispatcher(app);
      const startedListen = await dispatch("POST", "/api/attempts", { activityId: listening.id, mode: "practice" });
      await dispatch("POST", `/api/attempts/${(startedListen.body.draft as { attemptId: string }).attemptId}/submit`, {
        answers: { "listen-1-q1": "A", "listen-1-q2": "A" },
      });

      const startedRead = await dispatch("POST", "/api/attempts", { activityId: reading.id, mode: "practice" });
      const readId = (startedRead.body.draft as { attemptId: string }).attemptId;
      await dispatch("POST", `/api/attempts/${readId}/submit`, {
        answers: { "read-1-q1": "B" },
        questionTimeSeconds: { "read-1-q1": 35 },
      });

      const listRes = await dispatch("GET", "/api/reading/records");
      assert.equal(listRes.status, 200);
      const records = listRes.body.records as ListeningAttemptSummary[];
      assert.equal(records.length, 1);
      assert.equal(records[0]!.attemptId, readId);
      assert.equal(records[0]!.activityTitle, reading.title);
      assert.equal(records[0]!.part, 1);
      assert.equal(records[0]!.score, 0);
      assert.equal(records[0]!.total, 1);
      assert.equal(records[0]!.durationSeconds, 35);
      assert.deepEqual(store.reviews("9999-12-31").map((item) => item.questionId), ["read-1-q1"]);

      const deleteRes = await dispatch("DELETE", `/api/attempts/${readId}`);
      assert.equal(deleteRes.status, 200);
      assert.equal(store.reviews("9999-12-31").length, 0);

      const afterList = await dispatch("GET", "/api/reading/records");
      assert.equal((afterList.body.records as ListeningAttemptSummary[]).length, 0);
      assert.equal((await dispatch("DELETE", `/api/attempts/${readId}`)).status, 404);
    } finally {
      await app.close();
    }
  });

  it("deletes speaking sessions via DELETE /api/speaking/sessions/:id and returns 404 when missing", async () => {
    const app = await createApp({ store, activities: [], deferStartupPlanning: true });
    try {
      const dispatch = makeDispatcher(app);
      const sessionId = "22222222-2222-4222-8222-222222222222";
      const saveRes = await dispatch("POST", "/api/speaking/sessions", {
        id: sessionId,
        part: 1,
        topic: "hometown",
        endedAt: "2026-12-03T00:44:00.000Z",
        lines: [
          { id: "line-1", role: "examiner", text: "Where is your hometown?" },
          { id: "line-2", role: "learner", text: "I come from Hangzhou." },
        ],
        feedback: null,
      });
      assert.equal(saveRes.status, 200);

      const listBefore = await dispatch("GET", "/api/speaking/sessions");
      assert.equal(listBefore.status, 200);
      assert.equal((listBefore.body.sessions as Array<{ id: string }>).length, 1);

      const delRes = await dispatch("DELETE", `/api/speaking/sessions/${sessionId}`);
      assert.equal(delRes.status, 200);
      assert.deepEqual(delRes.body, { ok: true });

      const listAfter = await dispatch("GET", "/api/speaking/sessions");
      assert.equal((listAfter.body.sessions as Array<{ id: string }>).length, 0);
      assert.equal((await dispatch("GET", `/api/speaking/sessions/${sessionId}`)).status, 404);
      assert.equal((await dispatch("DELETE", `/api/speaking/sessions/${sessionId}`)).status, 404);
    } finally {
      await app.close();
    }
  });

  it("uses user-scoped deleteSpeaking query in PostgresLearningStore", async () => {
    const calls: Array<{ sql: string; params: unknown[] }> = [];
    const client = {
      async query(sql: string, params: unknown[] = []) {
        calls.push({ sql, params });
        return { rows: [], rowCount: params[0] === "sess-1" ? 1 : 0 };
      },
    };
    const pg = new PostgresLearningStore(
      client as unknown as ConstructorParameters<typeof PostgresLearningStore>[0],
      "user-1",
    );
    assert.equal(await pg.deleteSpeaking("sess-1"), true);
    assert.equal(await pg.deleteSpeaking("missing"), false);
    assert.equal(calls.length, 2);
    assert.ok(calls[0]!.sql.includes("DELETE FROM speaking_sessions WHERE user_id=$2 AND id=$1"));
    assert.deepEqual(calls[0]!.params, ["sess-1", "user-1"]);
  });
});
