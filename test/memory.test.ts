import { test } from "node:test";
import assert from "node:assert/strict";
import { LearningStore } from "../server/db.js";
import { relevantMemories, type LearningMemory } from "../src/shared/memory.js";
import { planningPayload } from "../server/services/planning-payload.js";
import type { PlanningInput } from "../server/services/ai-planner.js";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const memory: LearningMemory = { id: "preference", scope: "all", content: "先给具体例子", source: "user", sourceId: null, topic: "", updatedAt: new Date().toISOString(), active: true };

test("memory survives reopening, stays scoped to account, and inactive memories are excluded", () => {
  const dir = mkdtempSync(join(tmpdir(), "learning-memory-"));
  const path = join(dir, "test.sqlite");
  let alice = new LearningStore(path, "alice");
  const bob = new LearningStore(path, "bob");
  try {
    alice.saveMemory(memory);
    assert.deepEqual(bob.memories(), []);
    bob.deleteMemory(memory.id);
    assert.equal(alice.memories().length, 1);
    alice.close(); alice = new LearningStore(path, "alice");
    assert.deepEqual(alice.memories(), [memory]);
    alice.saveMemory({ ...memory, active: false });
    assert.deepEqual(relevantMemories(alice.memories(), "speaking"), []);
    alice.deleteMemory(memory.id);
    assert.deepEqual(alice.memories(), []);
  } finally { alice.close(); bob.close(); rmSync(dir, { recursive: true }); }
});

test("speaking retry cannot duplicate, overwrite edited, or resurrect deleted memories", () => {
  const store = new LearningStore(":memory:");
  const rating = { band: null, note: "证据不足" };
  const record = { id: crypto.randomUUID(), part: 1 as const, topic: "家乡", endedAt: new Date().toISOString(),
    lines: [{ id: "a", role: "learner" as const, text: "My hometown is small." }],
    feedback: { advice: "补充一个具体例子", quote: "", revision: "", criteria: { fluency: rating, vocabulary: rating, grammar: rating, pronunciation: rating } } };
  try {
    store.saveSpeaking(record); store.saveSpeaking(record);
    assert.equal(store.memories().length, 1);
    const saved = store.memories()[0];
    store.saveMemory({ ...saved, content: "修改后的建议" });
    store.saveSpeaking(record);
    assert.equal(store.memories()[0].content, "修改后的建议");
    store.deleteMemory(saved.id); store.saveSpeaking(record);
    assert.equal(store.memories().length, 0);
  } finally { store.close(); }
});

test("retrieval prioritizes user preferences and topic and planning payload carries bounded memories", () => {
  const candidates = Array.from({ length: 10 }, (_, i) => ({ ...memory, id: String(i), source: "speaking" as const, content: "建议" + i, scope: "speaking" as const, topic: i === 9 ? "家乡" : "学习" }));
  const selected = relevantMemories([...candidates, memory], "speaking", "家乡");
  assert.equal(selected.length, 6);
  assert.equal(selected[0].id, memory.id);
  assert.equal(selected[1].id, "9");
  assert.deepEqual(relevantMemories(candidates, "reading"), []);
  const payload = planningPayload({ today: "", profile: {}, evidence: [], units: [], currentTasks: [], fixedTasks: [], overdueTasks: [], requiredBaselineSections: [], memories: [memory] } as unknown as PlanningInput);
  assert.equal(payload.memories[0].content, memory.content);
});

test("SQLite enforces capacity while allowing edits and session saves with auto-save disabled or full", () => {
  const store = new LearningStore(":memory:");
  const rating = { band: null, note: "证据不足" };
  const record = { id: crypto.randomUUID(), part: 1 as const, topic: "家乡", endedAt: memory.updatedAt,
    lines: [{ id: "a", role: "learner" as const, text: "A park." }],
    feedback: { advice: "补充细节", quote: "", revision: "", criteria: { fluency: rating, grammar: rating, vocabulary: rating, pronunciation: rating } } };
  try {
    store.setMemoryAutoSave(false);
    store.saveSpeaking(record);
    assert.ok(store.speakingRecord(record.id));
    assert.equal(store.memories().length, 0);
    store.setMemoryAutoSave(true);
    for (let i = 0; i < 100; i++) store.saveMemory({ ...memory, id: String(i) });
    assert.throws(() => store.saveMemory(memory), /100/);
    store.saveMemory({ ...memory, id: "0", content: "updated" });
    const full = { ...record, id: crypto.randomUUID() };
    store.saveSpeaking(full);
    assert.ok(store.speakingRecord(full.id));
    assert.equal(store.memories().length, 100);
  } finally { store.close(); }
});
