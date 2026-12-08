import { MEMORY_LIMIT, speakingMemory, type LearningMemory } from "../src/shared/memory.js";
import { initializeAccountAvatars, initializeAccounts, migrateAccountEmails, migrateUsageCosts, type Query } from "./accounts-store.js";
import type { MockAssessmentResult, SpeakingSessionRecord, SpeakingSessionSummary } from "../src/shared/speaking.js";
import { randomUUID } from "node:crypto";
import type { Client } from "@neondatabase/serverless";
import type {
  Activity, ActivityMode, AnswerDraft, AttemptResult, CoachMessage, LearnerProfile, PlanProposal,
  PlanProposalChange, PlanTask, QuestionResult, Section, SkillEvidence,
} from "../src/shared/domain.js";
import type { LearningRepository } from "./store-contract.js";
import { StoreError } from "./store-error.js";
import { planReplacementError } from "../src/shared/plan-rules.js";
import { examDeadline, type ExamTiming } from "../src/shared/domain.js";
import { assertActivity } from "../src/shared/validation.js";
import { coachMessageId } from "../src/shared/coach.js";
import { parseStoredJson as parse } from "./store-json.js";
import { buildSkillEvidence, type EvidenceAttemptRow, type EvidenceCauseRow } from "./services/skill-evidence.js";
import { rebuildReviewScheduleEntries, type ReviewAttemptRow } from "./services/review-rebuild.js";
import type { MeasuredUsage } from "./services/model-usage.js";
import {
  SPEAKING_MOCK_LIMITS,
  type ClaimSpeakingMockResult,
  type ReserveSpeakingMockResult,
  type SpeakingMockBatchEntry,
  type SpeakingMockExamRecord,
  type SpeakingMockExamStatus,
} from "./speaking-mock-types.js";

type Row = Record<string, unknown>;
type QueryClient = Pick<Client, "query">;
const now = () => new Date().toISOString();
const bool = (value: unknown) => value === true || value === 1 || value === "1";

