import assert from "node:assert/strict";
import { test } from "node:test";
import { PostgresLearningStore } from "../server/postgres-store.js";
import type { LearningMemory } from "../src/shared/memory.js";
import type { SpeakingRecord } from "../src/shared/speaking.js";
import { verifyAttemptTransitions } from "./fixtures/store-transitions.js";

// Run against a disposable Postgres database. Install pg in a temporary directory
// and set IELTS_TEST_PG_DRIVER to its ESM entry path when it is not locally installed.
test("real Postgres repository", {
  skip: !process.env.IELTS_TEST_POSTGRES_URL,
}, async (t) => {
  const { Client } = await import(process.env.IELTS_TEST_PG_DRIVER ?? "pg");
  const client = new Client({ connectionString: process.env.IELTS_TEST_POSTGRES_URL });
  const schema = "memory_test_" + crypto.randomUUID().replaceAll("-", "");
  await client.connect();
  await client.query('CREATE SCHEMA "' + schema + '"');
  await client.query('SET search_path TO "' + schema + '"');
  const store = new PostgresLearningStore(client, "alice");
  const bob = new PostgresLearningStore(client, "bob");
  const memory: LearningMemory = { id: "manual", scope: "speaking", source: "user", sourceId: null, topic: "", content: "先给例子", active: true, updatedAt: new Date().toISOString() };
  const rating = { band: null, note: "证据不足" };
  const record: SpeakingRecord = { id: crypto.randomUUID(), part: 1, topic: "家乡", endedAt: memory.updatedAt,
    lines: [{ id: "line", role: "learner", text: "My hometown is small." }],
    feedback: { advice: "补充细节", quote: "", revision: "", criteria: { fluency: rating, grammar: rating, vocabulary: rating, pronunciation: rating } } };
  try {
    await store.initialize();
    await store.initialize();
    await store.saveSpeaking(record);
    assert.equal((await store.memories()).length, 1);
    assert.equal((await bob.memories()).length, 0);
    const saved = (await store.memories())[0];
    await store.saveMemory({ ...saved, content: "edited" });
    await store.saveSpeaking(record);
    assert.equal((await store.memories())[0].content, "edited");
    await store.deleteMemory(saved.id);
    await store.saveSpeaking(record);
    assert.equal((await store.memories()).length, 0);
    await store.setMemoryAutoSave(false);
    const disabled = { ...record, id: crypto.randomUUID() };
    await store.saveSpeaking(disabled);
    assert.ok(await store.speakingRecord(disabled.id));
    assert.equal((await store.memories()).length, 0);
    assert.equal(await bob.memoryAutoSave(), true);
    await store.setMemoryAutoSave(true);
    for (let i = 0; i < 99; i++) await store.saveMemory({ ...memory, id: String(i) });
    const attempts = await Promise.allSettled(Array.from({ length: 8 }, async (_, i) => {
      const connection = new Client({ connectionString: process.env.IELTS_TEST_POSTGRES_URL });
      await connection.connect();
      try {
        await connection.query('SET search_path TO "' + schema + '"');
        await new PostgresLearningStore(connection, "alice").saveMemory({ ...memory, id: "race-" + i });
      } finally { await connection.end(); }
    }));
    assert.equal(attempts.filter(item => item.status === "fulfilled").length, 1);
    assert.equal((await store.memories()).length, 100);
    await store.saveMemory({ ...memory, id: "0", content: "still editable" });
    const full = { ...record, id: crypto.randomUUID() };
    await store.saveSpeaking(full);
    assert.ok(await store.speakingRecord(full.id));
    assert.equal((await store.memories()).length, 100);
    await store.deleteMemory("0");
    await store.saveMemory(memory);
    assert.equal((await store.memories()).length, 100);
    // Any failure writing an automatic memory must roll back the corresponding session.
    await store.deleteMemory(memory.id);
    await client.query("ALTER TABLE learning_memories ADD CONSTRAINT reject_auto CHECK (id NOT LIKE 'speaking-%')");
    const rejected = { ...record, id: crypto.randomUUID() };
    await assert.rejects(store.saveSpeaking(rejected));
    assert.equal(await store.speakingRecord(rejected.id), undefined);

    await t.test("terminal attempt actions and tutor retries across connections", async () => {
      const connection = new Client({ connectionString: process.env.IELTS_TEST_POSTGRES_URL });
      await connection.connect();
      try {
        await connection.query('SET search_path TO "' + schema + '"');
        const second = new PostgresLearningStore(connection, "alice");
        await verifyAttemptTransitions(store, second);
        const requestId = crypto.randomUUID();
        const messages = await Promise.all([store, second].map(repository => repository.saveCoachTurn("coach-test", requestId, "q1", "Question", "Reply")));
        assert.deepEqual(messages[0], messages[1]);
        assert.deepEqual((await store.coachHistory("coach-test")).map(({ role, text }) => [role, text]), [["user", "Question"], ["assistant", "Reply"]]);
        assert.equal(await bob.coachReply("coach-test", requestId), undefined);
      } finally { await connection.end(); }
    });
  } finally {
    await client.query('DROP SCHEMA "' + schema + '" CASCADE');
    await client.end();
  }
});