export class PostgresLearningStore implements LearningRepository {
  private async withMemoryLock<T>(action: () => Promise<T>): Promise<T> {
    await this.client.query("BEGIN");
    try {
      await this.client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 1295337002))", [this.userId]);
      const result = await action();
      await this.client.query("COMMIT");
      return result;
    } catch (error) { await this.client.query("ROLLBACK"); throw error; }
  }

  async saveSpeaking(record: SpeakingSessionRecord): Promise<void> {
    await this.withMemoryLock(async () => {
      const inserted = await this.rows(`INSERT INTO speaking_sessions (user_id, id, part, topic, ended_at, record_json)
        VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (user_id,id) DO NOTHING RETURNING id`,
        [this.userId, record.id, record.part, record.topic, record.endedAt, JSON.stringify(record)]);
      const memory = speakingMemory(record);
      if (inserted.length && memory && await this.memoryAutoSave() && await this.memoryCount() < MEMORY_LIMIT) await this.writeMemory(memory);
    });
  }

  async memories(): Promise<LearningMemory[]> {
    return (await this.rows("SELECT record_json FROM learning_memories WHERE user_id=$1 ORDER BY record_json::jsonb->>'updatedAt' DESC, id LIMIT 100", [this.userId]))
      .map(row => JSON.parse(String(row.record_json)) as LearningMemory);
  }

  private async memoryCount(): Promise<number> {
    return Number((await this.one("SELECT count(*) AS count FROM learning_memories WHERE user_id=$1", [this.userId]))!.count);
  }

  async memoryAutoSave(): Promise<boolean> {
    return (await this.one("SELECT enabled FROM memory_settings WHERE user_id=$1", [this.userId]))?.enabled !== false;
  }

  async setMemoryAutoSave(enabled: boolean): Promise<void> {
    await this.withMemoryLock(async () => {
      await this.client.query("INSERT INTO memory_settings (user_id,enabled) VALUES ($1,$2) ON CONFLICT (user_id) DO UPDATE SET enabled=excluded.enabled", [this.userId, enabled]);
    });
  }

  async saveMemory(memory: LearningMemory): Promise<void> {
    await this.withMemoryLock(async () => {
      const existing = await this.one("SELECT id FROM learning_memories WHERE user_id=$1 AND id=$2", [this.userId, memory.id]);
      if (!existing && await this.memoryCount() >= MEMORY_LIMIT) throw new StoreError("学习记忆已达 100 条，请先删除不再需要的记忆。");
      await this.writeMemory(memory);
    });
  }

  private async writeMemory(memory: LearningMemory): Promise<void> {
    await this.client.query(`INSERT INTO learning_memories (user_id,id,record_json) VALUES ($1,$2,$3)
      ON CONFLICT (user_id,id) DO UPDATE SET record_json=excluded.record_json`, [this.userId, memory.id, JSON.stringify(memory)]);
  }

  async deleteMemory(id: string): Promise<void> {
    await this.withMemoryLock(async () => {
      await this.client.query("DELETE FROM learning_memories WHERE user_id=$1 AND id=$2", [this.userId, id]);
    });
  }

  async speakingHistory(): Promise<SpeakingSessionSummary[]> {
    const result = await this.client.query('SELECT id, part, topic, ended_at AS "endedAt" FROM speaking_sessions WHERE user_id=$1 ORDER BY ended_at DESC, id', [this.userId]);
    return result.rows as SpeakingSessionSummary[];
  }

  async speakingRecord(id: string): Promise<SpeakingSessionRecord | undefined> {
    const row = await this.one("SELECT record_json FROM speaking_sessions WHERE user_id=$2 AND id=$1", [id, this.userId]);
    return row ? JSON.parse(String(row.record_json)) : undefined;
  }

  async deleteSpeaking(id: string): Promise<boolean> {
    const result = await this.client.query("DELETE FROM speaking_sessions WHERE user_id=$2 AND id=$1", [id, this.userId]);
    return result.rowCount === 1;
  }

  private speakingMockExamRow(row: Row): SpeakingMockExamRecord {
    const batches = parse<SpeakingMockBatchEntry[]>(row.batches_json, []);
    const result = parse<MockAssessmentResult | null>(row.result_json, null);
    const usage = parse<MeasuredUsage | null>(row.usage_json, null);
    return {
      userId: String(row.user_id), examId: String(row.exam_id),
      status: String(row.status) as SpeakingMockExamStatus,
      batches: Array.isArray(batches) ? batches : [],
      clipCount: Number(row.clip_count ?? 0), totalBytes: Number(row.total_bytes ?? 0),
      ...(row.manifest_hash ? { manifestHash: String(row.manifest_hash) } : {}),
      ...(result ? { result } : {}),
      ...(row.model ? { model: String(row.model) } : {}),
      ...(usage ? { usage } : {}),
      ...(row.error ? { error: String(row.error) } : {}),
      createdAt: String(row.created_at), updatedAt: String(row.updated_at),
      ...(row.claimed_at ? { claimedAt: String(row.claimed_at) } : {}),
    };
  }

  private async withSpeakingMockExamLock<T>(
    examId: string,
    action: (row: Row | undefined) => Promise<T>,
  ): Promise<T> {
    await this.client.query("BEGIN");
    try {
      await this.client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 1295337003))", [this.userId]);
      const row = await this.one("SELECT * FROM speaking_mock_exams WHERE user_id=$1 AND exam_id=$2 FOR UPDATE", [this.userId, examId]);
      const result = await action(row);
      await this.client.query("COMMIT");
      return result;
    } catch (error) {
      await this.client.query("ROLLBACK");
      throw error;
    }
  }

  async speakingMockExam(examId: string): Promise<SpeakingMockExamRecord | undefined> {
    const row = await this.one("SELECT * FROM speaking_mock_exams WHERE user_id=$1 AND exam_id=$2", [this.userId, examId]);
    return row ? this.speakingMockExamRow(row) : undefined;
  }

  async reserveSpeakingMockBatch(examId: string, batch: {
    index: number; bytes: number; sampleIds: string[];
  }, nowValue: string, limits: { maxExamBytes: number; maxUserBytes: number; maxGlobalBytes: number }): Promise<ReserveSpeakingMockResult> {
    return this.withSpeakingMockExamLock(examId, async (row) => {
      const existing = row ? this.speakingMockExamRow(row) : undefined;
      if (existing?.status === "abandoned") return { status: "expired" as const };
      if (existing && (existing.status === "completed" || existing.status === "assessing")) {
        return { status: "busy" as const };
      }
      const batches = (existing?.batches ?? []).filter(item => item.index !== batch.index);
      batches.push({ index: batch.index, bytes: batch.bytes, sampleIds: [...batch.sampleIds], stored: false });
      batches.sort((left, right) => left.index - right.index);
      const clipCount = batches.reduce((sum, item) => sum + item.sampleIds.length, 0);
      const totalBytes = batches.reduce((sum, item) => sum + item.bytes, 0);
      if (batches.length > SPEAKING_MOCK_LIMITS.maxBatches || clipCount > SPEAKING_MOCK_LIMITS.maxClips ||
          totalBytes > limits.maxExamBytes) {
        return { status: "over_limit" as const, scope: "exam" as const };
      }
      const active = "('uploading','assessing','failed','abandoned')";
      const userRow = await this.one(`SELECT COALESCE(SUM(total_bytes),0) AS bytes FROM speaking_mock_exams
        WHERE user_id=$1 AND status IN ${active}`, [this.userId]);
      const globalRow = await this.one(`SELECT COALESCE(SUM(total_bytes),0) AS bytes FROM speaking_mock_exams
        WHERE status IN ${active}`);
      const userBytes = Number(userRow?.bytes ?? 0) - (existing?.totalBytes ?? 0) + totalBytes;
      const globalBytes = Number(globalRow?.bytes ?? 0) - (existing?.totalBytes ?? 0) + totalBytes;
      if (userBytes > limits.maxUserBytes) return { status: "over_limit" as const, scope: "user" as const };
      if (globalBytes > limits.maxGlobalBytes) return { status: "over_limit" as const, scope: "global" as const };
      if (existing) {
        await this.client.query(`UPDATE speaking_mock_exams SET status='uploading', batches_json=$3, clip_count=$4,
          total_bytes=$5, updated_at=$6, claimed_at=NULL, error=NULL WHERE user_id=$1 AND exam_id=$2`,
          [this.userId, examId, JSON.stringify(batches), clipCount, totalBytes, nowValue]);
      } else {
        await this.client.query(`INSERT INTO speaking_mock_exams
          (user_id, exam_id, status, batches_json, clip_count, total_bytes, created_at, updated_at)
          VALUES ($1,$2,'uploading',$3,$4,$5,$6,$6)`,
          [this.userId, examId, JSON.stringify(batches), clipCount, totalBytes, nowValue]);
      }
      const saved = await this.one("SELECT * FROM speaking_mock_exams WHERE user_id=$1 AND exam_id=$2", [this.userId, examId]);
      return { status: "ok" as const, exam: this.speakingMockExamRow(saved!) };
    });
  }

  async markSpeakingMockBatchStored(examId: string, index: number, nowValue: string): Promise<void> {
    await this.withSpeakingMockExamLock(examId, async (row) => {
      if (!row) return;
      const record = this.speakingMockExamRow(row);
      let changed = false;
      const batches = record.batches.map(item => {
        if (item.index !== index || item.stored) return item;
        changed = true;
        return { ...item, stored: true };
      });
      if (!changed) return;
      await this.client.query("UPDATE speaking_mock_exams SET batches_json=$3, updated_at=$4 WHERE user_id=$1 AND exam_id=$2",
        [this.userId, examId, JSON.stringify(batches), nowValue]);
    });
  }

  async removeSpeakingMockBatch(examId: string, index: number, nowValue: string): Promise<void> {
    await this.withSpeakingMockExamLock(examId, async (row) => {
      if (!row) return;
      const record = this.speakingMockExamRow(row);
      const batches = record.batches.filter(item => item.index !== index);
      const clipCount = batches.reduce((sum, item) => sum + item.sampleIds.length, 0);
      const totalBytes = batches.reduce((sum, item) => sum + item.bytes, 0);
      await this.client.query(`UPDATE speaking_mock_exams SET batches_json=$3, clip_count=$4, total_bytes=$5, updated_at=$6
        WHERE user_id=$1 AND exam_id=$2`, [this.userId, examId, JSON.stringify(batches), clipCount, totalBytes, nowValue]);
    });
  }

  async claimSpeakingMockAssessment(examId: string, manifestHash: string, nowValue: string, staleBefore: string): Promise<ClaimSpeakingMockResult> {
    return this.withSpeakingMockExamLock(examId, async (row) => {
      if (!row) return { status: "expired" as const };
      const record = this.speakingMockExamRow(row);
      if (record.status === "abandoned") return { status: "expired" as const };
      if (record.manifestHash && record.manifestHash !== manifestHash) {
        return { status: "conflict" as const };
      }
      if (record.status === "completed") return { status: "completed" as const, exam: record };
      if (record.status === "assessing" && record.claimedAt && record.claimedAt >= staleBefore) {
        return { status: "busy" as const };
      }
      await this.client.query(`UPDATE speaking_mock_exams SET status='assessing', claimed_at=$3, updated_at=$3,
        manifest_hash=COALESCE(manifest_hash, $4), error=NULL WHERE user_id=$1 AND exam_id=$2`,
        [this.userId, examId, nowValue, manifestHash]);
      return { status: "claimed" as const };
    });
  }

  async completeSpeakingMockAssessment(examId: string, result: MockAssessmentResult, model: string,
    usage: MeasuredUsage, nowValue: string): Promise<void> {
    await this.client.query(`UPDATE speaking_mock_exams SET status='completed', result_json=$3, model=$4, usage_json=$5,
      updated_at=$6, error=NULL WHERE user_id=$1 AND exam_id=$2`,
      [this.userId, examId, JSON.stringify(result), model, JSON.stringify(usage), nowValue]);
  }

  async failSpeakingMockAssessment(examId: string, error: string, nowValue: string): Promise<void> {
    await this.client.query(`UPDATE speaking_mock_exams SET status='failed', error=$3, updated_at=$4, claimed_at=NULL
      WHERE user_id=$1 AND exam_id=$2`, [this.userId, examId, error.slice(0, 1000), nowValue]);
  }

  async abandonSpeakingMockExam(examId: string, nowValue: string): Promise<void> {
    await this.client.query(`UPDATE speaking_mock_exams SET status='abandoned', updated_at=$3, claimed_at=NULL
      WHERE user_id=$1 AND exam_id=$2`, [this.userId, examId, nowValue]);
  }

  async deleteSpeakingMockExam(examId: string): Promise<void> {
    await this.client.query("DELETE FROM speaking_mock_exams WHERE user_id=$1 AND exam_id=$2", [this.userId, examId]);
  }

  async speakingMockActiveBytesGlobal(): Promise<number> {
    const row = await this.one(`SELECT COALESCE(SUM(total_bytes),0) AS bytes FROM speaking_mock_exams
      WHERE status IN ('uploading','assessing','failed','abandoned')`);
    return Number(row?.bytes ?? 0);
  }

  async expiredSpeakingMockExams(cutoff: string, statuses: readonly SpeakingMockExamStatus[], limit: number): Promise<Array<{
    userId: string; examId: string; status: SpeakingMockExamStatus;
  }>> {
    if (!statuses.length) return [];
    const placeholders = statuses.map((_, index) => `$${index + 1}`).join(",");
    const rows = await this.rows(`SELECT user_id, exam_id, status FROM speaking_mock_exams
      WHERE status IN (${placeholders}) AND updated_at < $${statuses.length + 1}
      ORDER BY updated_at LIMIT $${statuses.length + 2}`,
      [...statuses, cutoff, limit]);
    return rows.map(row => ({
      userId: String(row.user_id), examId: String(row.exam_id), status: String(row.status) as SpeakingMockExamStatus,
    }));
  }

  constructor(private readonly client: QueryClient, private readonly userId = "local-learner") {}

  private async migrateLearningSchema(): Promise<void> {
    const schema = `
      CREATE TABLE IF NOT EXISTS profile (
        id TEXT PRIMARY KEY, target_listening DOUBLE PRECISION NOT NULL, target_reading DOUBLE PRECISION NOT NULL,
        exam_date TEXT NOT NULL, daily_minutes INTEGER NOT NULL, updated_at TEXT NOT NULL,
        setup_complete BOOLEAN NOT NULL DEFAULT FALSE
      );
      CREATE TABLE IF NOT EXISTS imported_activities (
        id TEXT PRIMARY KEY, plugin_id TEXT NOT NULL, activity_json TEXT NOT NULL, imported_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS media_assets (
        pathname TEXT PRIMARY KEY, content_type TEXT NOT NULL, size_bytes BIGINT NOT NULL, sha256 TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS drafts (
        id TEXT PRIMARY KEY, activity_id TEXT NOT NULL, mode TEXT NOT NULL, answers_json TEXT NOT NULL,
        hinted_json TEXT NOT NULL, started_at TEXT NOT NULL, updated_at TEXT NOT NULL,
        status TEXT NOT NULL, interruption TEXT, task_id TEXT, review_question_ids_json TEXT NOT NULL DEFAULT '[]',
        question_ids_json TEXT NOT NULL DEFAULT '[]', question_time_seconds_json TEXT NOT NULL DEFAULT '{}',
        client_revision BIGINT NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS attempts (
        id TEXT PRIMARY KEY, activity_id TEXT NOT NULL, plugin_id TEXT NOT NULL, mode TEXT NOT NULL,
        answers_json TEXT NOT NULL, hinted_json TEXT NOT NULL, started_at TEXT NOT NULL,
        submitted_at TEXT NOT NULL, score INTEGER NOT NULL, total INTEGER NOT NULL,
        responses_json TEXT NOT NULL, sample BOOLEAN NOT NULL, question_time_seconds_json TEXT NOT NULL DEFAULT '{}'
      );
      CREATE TABLE IF NOT EXISTS speaking_sessions (
        id TEXT PRIMARY KEY, part INTEGER NOT NULL, topic TEXT NOT NULL, ended_at TEXT NOT NULL, record_json TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS speaking_recent ON speaking_sessions(ended_at);
      CREATE TABLE IF NOT EXISTS speaking_mock_exams (
        user_id TEXT NOT NULL, exam_id TEXT NOT NULL, status TEXT NOT NULL,
        batches_json TEXT NOT NULL DEFAULT '[]', clip_count INTEGER NOT NULL DEFAULT 0,
        total_bytes BIGINT NOT NULL DEFAULT 0, manifest_hash TEXT, result_json TEXT,
        usage_json TEXT, model TEXT, error TEXT, created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL, claimed_at TEXT, PRIMARY KEY (user_id, exam_id)
      );
      CREATE INDEX IF NOT EXISTS speaking_mock_exams_status_updated ON speaking_mock_exams(status, updated_at);
      CREATE INDEX IF NOT EXISTS speaking_mock_exams_user_updated ON speaking_mock_exams(user_id, updated_at);
      CREATE TABLE IF NOT EXISTS causes (
        id TEXT PRIMARY KEY, attempt_id TEXT NOT NULL, question_id TEXT NOT NULL,
        skill_tag TEXT NOT NULL, cause TEXT NOT NULL, confirmed_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS mock_papers (
        id TEXT PRIMARY KEY, activity_json TEXT NOT NULL, created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS review_schedule (
        question_id TEXT PRIMARY KEY, activity_id TEXT NOT NULL, plugin_id TEXT NOT NULL,
        streak INTEGER NOT NULL, interval_days INTEGER NOT NULL, due_date TEXT NOT NULL,
        last_result TEXT NOT NULL, last_seen TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS plan_tasks (
        id TEXT PRIMARY KEY, date TEXT NOT NULL, activity_id TEXT NOT NULL, plugin_id TEXT NOT NULL,
        kind TEXT NOT NULL, title TEXT NOT NULL, description TEXT NOT NULL, minutes INTEGER NOT NULL,
        reason TEXT NOT NULL, reason_en TEXT, review_question_ids_json TEXT NOT NULL DEFAULT '[]', question_ids_json TEXT NOT NULL DEFAULT '[]',
        focus_skill_tag TEXT, question_kind TEXT, locked BOOLEAN NOT NULL DEFAULT FALSE,
        status TEXT NOT NULL DEFAULT 'pending', revision TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS plan_proposals (
        singleton INTEGER PRIMARY KEY CHECK (singleton = 1), id TEXT NOT NULL, status TEXT NOT NULL,
        input_revision TEXT NOT NULL, tasks_json TEXT NOT NULL, changes_json TEXT NOT NULL, error TEXT, updated_at TEXT NOT NULL,
        plan_date TEXT
      );
      CREATE TABLE IF NOT EXISTS coach_messages (
        id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL, role TEXT NOT NULL,
        text TEXT NOT NULL, created_at TEXT NOT NULL, question_id TEXT
      );
      CREATE INDEX IF NOT EXISTS coach_messages_recent ON coach_messages(conversation_id, created_at);
      CREATE INDEX IF NOT EXISTS plan_by_date ON plan_tasks(date, status);
      CREATE INDEX IF NOT EXISTS attempts_recent ON attempts(submitted_at);
      CREATE INDEX IF NOT EXISTS reviews_by_due_date ON review_schedule(due_date);
    `;
    for (const statement of schema.split(";").map((item) => item.trim()).filter(Boolean)) await this.client.query(statement);
    for (const statement of [
      "ALTER TABLE drafts ADD COLUMN IF NOT EXISTS question_ids_json TEXT NOT NULL DEFAULT '[]'",
      "ALTER TABLE drafts ADD COLUMN IF NOT EXISTS question_time_seconds_json TEXT NOT NULL DEFAULT '{}'",
      "ALTER TABLE drafts ADD COLUMN IF NOT EXISTS client_revision BIGINT NOT NULL DEFAULT 0",
      "ALTER TABLE attempts ADD COLUMN IF NOT EXISTS question_time_seconds_json TEXT NOT NULL DEFAULT '{}'",
      "ALTER TABLE drafts ADD COLUMN IF NOT EXISTS exam_timing_json TEXT",
      "ALTER TABLE attempts ADD COLUMN IF NOT EXISTS exam_timing_json TEXT",
      "ALTER TABLE plan_tasks ADD COLUMN IF NOT EXISTS question_ids_json TEXT NOT NULL DEFAULT '[]'",
      "ALTER TABLE plan_tasks ADD COLUMN IF NOT EXISTS focus_skill_tag TEXT",
      "ALTER TABLE plan_tasks ADD COLUMN IF NOT EXISTS question_kind TEXT",
      "ALTER TABLE plan_tasks ADD COLUMN IF NOT EXISTS reason_en TEXT",
      "ALTER TABLE plan_proposals ADD COLUMN IF NOT EXISTS plan_date TEXT",
    ]) await this.client.query(statement);
    await this.client.query("UPDATE plan_tasks SET status='expired' WHERE status='pending' AND question_ids_json='[]'");
    // Older deployments keep their shared data under the reserved legacy owner.
    for (const table of ["drafts", "attempts", "speaking_sessions", "causes", "mock_papers", "review_schedule", "plan_tasks", "plan_proposals", "coach_messages"]) {
      await this.client.query(`ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS user_id TEXT NOT NULL DEFAULT 'local-learner'`);
    }
    for (const [table, key] of [["review_schedule", "question_id"], ["plan_proposals", "singleton"], ...["drafts", "attempts", "mock_papers", "plan_tasks", "speaking_sessions"].map((table) => [table, "id"])]) {
      await this.client.query(`ALTER TABLE ${table} DROP CONSTRAINT IF EXISTS ${table}_pkey, ADD PRIMARY KEY (user_id, ${key})`);
    }
    for (const index of [
      "drafts(user_id, activity_id, updated_at)",
      "attempts(user_id, submitted_at)",
      "speaking_sessions(user_id, ended_at)",
      "causes(user_id, confirmed_at)",
      "review_schedule(user_id, due_date)",
      "plan_tasks(user_id, date, status)",
      "coach_messages(user_id, conversation_id, created_at)",
    ]) await this.client.query(`CREATE INDEX IF NOT EXISTS ${index.split("(")[0]}_by_user ON ${index}`);
  }

  async initialize(): Promise<void> {
    await this.client.query("BEGIN");
    try {
      await this.client.query("SELECT pg_advisory_xact_lock(1295337001)");
      await this.client.query("CREATE TABLE IF NOT EXISTS ielts_schema_version (version INTEGER PRIMARY KEY)");
      const query: Query = (sql, values) => this.rows(sql, values);
      const applied = await this.one("SELECT version FROM ielts_schema_version WHERE version=1");
      if (!applied) {
        await this.migrateLearningSchema();
        await initializeAccounts(query);
        await this.client.query("INSERT INTO ielts_schema_version (version) VALUES (1)");
      }
      if (!await this.one("SELECT version FROM ielts_schema_version WHERE version=2")) {
        await migrateAccountEmails(query, "postgres");
        await initializeAccountAvatars(query);
        await this.client.query("INSERT INTO ielts_schema_version (version) VALUES (2)");
      }
      if (!await this.one("SELECT version FROM ielts_schema_version WHERE version=3")) {
        await migrateUsageCosts(query, "postgres");
        await this.client.query("INSERT INTO ielts_schema_version (version) VALUES (3)");
      }
      if (!await this.one("SELECT version FROM ielts_schema_version WHERE version=4")) {
        await this.client.query(`CREATE TABLE IF NOT EXISTS speaking_mock_exams (
          user_id TEXT NOT NULL, exam_id TEXT NOT NULL, status TEXT NOT NULL,
          batches_json TEXT NOT NULL DEFAULT '[]', clip_count INTEGER NOT NULL DEFAULT 0,
          total_bytes BIGINT NOT NULL DEFAULT 0, manifest_hash TEXT, result_json TEXT,
          usage_json TEXT, model TEXT, error TEXT, created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL, claimed_at TEXT, PRIMARY KEY (user_id, exam_id)
        )`);
        await this.client.query("CREATE INDEX IF NOT EXISTS speaking_mock_exams_status_updated ON speaking_mock_exams(status, updated_at)");
        await this.client.query("CREATE INDEX IF NOT EXISTS speaking_mock_exams_user_updated ON speaking_mock_exams(user_id, updated_at)");
        await this.client.query("INSERT INTO ielts_schema_version (version) VALUES (4)");
      }
      await this.client.query("CREATE TABLE IF NOT EXISTS memory_settings (user_id TEXT PRIMARY KEY, enabled BOOLEAN NOT NULL)");
      await this.client.query(`CREATE TABLE IF NOT EXISTS learning_memories (
        user_id TEXT NOT NULL, id TEXT NOT NULL, record_json TEXT NOT NULL,
        PRIMARY KEY (user_id, id)
      );`);
      await this.client.query("COMMIT");
    } catch (error) {
      await this.client.query("ROLLBACK");
      throw error;
    }
  }

  private async rows(sql: string, params: unknown[] = []): Promise<Row[]> {
    return (await this.client.query(sql, params)).rows as Row[];
  }
  private async one(sql: string, params: unknown[] = []): Promise<Row | undefined> { return (await this.rows(sql, params))[0]; }
  private profileFrom(row: Row): LearnerProfile {
    return { id: String(row.id), targetListening: Number(row.target_listening), targetReading: Number(row.target_reading), examDate: String(row.exam_date), dailyMinutes: Number(row.daily_minutes), updatedAt: String(row.updated_at), setupComplete: bool(row.setup_complete) };
  }
  async profile(): Promise<LearnerProfile> {
    const row = await this.one("SELECT * FROM profile WHERE id=$1", [this.userId]);
    if (row) return this.profileFrom(row);
    const examDate = new Date(Date.now() + 60 * 86_400_000).toISOString().slice(0, 10);
    return { id: this.userId, targetListening: 7, targetReading: 7, examDate, dailyMinutes: 45, setupComplete: false, updatedAt: now() };
  }
  async saveProfile(input: Pick<LearnerProfile, "targetListening" | "targetReading" | "examDate" | "dailyMinutes">): Promise<LearnerProfile> {
    const row = await this.one(`INSERT INTO profile (id, target_listening, target_reading, exam_date, daily_minutes, updated_at, setup_complete)
      VALUES ($1,$2,$3,$4,$5,$6,TRUE) ON CONFLICT (id) DO UPDATE SET
      target_listening=EXCLUDED.target_listening, target_reading=EXCLUDED.target_reading, exam_date=EXCLUDED.exam_date,
      daily_minutes=EXCLUDED.daily_minutes, updated_at=EXCLUDED.updated_at, setup_complete=TRUE RETURNING *`,
    [this.userId, input.targetListening, input.targetReading, input.examDate, input.dailyMinutes, now()]);
    return this.profileFrom(row!);
  }
  async importedActivities(): Promise<Activity[]> {
    const activities: Activity[] = [];
    const seen = new Set<string>();
    for (const row of await this.rows("SELECT activity_json FROM imported_activities ORDER BY imported_at DESC")) {
      try {
        const candidate: unknown = JSON.parse(String(row.activity_json));
        assertActivity(candidate);
        if (seen.has(candidate.id)) continue;
        seen.add(candidate.id);
        activities.push(candidate);
      } catch (error) {
        console.error(`[content-catalog] skipped invalid imported activity: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    return activities;
  }
  async importActivities(activities: Activity[]): Promise<number> {
    for (const activity of activities) assertActivity(activity);
    await this.client.query("BEGIN");
    try {
      const importedAt = now();
      for (const activity of activities) await this.client.query(`INSERT INTO imported_activities (id, plugin_id, activity_json, imported_at)
        VALUES ($1, $2, $3, $4) ON CONFLICT (id) DO UPDATE SET plugin_id=EXCLUDED.plugin_id, activity_json=EXCLUDED.activity_json, imported_at=EXCLUDED.imported_at`, [activity.id, activity.pluginId, JSON.stringify(activity), importedAt]);
      await this.client.query("COMMIT");
      return activities.length;
    } catch (error) { await this.client.query("ROLLBACK"); throw error; }
  }
  async saveMockPaper(activity: Activity): Promise<void> {
    await this.client.query("INSERT INTO mock_papers (user_id, id, activity_json, created_at) VALUES ($4, $1, $2, $3)", [activity.id, JSON.stringify(activity), now(), this.userId]);
  }

  async mockPaper(id: string): Promise<Activity | undefined> {
    const row = await this.one("SELECT activity_json FROM mock_papers WHERE user_id=$2 AND id=$1", [id, this.userId]);
    return row ? parse<Activity | undefined>(row.activity_json, undefined) : undefined;
  }

  private toDraft(row: Row): AnswerDraft {
    const examTiming = parse<ExamTiming | undefined>(row.exam_timing_json, undefined);
    const questionIds = parse(row.question_ids_json, [] as string[]);
    return { ...(examTiming ? { examTiming, deadlineAt: examDeadline(String(row.started_at), examTiming) } : {}), attemptId: String(row.id), activityId: String(row.activity_id), ...(row.task_id ? { taskId: String(row.task_id) } : {}), ...(questionIds.length ? { questionIds } : {}), reviewQuestionIds: parse(row.review_question_ids_json, [] as string[]), mode: row.mode as ActivityMode, answers: parse(row.answers_json, {} as Record<string, string>), questionTimeSeconds: parse(row.question_time_seconds_json, {} as Record<string, number>), saveRevision: Number(row.client_revision ?? 0), hintedQuestionIds: parse(row.hinted_json, [] as string[]), startedAt: String(row.started_at), updatedAt: String(row.updated_at), ...(row.interruption ? { interruption: String(row.interruption) } : {}) };
  }
  private toAttempt(row: Row): AttemptResult {
    const examTiming = parse<ExamTiming | undefined>(row.exam_timing_json, undefined);
    const responses = parse(row.responses_json, [] as QuestionResult[]);
    const questionIds = [...new Set(responses.map((response) => response.questionId))];
    const draft: AnswerDraft = { ...(examTiming ? { examTiming, deadlineAt: examDeadline(String(row.started_at), examTiming) } : {}), attemptId: String(row.id), activityId: String(row.activity_id), mode: row.mode as ActivityMode, ...(questionIds.length ? { questionIds } : {}), answers: parse(row.answers_json, {} as Record<string, string>), questionTimeSeconds: parse(row.question_time_seconds_json, {} as Record<string, number>), hintedQuestionIds: parse(row.hinted_json, [] as string[]), startedAt: String(row.started_at), updatedAt: String(row.submitted_at) };
    return { ...draft, pluginId: row.plugin_id as Section, submittedAt: String(row.submitted_at), score: Number(row.score), total: Number(row.total), responses, sample: bool(row.sample) };
  }
  async startAttempt(activityId: string, mode: ActivityMode, taskId?: string, reviewQuestionIds?: string[], questionIds?: string[], examTiming?: ExamTiming): Promise<AnswerDraft> {
    const timestamp = now(); const id = randomUUID();
    const selectedIds = questionIds ?? reviewQuestionIds ?? [];
    await this.client.query(`INSERT INTO drafts (user_id, id, activity_id, mode, answers_json, hinted_json, started_at, updated_at, status, interruption, task_id, review_question_ids_json, question_ids_json, question_time_seconds_json, exam_timing_json)
      VALUES ($9, $1, $2, $3, '{}', '[]', $4, $4, 'in_progress', NULL, $5, $6, $7, '{}', $8)`, [id, activityId, mode, timestamp, taskId ?? null, JSON.stringify(reviewQuestionIds ?? []), JSON.stringify(selectedIds), examTiming ? JSON.stringify(examTiming) : null, this.userId]);
    return { ...(examTiming ? { examTiming, deadlineAt: examDeadline(timestamp, examTiming) } : {}), attemptId: id, activityId, ...(taskId ? { taskId } : {}), ...(selectedIds.length ? { questionIds: selectedIds } : {}), ...(reviewQuestionIds?.length ? { reviewQuestionIds } : {}), mode, answers: {}, questionTimeSeconds: {}, saveRevision: 0, hintedQuestionIds: [], startedAt: timestamp, updatedAt: timestamp };
  }
  async draft(attemptId: string): Promise<AnswerDraft | undefined> {
    const row = await this.one("SELECT * FROM drafts WHERE user_id=$2 AND id=$1 AND status='in_progress'", [attemptId, this.userId]);
    return row ? this.toDraft(row) : undefined;
  }
  async draftForActivity(activityId: string): Promise<AnswerDraft | undefined> {
    const row = await this.one("SELECT * FROM drafts WHERE user_id=$2 AND activity_id=$1 AND status='in_progress' ORDER BY updated_at DESC LIMIT 1", [activityId, this.userId]);
    return row ? this.toDraft(row) : undefined;
  }
  async saveDraft(attemptId: string, answers: Record<string, string>, questionTimeSeconds: Record<string, number> | undefined, revision: number): Promise<AnswerDraft> {
    if (!Number.isSafeInteger(revision) || revision <= 0) throw new StoreError("草稿保存版本无效。", 409);
    for (const [key, value] of Object.entries(answers)) if (key.length > 64 || value.length > 1000) throw new Error("作答内容超出长度限制");
    const times = Object.fromEntries(Object.entries(questionTimeSeconds ?? {}).filter(([key, value]) => key.length <= 64 && Number.isFinite(value) && value >= 0 && value <= 86_400));
    await this.client.query(`UPDATE drafts AS draft SET answers_json=$1,
      question_time_seconds_json=(SELECT COALESCE(jsonb_object_agg(key, seconds), '{}'::jsonb)::text FROM (
        SELECT key, max(value::numeric) AS seconds FROM (
          SELECT key, value FROM jsonb_each_text(COALESCE(draft.question_time_seconds_json, '{}')::jsonb)
          UNION ALL SELECT key, value FROM jsonb_each_text($2::jsonb)
        ) AS combined GROUP BY key
      ) AS merged), client_revision=$3, updated_at=$4 WHERE user_id=$6 AND id=$5 AND status='in_progress' AND draft.client_revision < $3`, [JSON.stringify(answers), JSON.stringify(times), revision, now(), attemptId, this.userId]);
    const draft = await this.draft(attemptId);
    if (!draft) throw new StoreError("这份练习已提交或已结束。", 409);
    return draft;
  }
  async addHint(attemptId: string, questionId: string): Promise<AnswerDraft> {
    const draft = await this.draft(attemptId);
    if (!draft) throw new StoreError("这份练习已提交或已结束。", 409);
    await this.client.query("UPDATE drafts SET hinted_json=$1, updated_at=$2 WHERE user_id=$4 AND id=$3", [JSON.stringify([...new Set([...draft.hintedQuestionIds, questionId])]), now(), attemptId, this.userId]);
    return (await this.draft(attemptId))!;
  }
  async markInterrupted(attemptId: string, reason: string): Promise<void> {
    await this.client.query("UPDATE drafts SET interruption=$1, updated_at=$2 WHERE user_id=$4 AND id=$3 AND status='in_progress'", [reason.slice(0, 240), now(), attemptId, this.userId]);
  }
  async abandonAttempt(attemptId: string): Promise<void> {
    const result = await this.client.query("UPDATE drafts SET status='abandoned', updated_at=$1 WHERE user_id=$3 AND id=$2 AND status='in_progress'", [now(), attemptId, this.userId]);
    if (result.rowCount === 1) return;
    if (!await this.one("SELECT 1 FROM drafts WHERE user_id=$2 AND id=$1 AND status='abandoned'", [attemptId, this.userId])) {
      throw new StoreError("这份练习已结束或找不到记录。", 404);
    }
  }
  private dateAfter(days: number): string {
    const date = new Date(`${this.today()}T12:00:00+08:00`); date.setDate(date.getDate() + days); return date.toISOString().slice(0, 10);
  }
  async submitDraft(draft: AnswerDraft, activity: Activity, responses: QuestionResult[]): Promise<AttemptResult> {
    if (!["mock", "review", "practice"].includes(draft.mode)) throw new Error("练习模式无效");
    const submittedAt = now();
    const result: AttemptResult = { ...draft, pluginId: activity.pluginId, submittedAt, score: responses.filter((item) => item.correct).length, total: responses.length, responses, sample: activity.sample };
    await this.client.query("BEGIN");
    try {
      const claimed = await this.client.query("UPDATE drafts SET status='submitted', updated_at=$1 WHERE user_id=$3 AND id=$2 AND status='in_progress'", [submittedAt, draft.attemptId, this.userId]);
      if (claimed.rowCount !== 1) {
        const existing = await this.attempt(draft.attemptId);
        if (!existing) throw new StoreError("这份练习已提交或已结束。");
        await this.client.query("COMMIT");
        return existing;
      }
      await this.client.query(`INSERT INTO attempts (user_id, id, activity_id, plugin_id, mode, answers_json, hinted_json, started_at, submitted_at, score, total, responses_json, sample, question_time_seconds_json, exam_timing_json)
        VALUES ($15, $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`, [result.attemptId, result.activityId, result.pluginId, result.mode, JSON.stringify(result.answers), JSON.stringify(result.hintedQuestionIds), result.startedAt, submittedAt, result.score, result.total, JSON.stringify(responses), result.sample, JSON.stringify(result.questionTimeSeconds ?? {}), result.examTiming ? JSON.stringify(result.examTiming) : null, this.userId]);
      for (const response of responses) {
        const prior = await this.one("SELECT streak FROM review_schedule WHERE user_id=$2 AND question_id=$1", [response.questionId, this.userId]);
        if (!prior && result.mode !== "review" && response.correct && response.independent) continue;
        const independentCorrect = response.correct && response.independent;
        const streak = independentCorrect ? Number(prior?.streak ?? 0) + 1 : 0;
        const interval = independentCorrect ? [1, 3, 7, 14][Math.min(Math.max(streak - 1, 0), 3)]! : 1;
        const lastResult = independentCorrect ? "correct" : response.correct ? "hinted" : "incorrect";
        await this.client.query(`INSERT INTO review_schedule (user_id, question_id, activity_id, plugin_id, streak, interval_days, due_date, last_result, last_seen)
          VALUES ($9, $1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (user_id, question_id) DO UPDATE SET
          streak=CASE WHEN EXCLUDED.last_result='correct' THEN review_schedule.streak+1 ELSE 0 END,
          interval_days=EXCLUDED.interval_days, due_date=EXCLUDED.due_date, last_result=EXCLUDED.last_result, last_seen=EXCLUDED.last_seen, activity_id=EXCLUDED.activity_id`, [response.questionId, response.materialId, result.pluginId, streak, interval, this.dateAfter(interval), lastResult, submittedAt, this.userId]);
      }
      if (draft.taskId) await this.client.query("UPDATE plan_tasks SET status='done' WHERE user_id=$2 AND id=$1", [draft.taskId, this.userId]);
      await this.client.query("COMMIT");
    } catch (error) {
      await this.client.query("ROLLBACK");
      throw error;
    }
    return result;
  }
  async attempt(attemptId: string): Promise<AttemptResult | undefined> {
    const row = await this.one("SELECT * FROM attempts WHERE user_id=$2 AND id=$1", [attemptId, this.userId]);
    return row ? this.toAttempt(row) : undefined;
  }
  async saveCause(attemptId: string, questionId: string, skillTag: string, cause: string): Promise<void> {
    await this.client.query("INSERT INTO causes (user_id, id, attempt_id, question_id, skill_tag, cause, confirmed_at) VALUES ($7, $1,$2,$3,$4,$5,$6)", [randomUUID(), attemptId, questionId, skillTag, cause.slice(0, 120), now(), this.userId]);
  }
  async evidence(): Promise<SkillEvidence[]> {
    const [attempts, causes] = await Promise.all([
      this.rows(`SELECT plugin_id, responses_json, question_time_seconds_json, submitted_at
        FROM attempts WHERE user_id=$1 AND mode <> 'review' ORDER BY submitted_at ASC`, [this.userId]),
      this.rows(`SELECT question_id, skill_tag, cause, confirmed_at
        FROM causes WHERE user_id=$1 ORDER BY confirmed_at DESC`, [this.userId]),
    ]);
    return buildSkillEvidence(attempts as unknown as EvidenceAttemptRow[], causes as unknown as EvidenceCauseRow[]);
  }

  async attemptedQuestionIds(): Promise<string[]> {
    const rows = await this.rows("SELECT mode, responses_json FROM attempts WHERE user_id=$1 ORDER BY submitted_at ASC", [this.userId]);
    const ids = new Set<string>();
    for (const row of rows) if (row.mode !== "review") for (const response of parse(row.responses_json, [] as QuestionResult[])) if (response.independent) ids.add(response.questionId);
    return [...ids];
  }

  async questionTimingSamples(): Promise<Array<{ questionId: string; seconds: number; submittedAt: string }>> {
    const rows = await this.rows("SELECT mode, responses_json, question_time_seconds_json, submitted_at FROM attempts WHERE user_id=$1 ORDER BY submitted_at ASC", [this.userId]);
    const seen = new Set<string>(); const samples: Array<{ questionId: string; seconds: number; submittedAt: string }> = [];
    for (const row of rows) {
      if (row.mode === "review") continue;
      const times = parse(row.question_time_seconds_json, {} as Record<string, number>); const submittedAt = String(row.submitted_at);
      for (const response of parse(row.responses_json, [] as QuestionResult[])) {
        const seconds = times[response.questionId];
        if (!response.independent || seen.has(response.questionId) || !Number.isFinite(seconds) || seconds <= 0 || seconds > 86_400) continue;
        samples.push({ questionId: response.questionId, seconds, submittedAt }); seen.add(response.questionId);
      }
    }
    return samples;
  }
  async attempts(limit = 40): Promise<AttemptResult[]> {
    return (await this.rows("SELECT * FROM attempts WHERE user_id=$2 ORDER BY submitted_at DESC LIMIT $1", [limit, this.userId])).map((row) => this.toAttempt(row));
  }
  async attemptsBySection(section: Section, limit = 200): Promise<AttemptResult[]> {
    return (await this.rows("SELECT * FROM attempts WHERE user_id=$2 AND plugin_id=$3 ORDER BY submitted_at DESC LIMIT $1", [limit, this.userId, section])).map((row) => this.toAttempt(row));
  }
  async deleteAttempt(attemptId: string): Promise<AttemptResult | undefined> {
    await this.client.query("BEGIN");
    try {
      const row = await this.one("SELECT * FROM attempts WHERE user_id=$2 AND id=$1 FOR UPDATE", [attemptId, this.userId]);
      if (!row) {
        await this.client.query("ROLLBACK");
        return undefined;
      }
      const deleted = this.toAttempt(row);
      const affectedIds = [...new Set(deleted.responses.map((response) => response.questionId))];
      await this.client.query("DELETE FROM attempts WHERE user_id=$2 AND id=$1", [attemptId, this.userId]);
      await this.client.query("DELETE FROM causes WHERE user_id=$2 AND attempt_id=$1", [attemptId, this.userId]);
      await this.client.query("DELETE FROM drafts WHERE user_id=$2 AND id=$1", [attemptId, this.userId]);
      await this.client.query("DELETE FROM coach_messages WHERE user_id=$2 AND conversation_id=$1", [`coach-${attemptId}`, this.userId]);
      if (affectedIds.length) {
        await this.client.query("DELETE FROM review_schedule WHERE user_id=$1 AND question_id = ANY($2::text[])", [this.userId, affectedIds]);
        const remaining = await this.rows(
          "SELECT activity_id, plugin_id, mode, submitted_at, responses_json FROM attempts WHERE user_id=$1 ORDER BY submitted_at ASC",
          [this.userId],
        );
        const entries = rebuildReviewScheduleEntries(new Set(affectedIds), remaining as unknown as ReviewAttemptRow[]);
        for (const entry of entries) {
          await this.client.query(
            `INSERT INTO review_schedule (user_id, question_id, activity_id, plugin_id, streak, interval_days, due_date, last_result, last_seen)
            VALUES ($9, $1, $2, $3, $4, $5, $6, $7, $8)`,
            [entry.questionId, entry.activityId, entry.pluginId, entry.streak, entry.intervalDays, entry.dueDate, entry.lastResult, entry.lastSeen, this.userId],
          );
        }
      }
      await this.client.query("COMMIT");
      return deleted;
    } catch (error) {
      await this.client.query("ROLLBACK");
      throw error;
    }
  }
  today(): string { return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Taipei", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date()); }
  async reviews(today = this.today()): Promise<Array<{ questionId: string; activityId: string; pluginId: Section; dueDate: string; lastResult: string; streak: number }>> {
    return (await this.rows("SELECT question_id AS \"questionId\", activity_id AS \"activityId\", plugin_id AS \"pluginId\", due_date AS \"dueDate\", last_result AS \"lastResult\", streak FROM review_schedule WHERE user_id=$2 AND due_date <= $1 ORDER BY due_date", [today, this.userId])).map((row) => ({ questionId: String(row.questionId), activityId: String(row.activityId), pluginId: row.pluginId as Section, dueDate: String(row.dueDate), lastResult: String(row.lastResult), streak: Number(row.streak) }));
  }
  async dueReviewCount(): Promise<number> { const row = await this.one("SELECT COUNT(*) AS count FROM review_schedule WHERE user_id=$2 AND due_date <= $1", [this.today(), this.userId]); return Number(row?.count ?? 0); }
  async savePlan(tasks: PlanTask[], revision: string): Promise<void> {
    await this.client.query("BEGIN");
    try {
      for (const item of tasks) {
        const exists = await this.one("SELECT id FROM plan_tasks WHERE user_id=$2 AND id=$1 AND locked=TRUE", [item.id, this.userId]); if (exists) continue;
        await this.client.query(`INSERT INTO plan_tasks (user_id, id,date,activity_id,plugin_id,kind,title,description,minutes,reason,review_question_ids_json,question_ids_json,focus_skill_tag,question_kind,locked,status,revision,reason_en)
          VALUES ($15, $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,FALSE,'pending',$14,$16) ON CONFLICT (user_id, id) DO UPDATE SET
          date=EXCLUDED.date, activity_id=EXCLUDED.activity_id, plugin_id=EXCLUDED.plugin_id, kind=EXCLUDED.kind, title=EXCLUDED.title,
          description=EXCLUDED.description, minutes=EXCLUDED.minutes, reason=EXCLUDED.reason, reason_en=EXCLUDED.reason_en, review_question_ids_json=EXCLUDED.review_question_ids_json,
          question_ids_json=EXCLUDED.question_ids_json, focus_skill_tag=EXCLUDED.focus_skill_tag, question_kind=EXCLUDED.question_kind, revision=EXCLUDED.revision
          WHERE plan_tasks.locked=FALSE`, [item.id,item.date,item.activityId,item.pluginId,item.kind,item.title,item.description,item.minutes,item.reason,JSON.stringify(item.reviewQuestionIds ?? []),JSON.stringify(item.questionIds ?? []),item.focusSkillTag ?? null,item.questionKind ?? null,revision, this.userId, item.reasonEn ?? null]);
      }
      await this.client.query("COMMIT");
    } catch (error) { await this.client.query("ROLLBACK"); throw error; }
  }
  private async planRows(today: string): Promise<PlanTask[]> {
    const rows = await this.rows(`SELECT id,date,activity_id AS \"activityId\",plugin_id AS \"pluginId\",kind,title,description,minutes,reason,reason_en AS \"reasonEn\",
      review_question_ids_json AS \"reviewQuestionIdsJson\",question_ids_json AS \"questionIdsJson\",focus_skill_tag AS \"focusSkillTag\",question_kind AS \"questionKind\",locked,status
      FROM plan_tasks WHERE user_id=$2 AND date = $1 ORDER BY kind DESC,id`, [today, this.userId]);
    return rows.map((row) => ({ id:String(row.id),date:String(row.date),activityId:String(row.activityId),pluginId:row.pluginId as Section,kind:row.kind as PlanTask["kind"],title:String(row.title),description:String(row.description),minutes:Number(row.minutes),reason:String(row.reason),reasonEn:row.reasonEn ? String(row.reasonEn) : undefined,reviewQuestionIds:parse(row.reviewQuestionIdsJson,[] as string[]),questionIds:parse(row.questionIdsJson,[] as string[]),focusSkillTag:row.focusSkillTag ? String(row.focusSkillTag) : undefined,questionKind:row.questionKind as PlanTask["questionKind"],locked:bool(row.locked),status:row.status as PlanTask["status"] }));
  }
  async plan(today = this.today()): Promise<PlanTask[]> { return this.planRows(today); }
  async overduePlanTasks(today = this.today()): Promise<PlanTask[]> {
    const rows = await this.rows(`SELECT id,date,activity_id AS \"activityId\",plugin_id AS \"pluginId\",kind,title,description,minutes,reason,reason_en AS \"reasonEn\",
      review_question_ids_json AS \"reviewQuestionIdsJson\",question_ids_json AS \"questionIdsJson\",focus_skill_tag AS \"focusSkillTag\",question_kind AS \"questionKind\",locked,status
      FROM plan_tasks WHERE user_id=$2 AND date < $1 AND status='pending' ORDER BY date,id LIMIT 80`, [today, this.userId]);
    return rows.map((row) => ({ id:String(row.id),date:String(row.date),activityId:String(row.activityId),pluginId:row.pluginId as Section,kind:row.kind as PlanTask["kind"],title:String(row.title),description:String(row.description),minutes:Number(row.minutes),reason:String(row.reason),reasonEn:row.reasonEn ? String(row.reasonEn) : undefined,reviewQuestionIds:parse(row.reviewQuestionIdsJson,[] as string[]),questionIds:parse(row.questionIdsJson,[] as string[]),focusSkillTag:row.focusSkillTag ? String(row.focusSkillTag) : undefined,questionKind:row.questionKind as PlanTask["questionKind"],locked:bool(row.locked),status:row.status as PlanTask["status"] }));
  }
  async planProposal(): Promise<PlanProposal & { inputRevision?: string }> {
    const row = await this.one(`SELECT id,status,input_revision AS \"inputRevision\",tasks_json AS \"tasksJson\",changes_json AS \"changesJson\",error,updated_at AS \"updatedAt\",plan_date AS \"planDate\" FROM plan_proposals WHERE user_id=$1 AND singleton=1`, [this.userId]);
    if (!row) return { status: "idle", changes: [] };
    return { id:String(row.id),status:row.status as PlanProposal["status"],...(row.planDate ? { planDate:String(row.planDate) } : {}),inputRevision:String(row.inputRevision),...(row.status === "ready" ? { tasks:parse(row.tasksJson,[] as PlanTask[]) } : {}),changes:parse(row.changesJson,[] as PlanProposalChange[]),...(row.error?{error:String(row.error)}:{}),updatedAt:String(row.updatedAt) };
  }
  async beginPlanProposal(inputRevision: string, planDate = this.today()): Promise<string> {
    const id = randomUUID();
    await this.client.query(`INSERT INTO plan_proposals (user_id, singleton,id,status,input_revision,tasks_json,changes_json,error,updated_at,plan_date)
      VALUES ($5, 1,$1,'generating',$2,'[]','[]',NULL,$3,$4) ON CONFLICT (user_id, singleton) DO UPDATE SET id=EXCLUDED.id,status='generating',input_revision=EXCLUDED.input_revision,tasks_json='[]',changes_json='[]',error=NULL,updated_at=EXCLUDED.updated_at,plan_date=EXCLUDED.plan_date`, [id,inputRevision,now(),planDate, this.userId]);
    return id;
  }
  async beginPlanProposalIfIdle(inputRevision: string, planDate: string, options: { retryFailed?: boolean; recoverStaleBefore?: string } = {}): Promise<string | undefined> {
    await this.client.query("BEGIN");
    try {
      await this.client.query(`INSERT INTO plan_proposals (user_id, singleton,id,status,input_revision,tasks_json,changes_json,error,updated_at,plan_date)
        VALUES ($3, 1,$1,'idle','','[]','[]',NULL,$2,NULL) ON CONFLICT (user_id, singleton) DO NOTHING`, [randomUUID(), now(), this.userId]);
      const row = await this.one(`SELECT status, plan_date AS "planDate", updated_at AS "updatedAt" FROM plan_proposals WHERE user_id=$1 AND singleton=1 FOR UPDATE`, [this.userId]);
      if (row && String(row.planDate ?? "") === planDate) {
        const status = String(row.status) as PlanProposal["status"];
        const recover = status === "generating" && options.recoverStaleBefore !== undefined && String(row.updatedAt) < options.recoverStaleBefore;
        const retry = status === "failed" && options.retryFailed === true;
        if (!recover && !retry) { await this.client.query("ROLLBACK"); return undefined; }
      }
      const id = randomUUID();
      await this.client.query(`INSERT INTO plan_proposals (user_id, singleton,id,status,input_revision,tasks_json,changes_json,error,updated_at,plan_date)
        VALUES ($5, 1,$1,'generating',$2,'[]','[]',NULL,$3,$4) ON CONFLICT (user_id, singleton) DO UPDATE SET id=EXCLUDED.id,status='generating',input_revision=EXCLUDED.input_revision,tasks_json='[]',changes_json='[]',error=NULL,updated_at=EXCLUDED.updated_at,plan_date=EXCLUDED.plan_date`, [id,inputRevision,now(),planDate, this.userId]);
      await this.client.query("COMMIT");
      return id;
    } catch (error) { await this.client.query("ROLLBACK"); throw error; }
  }
  async completePlanProposal(id: string, tasks: PlanTask[], changes: PlanProposalChange[]): Promise<boolean> {
    const result = await this.client.query(`UPDATE plan_proposals SET status='ready',tasks_json=$1,changes_json=$2,error=NULL,updated_at=$3 WHERE user_id=$5 AND singleton=1 AND id=$4 AND status='generating'`, [JSON.stringify(tasks),JSON.stringify(changes),now(),id, this.userId]);
    return result.rowCount === 1;
  }
  async failPlanProposal(id: string, message: string): Promise<boolean> {
    const result = await this.client.query(`UPDATE plan_proposals SET status='failed',error=$1,updated_at=$2 WHERE user_id=$4 AND singleton=1 AND id=$3 AND status='generating'`, [message.slice(0,240),now(),id, this.userId]); return result.rowCount === 1;
  }
  async failReadyPlanProposal(id: string, message: string): Promise<boolean> {
    const result = await this.client.query(`UPDATE plan_proposals SET status='failed',error=$1,updated_at=$2 WHERE user_id=$4 AND singleton=1 AND id=$3 AND status='ready'`, [message.slice(0,240),now(),id, this.userId]); return result.rowCount === 1;
  }
  async dismissPlanProposal(id: string): Promise<boolean> {
    const result = await this.client.query(`UPDATE plan_proposals SET status='dismissed',updated_at=$1 WHERE user_id=$3 AND singleton=1 AND id=$2 AND status='ready'`, [now(),id, this.userId]); return result.rowCount === 1;
  }
  async applyPlanProposal(id: string): Promise<boolean> {
    await this.client.query("BEGIN");
    try {
      const proposal = await this.one("SELECT tasks_json,plan_date AS \"planDate\" FROM plan_proposals WHERE user_id=$2 AND singleton=1 AND id=$1 AND status='ready' FOR UPDATE", [id, this.userId]);
      if (!proposal) { await this.client.query("ROLLBACK"); return false; }
      const tasks = parse(proposal.tasks_json, [] as PlanTask[]); const revision = now(); const planDate = String(proposal.planDate ?? this.today());
      if (planDate !== this.today()) throw new StoreError("这份方案不属于今天，请重新加载查看今日计划。");
      // Hold the profile and today's task rows through validation and replacement.
      const profile = await this.one("SELECT daily_minutes FROM profile WHERE id=$1 FOR UPDATE", [this.userId]);
      if (!profile) throw new StoreError("学习档案尚未初始化。");
      await this.client.query("SELECT id FROM plan_tasks WHERE user_id=$2 AND date=$1 FOR UPDATE", [planDate, this.userId]);
      const fixed = (await this.plan(planDate)).filter((task) => task.locked || task.status === "done");
      const error = planReplacementError(tasks, fixed, Number(profile.daily_minutes), planDate);
      if (error) {
        await this.failReadyPlanProposal(id, error);
        await this.client.query("COMMIT");
        return false;
      }
      await this.client.query("UPDATE plan_tasks SET status='expired' WHERE user_id=$2 AND date < $1 AND status='pending'", [planDate, this.userId]);
      await this.client.query("DELETE FROM plan_tasks WHERE user_id=$2 AND date = $1 AND locked=FALSE AND status='pending'", [planDate, this.userId]);
      for (const task of tasks) await this.client.query(`INSERT INTO plan_tasks (user_id, id,date,activity_id,plugin_id,kind,title,description,minutes,reason,review_question_ids_json,question_ids_json,focus_skill_tag,question_kind,locked,status,revision,reason_en)
        VALUES ($15, $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,FALSE,'pending',$14,$16)`, [task.id,task.date,task.activityId,task.pluginId,task.kind,task.title,task.description,task.minutes,task.reason,JSON.stringify(task.reviewQuestionIds ?? []),JSON.stringify(task.questionIds ?? []),task.focusSkillTag ?? null,task.questionKind ?? null,revision, this.userId, task.reasonEn ?? null]);
      const update = await this.client.query("UPDATE plan_proposals SET status='confirmed',updated_at=$1 WHERE user_id=$3 AND singleton=1 AND id=$2 AND status='ready'", [revision,id, this.userId]);
      if (update.rowCount !== 1) { await this.client.query("ROLLBACK"); return false; }
      await this.client.query("COMMIT"); return true;
    } catch (error) { await this.client.query("ROLLBACK"); throw error; }
  }
  async setPlanTask(id: string, changes: { locked?: boolean; status?: "pending" | "done" }): Promise<PlanTask | undefined> {
    if (changes.locked !== undefined) await this.client.query("UPDATE plan_tasks SET locked=$1 WHERE user_id=$3 AND id=$2", [changes.locked,id, this.userId]);
    if (changes.status !== undefined) await this.client.query("UPDATE plan_tasks SET status=$1 WHERE user_id=$3 AND id=$2", [changes.status,id, this.userId]);
    const row = await this.one(`SELECT id,date,activity_id AS "activityId",plugin_id AS "pluginId",kind,title,description,minutes,reason,reason_en AS "reasonEn",
      review_question_ids_json AS "reviewQuestionIdsJson",question_ids_json AS "questionIdsJson",focus_skill_tag AS "focusSkillTag",question_kind AS "questionKind",locked,status
      FROM plan_tasks WHERE user_id=$2 AND id=$1 LIMIT 1`, [id, this.userId]);
    if (!row) return undefined;
    return { id:String(row.id),date:String(row.date),activityId:String(row.activityId),pluginId:row.pluginId as Section,kind:row.kind as PlanTask["kind"],title:String(row.title),description:String(row.description),minutes:Number(row.minutes),reason:String(row.reason),reasonEn:row.reasonEn ? String(row.reasonEn) : undefined,reviewQuestionIds:parse(row.reviewQuestionIdsJson,[] as string[]),questionIds:parse(row.questionIdsJson,[] as string[]),focusSkillTag:row.focusSkillTag ? String(row.focusSkillTag) : undefined,questionKind:row.questionKind as PlanTask["questionKind"],locked:bool(row.locked),status:row.status as PlanTask["status"] };
  }
  async coachReply(conversationId: string, requestId: string): Promise<CoachMessage | undefined> {
    const row = await this.one(`SELECT id, conversation_id AS "conversationId", role, text, created_at AS "createdAt"
      FROM coach_messages WHERE user_id=$1 AND conversation_id=$2 AND id=$3`, [this.userId, conversationId, coachMessageId(requestId, "assistant")]);
    return row as CoachMessage | undefined;
  }
  async saveCoachTurn(conversationId: string, requestId: string, questionId: string, question: string, reply: string): Promise<CoachMessage> {
    const message: CoachMessage = { id: coachMessageId(requestId, "assistant"), conversationId, role: "assistant", text: reply.slice(0, 8000), createdAt: now() };
    try {
      await this.client.query(`INSERT INTO coach_messages (user_id, id, conversation_id, role, text, created_at, question_id)
        VALUES ($1,$2,$3,'user',$4,$5,$6), ($1,$7,$3,'assistant',$8,$5,$6)`,
        [this.userId, coachMessageId(requestId, "user"), conversationId, question, message.createdAt, questionId, message.id, message.text]);
    } catch (error) {
      const existing = await this.coachReply(conversationId, requestId);
      if (existing) return existing;
      throw error;
    }
    return message;
  }
  async coachHistory(conversationId: string): Promise<CoachMessage[]> {
    return (await this.rows(`SELECT id,conversation_id AS "conversationId",role,text,created_at AS "createdAt" FROM coach_messages WHERE user_id=$2 AND conversation_id=$1 ORDER BY created_at DESC, id DESC LIMIT 20`, [conversationId, this.userId])).reverse() as unknown as CoachMessage[];
  }
  async close(): Promise<void> { /* The request-scoped Neon client is closed by its Vercel handler. */ }
}
