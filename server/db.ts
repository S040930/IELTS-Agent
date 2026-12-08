import { MEMORY_LIMIT, speakingMemory, type LearningMemory } from "../src/shared/memory.js";
import type { MockAssessmentResult, SpeakingSessionRecord, SpeakingSessionSummary } from "../src/shared/speaking.js";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type {
  Activity,
  ActivityMode,
  AnswerDraft,
  AttemptResult,
  CoachMessage,
  LearnerProfile,
  PlanTask,
  PlanProposal,
  PlanProposalChange,
  QuestionResult,
  Section,
  SkillEvidence,
} from "../src/shared/domain.js";
import { StoreError } from "./store-error.js";
import { planReplacementError } from "../src/shared/plan-rules.js";
import { examDeadline, type ExamTiming } from "../src/shared/domain.js";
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

const utcNow = () => new Date().toISOString();

type DraftRow = {
  id: string;
  activity_id: string;
  mode: ActivityMode;
  answers_json: string;
  hinted_json: string;
  started_at: string;
  updated_at: string;
  status: string;
  interruption: string | null;
  task_id: string | null;
  review_question_ids_json: string;
  question_ids_json: string;
  question_time_seconds_json: string;
  client_revision: number;
  exam_timing_json: string | null;
};

type AttemptRow = {
  id: string;
  activity_id: string;
  plugin_id: Section;
  mode: ActivityMode;
  answers_json: string;
  hinted_json: string;
  started_at: string;
  submitted_at: string;
  score: number;
  total: number;
  responses_json: string;
  question_time_seconds_json: string;
  sample: number;
  exam_timing_json: string | null;
};

export class LearningStore {
  readonly database: DatabaseSync;

  saveSpeaking(record: SpeakingSessionRecord): void {
    this.database.exec("BEGIN IMMEDIATE");
    try {
      const result = this.database.prepare(`INSERT INTO speaking_sessions (id, part, topic, ended_at, record_json)
        VALUES (?, ?, ?, ?, ?) ON CONFLICT (id) DO NOTHING`).run(record.id, record.part, record.topic, record.endedAt, JSON.stringify(record));
      const memory = speakingMemory(record);
      if (result.changes && memory && this.memoryAutoSave() && this.memoryCount() < MEMORY_LIMIT) this.writeMemory(memory);
      this.database.exec("COMMIT");
    } catch (error) { this.database.exec("ROLLBACK"); throw error; }
  }

  memories(): LearningMemory[] {
    return this.database.prepare("SELECT record_json FROM learning_memories WHERE user_id=? ORDER BY json_extract(record_json, '$.updatedAt') DESC, id LIMIT 100").all(this.learnerId)
      .map(row => JSON.parse(String(row.record_json)) as LearningMemory);
  }

  private memoryCount(): number {
    return Number(this.database.prepare("SELECT count(*) AS count FROM learning_memories WHERE user_id=?").get(this.learnerId)!.count);
  }

  memoryAutoSave(): boolean {
    return this.database.prepare("SELECT enabled FROM memory_settings WHERE user_id=?").get(this.learnerId)?.enabled !== 0;
  }

  setMemoryAutoSave(enabled: boolean): void {
    this.database.prepare("INSERT INTO memory_settings (user_id, enabled) VALUES (?,?) ON CONFLICT (user_id) DO UPDATE SET enabled=excluded.enabled").run(this.learnerId, Number(enabled));
  }

  saveMemory(memory: LearningMemory): void {
    this.database.exec("BEGIN IMMEDIATE");
    try {
      const existing = this.database.prepare("SELECT id FROM learning_memories WHERE user_id=? AND id=?").get(this.learnerId, memory.id);
      if (!existing && this.memoryCount() >= MEMORY_LIMIT) throw new StoreError("学习记忆已达 100 条，请先删除不再需要的记忆。");
      this.writeMemory(memory);
      this.database.exec("COMMIT");
    } catch (error) { this.database.exec("ROLLBACK"); throw error; }
  }

  private writeMemory(memory: LearningMemory): void {
    this.database.prepare(`INSERT INTO learning_memories (user_id,id,record_json) VALUES (?,?,?)
      ON CONFLICT (user_id,id) DO UPDATE SET record_json=excluded.record_json`).run(this.learnerId, memory.id, JSON.stringify(memory));
  }

  deleteMemory(id: string): void {
    this.database.prepare("DELETE FROM learning_memories WHERE user_id=? AND id=?").run(this.learnerId, id);
  }

  speakingHistory(): SpeakingSessionSummary[] {
    return this.database.prepare('SELECT id, part, topic, ended_at AS "endedAt" FROM speaking_sessions ORDER BY ended_at DESC, id').all() as unknown as SpeakingSessionSummary[];
  }

  speakingRecord(id: string): SpeakingSessionRecord | undefined {
    const row = this.database.prepare("SELECT record_json FROM speaking_sessions WHERE id=?").get(id);
    return row ? JSON.parse(String(row.record_json)) : undefined;
  }

  deleteSpeaking(id: string): boolean {
    const result = this.database.prepare("DELETE FROM speaking_sessions WHERE id=?").run(id);
    return Number(result.changes) === 1;
  }

  private speakingMockExamRow(row: Record<string, unknown>): SpeakingMockExamRecord {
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

  speakingMockExam(examId: string): SpeakingMockExamRecord | undefined {
    const row = this.database.prepare("SELECT * FROM speaking_mock_exams WHERE user_id=? AND exam_id=?")
      .get(this.learnerId, examId) as Record<string, unknown> | undefined;
    return row ? this.speakingMockExamRow(row) : undefined;
  }

  reserveSpeakingMockBatch(examId: string, batch: {
    index: number; bytes: number; sampleIds: string[];
  }, now: string, limits: { maxExamBytes: number; maxUserBytes: number; maxGlobalBytes: number }): ReserveSpeakingMockResult {
    this.database.exec("BEGIN IMMEDIATE");
    try {
      const row = this.database.prepare("SELECT * FROM speaking_mock_exams WHERE user_id=? AND exam_id=?")
        .get(this.learnerId, examId) as Record<string, unknown> | undefined;
      const existing = row ? this.speakingMockExamRow(row) : undefined;
      if (existing?.status === "abandoned") { this.database.exec("ROLLBACK"); return { status: "expired" }; }
      if (existing && (existing.status === "completed" || existing.status === "assessing")) {
        this.database.exec("ROLLBACK");
        return { status: "busy" };
      }
      const batches = (existing?.batches ?? []).filter(item => item.index !== batch.index);
      batches.push({ index: batch.index, bytes: batch.bytes, sampleIds: [...batch.sampleIds], stored: false });
      batches.sort((left, right) => left.index - right.index);
      const clipCount = batches.reduce((sum, item) => sum + item.sampleIds.length, 0);
      const totalBytes = batches.reduce((sum, item) => sum + item.bytes, 0);
      if (batches.length > SPEAKING_MOCK_LIMITS.maxBatches || clipCount > SPEAKING_MOCK_LIMITS.maxClips ||
          totalBytes > limits.maxExamBytes) {
        this.database.exec("ROLLBACK");
        return { status: "over_limit", scope: "exam" };
      }
      const active = "('uploading','assessing','failed','abandoned')";
      const userRow = this.database.prepare(`SELECT COALESCE(SUM(total_bytes),0) AS bytes FROM speaking_mock_exams
        WHERE user_id=? AND status IN ${active}`).get(this.learnerId) as { bytes: number };
      const globalRow = this.database.prepare(`SELECT COALESCE(SUM(total_bytes),0) AS bytes FROM speaking_mock_exams
        WHERE status IN ${active}`).get() as { bytes: number };
      const userBytes = Number(userRow.bytes) - (existing?.totalBytes ?? 0) + totalBytes;
      const globalBytes = Number(globalRow.bytes) - (existing?.totalBytes ?? 0) + totalBytes;
      if (userBytes > limits.maxUserBytes) { this.database.exec("ROLLBACK"); return { status: "over_limit", scope: "user" }; }
      if (globalBytes > limits.maxGlobalBytes) { this.database.exec("ROLLBACK"); return { status: "over_limit", scope: "global" }; }
      if (existing) {
        this.database.prepare(`UPDATE speaking_mock_exams SET status='uploading', batches_json=?, clip_count=?,
          total_bytes=?, updated_at=?, claimed_at=NULL, error=NULL WHERE user_id=? AND exam_id=?`)
          .run(JSON.stringify(batches), clipCount, totalBytes, now, this.learnerId, examId);
      } else {
        this.database.prepare(`INSERT INTO speaking_mock_exams
          (user_id, exam_id, status, batches_json, clip_count, total_bytes, created_at, updated_at)
          VALUES (?, ?, 'uploading', ?, ?, ?, ?, ?)`)
          .run(this.learnerId, examId, JSON.stringify(batches), clipCount, totalBytes, now, now);
      }
      const saved = this.speakingMockExam(examId)!;
      this.database.exec("COMMIT");
      return { status: "ok", exam: saved };
    } catch (error) {
      this.database.exec("ROLLBACK");
      throw error;
    }
  }

  markSpeakingMockBatchStored(examId: string, index: number, now: string): void {
    this.database.exec("BEGIN IMMEDIATE");
    try {
      const row = this.database.prepare("SELECT * FROM speaking_mock_exams WHERE user_id=? AND exam_id=?")
        .get(this.learnerId, examId) as Record<string, unknown> | undefined;
      if (!row) { this.database.exec("ROLLBACK"); return; }
      const record = this.speakingMockExamRow(row);
      let changed = false;
      const batches = record.batches.map(item => {
        if (item.index !== index || item.stored) return item;
        changed = true;
        return { ...item, stored: true };
      });
      if (!changed) { this.database.exec("ROLLBACK"); return; }
      this.database.prepare("UPDATE speaking_mock_exams SET batches_json=?, updated_at=? WHERE user_id=? AND exam_id=?")
        .run(JSON.stringify(batches), now, this.learnerId, examId);
      this.database.exec("COMMIT");
    } catch (error) {
      this.database.exec("ROLLBACK");
      throw error;
    }
  }

  removeSpeakingMockBatch(examId: string, index: number, now: string): void {
    this.database.exec("BEGIN IMMEDIATE");
    try {
      const row = this.database.prepare("SELECT * FROM speaking_mock_exams WHERE user_id=? AND exam_id=?")
        .get(this.learnerId, examId) as Record<string, unknown> | undefined;
      if (!row) { this.database.exec("ROLLBACK"); return; }
      const record = this.speakingMockExamRow(row);
      const batches = record.batches.filter(item => item.index !== index);
      const clipCount = batches.reduce((sum, item) => sum + item.sampleIds.length, 0);
      const totalBytes = batches.reduce((sum, item) => sum + item.bytes, 0);
      this.database.prepare(`UPDATE speaking_mock_exams SET batches_json=?, clip_count=?, total_bytes=?, updated_at=?
        WHERE user_id=? AND exam_id=?`).run(JSON.stringify(batches), clipCount, totalBytes, now, this.learnerId, examId);
      this.database.exec("COMMIT");
    } catch (error) {
      this.database.exec("ROLLBACK");
      throw error;
    }
  }

  claimSpeakingMockAssessment(examId: string, manifestHash: string, now: string, staleBefore: string): ClaimSpeakingMockResult {
    this.database.exec("BEGIN IMMEDIATE");
    try {
      const row = this.database.prepare("SELECT * FROM speaking_mock_exams WHERE user_id=? AND exam_id=?")
        .get(this.learnerId, examId) as Record<string, unknown> | undefined;
      if (!row) { this.database.exec("ROLLBACK"); return { status: "expired" }; }
      const record = this.speakingMockExamRow(row);
      if (record.status === "abandoned") { this.database.exec("ROLLBACK"); return { status: "expired" }; }
      if (record.manifestHash && record.manifestHash !== manifestHash) {
        this.database.exec("ROLLBACK");
        return { status: "conflict" };
      }
      if (record.status === "completed") {
        this.database.exec("ROLLBACK");
        return { status: "completed", exam: record };
      }
      if (record.status === "assessing" && record.claimedAt && record.claimedAt >= staleBefore) {
        this.database.exec("ROLLBACK");
        return { status: "busy" };
      }
      this.database.prepare(`UPDATE speaking_mock_exams SET status='assessing', claimed_at=?, updated_at=?,
        manifest_hash=COALESCE(manifest_hash, ?), error=NULL WHERE user_id=? AND exam_id=?`)
        .run(now, now, manifestHash, this.learnerId, examId);
      this.database.exec("COMMIT");
      return { status: "claimed" };
    } catch (error) {
      this.database.exec("ROLLBACK");
      throw error;
    }
  }

  completeSpeakingMockAssessment(examId: string, result: MockAssessmentResult, model: string,
    usage: MeasuredUsage, now: string): void {
    this.database.prepare(`UPDATE speaking_mock_exams SET status='completed', result_json=?, model=?, usage_json=?,
      updated_at=?, error=NULL WHERE user_id=? AND exam_id=?`)
      .run(JSON.stringify(result), model, JSON.stringify(usage), now, this.learnerId, examId);
  }

  failSpeakingMockAssessment(examId: string, error: string, now: string): void {
    this.database.prepare(`UPDATE speaking_mock_exams SET status='failed', error=?, updated_at=?, claimed_at=NULL
      WHERE user_id=? AND exam_id=?`).run(error.slice(0, 1000), now, this.learnerId, examId);
  }

  abandonSpeakingMockExam(examId: string, now: string): void {
    this.database.prepare(`UPDATE speaking_mock_exams SET status='abandoned', updated_at=?, claimed_at=NULL
      WHERE user_id=? AND exam_id=?`).run(now, this.learnerId, examId);
  }

  deleteSpeakingMockExam(examId: string): void {
    this.database.prepare("DELETE FROM speaking_mock_exams WHERE user_id=? AND exam_id=?").run(this.learnerId, examId);
  }

  speakingMockActiveBytesGlobal(): number {
    const row = this.database.prepare(`SELECT COALESCE(SUM(total_bytes),0) AS bytes FROM speaking_mock_exams
      WHERE status IN ('uploading','assessing','failed','abandoned')`).get() as { bytes: number };
    return Number(row.bytes);
  }

  expiredSpeakingMockExams(cutoff: string, statuses: readonly SpeakingMockExamStatus[], limit: number): Array<{
    userId: string; examId: string; status: SpeakingMockExamStatus;
  }> {
    if (!statuses.length) return [];
    const placeholders = statuses.map(() => "?").join(",");
    const rows = this.database.prepare(`SELECT user_id, exam_id, status FROM speaking_mock_exams
      WHERE status IN (${placeholders}) AND updated_at < ? ORDER BY updated_at LIMIT ?`)
      .all(...statuses, cutoff, limit) as Array<{ user_id: string; exam_id: string; status: SpeakingMockExamStatus }>;
    return rows.map(row => ({ userId: row.user_id, examId: row.exam_id, status: row.status }));
  }

  constructor(databasePath: string, private readonly learnerId = "local-learner") {
    mkdirSync(dirname(databasePath), { recursive: true });
    this.database = new DatabaseSync(databasePath);
    this.database.exec("PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;");
    this.database.exec(`
      CREATE TABLE IF NOT EXISTS memory_settings (user_id TEXT PRIMARY KEY, enabled INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS learning_memories (
        user_id TEXT NOT NULL, id TEXT NOT NULL, record_json TEXT NOT NULL,
        PRIMARY KEY (user_id, id)
      );
      CREATE TABLE IF NOT EXISTS profile (
        id TEXT PRIMARY KEY, target_listening REAL NOT NULL, target_reading REAL NOT NULL,
        exam_date TEXT NOT NULL, daily_minutes INTEGER NOT NULL, updated_at TEXT NOT NULL,
        setup_complete INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS imported_activities (
        id TEXT PRIMARY KEY, plugin_id TEXT NOT NULL, activity_json TEXT NOT NULL, imported_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS drafts (
        id TEXT PRIMARY KEY, activity_id TEXT NOT NULL, mode TEXT NOT NULL, answers_json TEXT NOT NULL,
        hinted_json TEXT NOT NULL, started_at TEXT NOT NULL, updated_at TEXT NOT NULL,
        status TEXT NOT NULL, interruption TEXT, task_id TEXT, review_question_ids_json TEXT NOT NULL DEFAULT '[]',
        question_ids_json TEXT NOT NULL DEFAULT '[]', question_time_seconds_json TEXT NOT NULL DEFAULT '{}',
        client_revision INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS attempts (
        id TEXT PRIMARY KEY, activity_id TEXT NOT NULL, plugin_id TEXT NOT NULL, mode TEXT NOT NULL,
        answers_json TEXT NOT NULL, hinted_json TEXT NOT NULL, started_at TEXT NOT NULL,
        submitted_at TEXT NOT NULL, score INTEGER NOT NULL, total INTEGER NOT NULL,
        responses_json TEXT NOT NULL, sample INTEGER NOT NULL, question_time_seconds_json TEXT NOT NULL DEFAULT '{}'
      );
      CREATE TABLE IF NOT EXISTS speaking_sessions (
        id TEXT PRIMARY KEY, part INTEGER NOT NULL, topic TEXT NOT NULL, ended_at TEXT NOT NULL, record_json TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS speaking_recent ON speaking_sessions(ended_at);
      CREATE TABLE IF NOT EXISTS speaking_mock_exams (
        user_id TEXT NOT NULL, exam_id TEXT NOT NULL, status TEXT NOT NULL,
        batches_json TEXT NOT NULL DEFAULT '[]', clip_count INTEGER NOT NULL DEFAULT 0,
        total_bytes INTEGER NOT NULL DEFAULT 0, manifest_hash TEXT, result_json TEXT,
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
        focus_skill_tag TEXT, question_kind TEXT, locked INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'pending',
        revision TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS plan_proposals (
        singleton INTEGER PRIMARY KEY CHECK (singleton = 1), id TEXT NOT NULL,
        status TEXT NOT NULL, input_revision TEXT NOT NULL, tasks_json TEXT NOT NULL,
        changes_json TEXT NOT NULL, error TEXT, updated_at TEXT NOT NULL, plan_date TEXT
      );
      CREATE TABLE IF NOT EXISTS coach_messages (
        id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL, role TEXT NOT NULL,
        text TEXT NOT NULL, created_at TEXT NOT NULL, question_id TEXT
      );
      CREATE INDEX IF NOT EXISTS coach_messages_recent ON coach_messages(conversation_id, created_at);
      CREATE INDEX IF NOT EXISTS plan_by_date ON plan_tasks(date, status);
      CREATE INDEX IF NOT EXISTS attempts_recent ON attempts(submitted_at);
    `);
    const ensureColumn = (table: string, column: string, definition: string) => {
      const columns = this.database.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
      if (!columns.some((item) => item.name === column)) this.database.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
    };
    ensureColumn("drafts", "question_ids_json", "TEXT NOT NULL DEFAULT '[]'");
    ensureColumn("drafts", "question_time_seconds_json", "TEXT NOT NULL DEFAULT '{}' ");
    ensureColumn("drafts", "client_revision", "INTEGER NOT NULL DEFAULT 0");
    ensureColumn("attempts", "question_time_seconds_json", "TEXT NOT NULL DEFAULT '{}' ");
    ensureColumn("drafts", "exam_timing_json", "TEXT");
    ensureColumn("attempts", "exam_timing_json", "TEXT");
    ensureColumn("plan_tasks", "question_ids_json", "TEXT NOT NULL DEFAULT '[]'");
    ensureColumn("plan_tasks", "focus_skill_tag", "TEXT");
    ensureColumn("plan_tasks", "question_kind", "TEXT");
    ensureColumn("plan_tasks", "reason_en", "TEXT");
    ensureColumn("plan_proposals", "plan_date", "TEXT");
    // Legacy seven-day tasks have no selected question IDs, so they cannot be safely resumed as adaptive units.
    this.database.prepare("UPDATE plan_tasks SET status='expired' WHERE status='pending' AND question_ids_json='[]'").run();
    this.database.prepare(`INSERT OR IGNORE INTO profile
      (id, target_listening, target_reading, exam_date, daily_minutes, updated_at, setup_complete)
      VALUES (?, 7, 7, ?, 45, ?, 0)`)
      .run(this.learnerId, this.defaultExamDate(), utcNow());
  }

  private defaultExamDate(): string {
    const date = new Date();
    date.setDate(date.getDate() + 60);
    return date.toISOString().slice(0, 10);
  }

  profile(): LearnerProfile {
    const row = this.database.prepare("SELECT * FROM profile WHERE id=?").get(this.learnerId) as {
      id: string; target_listening: number; target_reading: number; exam_date: string; daily_minutes: number; updated_at: string; setup_complete: number;
    };
    return { id: row.id, targetListening: row.target_listening, targetReading: row.target_reading, examDate: row.exam_date, dailyMinutes: row.daily_minutes, updatedAt: row.updated_at, setupComplete: Boolean(row.setup_complete) };
  }

  saveProfile(input: Pick<LearnerProfile, "targetListening" | "targetReading" | "examDate" | "dailyMinutes">): LearnerProfile {
    this.database.prepare(`UPDATE profile SET target_listening=?, target_reading=?, exam_date=?, daily_minutes=?, updated_at=?, setup_complete=1 WHERE id=?`)
      .run(input.targetListening, input.targetReading, input.examDate, input.dailyMinutes, utcNow(), this.learnerId);
    return this.profile();
  }

  importedActivities(): Activity[] {
    return (this.database.prepare("SELECT activity_json FROM imported_activities ORDER BY imported_at DESC").all() as Array<{ activity_json: string }>).map((row) => JSON.parse(row.activity_json) as Activity);
  }

  importActivities(activities: Activity[]): number {
    this.database.exec("BEGIN IMMEDIATE;");
    try {
      const insert = this.database.prepare("INSERT OR REPLACE INTO imported_activities (id, plugin_id, activity_json, imported_at) VALUES (?, ?, ?, ?)");
      const time = utcNow();
      for (const activity of activities) insert.run(activity.id, activity.pluginId, JSON.stringify(activity), time);
      this.database.exec("COMMIT;");
      return activities.length;
    } catch (error) {
      this.database.exec("ROLLBACK;");
      throw error;
    }
  }

  saveMockPaper(activity: Activity): void {
    this.database.prepare("INSERT INTO mock_papers (id, activity_json, created_at) VALUES (?, ?, ?)").run(activity.id, JSON.stringify(activity), utcNow());
  }

  mockPaper(id: string): Activity | undefined {
    const row = this.database.prepare("SELECT activity_json FROM mock_papers WHERE id=?").get(id) as { activity_json: string } | undefined;
    return row ? JSON.parse(row.activity_json) as Activity : undefined;
  }

  startAttempt(activityId: string, mode: ActivityMode, taskId?: string, reviewQuestionIds?: string[], questionIds?: string[], examTiming?: ExamTiming): AnswerDraft {
    const now = utcNow();
    const id = crypto.randomUUID();
    const selectedIds = questionIds ?? reviewQuestionIds ?? [];
    this.database.prepare("INSERT INTO drafts (id, activity_id, mode, answers_json, hinted_json, started_at, updated_at, status, interruption, task_id, review_question_ids_json, question_ids_json, question_time_seconds_json, exam_timing_json) VALUES (?, ?, ?, '{}', '[]', ?, ?, 'in_progress', NULL, ?, ?, ?, '{}', ?)")
      .run(id, activityId, mode, now, now, taskId ?? null, JSON.stringify(reviewQuestionIds ?? []), JSON.stringify(selectedIds), examTiming ? JSON.stringify(examTiming) : null);
    return { attemptId: id, activityId, ...(taskId ? { taskId } : {}), ...(selectedIds.length ? { questionIds: selectedIds } : {}), ...(reviewQuestionIds?.length ? { reviewQuestionIds } : {}), mode, answers: {}, questionTimeSeconds: {}, saveRevision: 0, hintedQuestionIds: [], startedAt: now, updatedAt: now, ...(examTiming ? { examTiming, deadlineAt: examDeadline(now, examTiming) } : {}) };
  }

  draft(attemptId: string): AnswerDraft | undefined {
    const row = this.database.prepare("SELECT * FROM drafts WHERE id=? AND status='in_progress'").get(attemptId) as DraftRow | undefined;
    return row ? this.toDraft(row) : undefined;
  }

  draftForActivity(activityId: string): AnswerDraft | undefined {
    const row = this.database.prepare("SELECT * FROM drafts WHERE activity_id=? AND status='in_progress' ORDER BY updated_at DESC LIMIT 1").get(activityId) as DraftRow | undefined;
    return row ? this.toDraft(row) : undefined;
  }

  private toDraft(row: DraftRow): AnswerDraft {
    const examTiming = parse<ExamTiming | undefined>(row.exam_timing_json, undefined);
    const questionIds = parse(row.question_ids_json, [] as string[]);
    return { ...(examTiming ? { examTiming, deadlineAt: examDeadline(row.started_at, examTiming) } : {}), attemptId: row.id, activityId: row.activity_id, ...(row.task_id ? { taskId: row.task_id } : {}), ...(questionIds.length ? { questionIds } : {}), reviewQuestionIds: parse(row.review_question_ids_json, []), mode: row.mode, answers: parse(row.answers_json, {}), questionTimeSeconds: parse(row.question_time_seconds_json, {} as Record<string, number>), saveRevision: Number(row.client_revision ?? 0), hintedQuestionIds: parse(row.hinted_json, []), startedAt: row.started_at, updatedAt: row.updated_at, ...(row.interruption ? { interruption: row.interruption } : {}) };
  }

  saveDraft(attemptId: string, answers: Record<string, string>, questionTimeSeconds: Record<string, number> | undefined, revision: number): AnswerDraft {
    if (!Number.isSafeInteger(revision) || revision <= 0) throw new StoreError("草稿保存版本无效。", 409);
    for (const [key, value] of Object.entries(answers)) {
      if (key.length > 64 || value.length > 1000) throw new Error("作答内容超出长度限制");
    }
    const current = this.draft(attemptId);
    if (!current) throw new StoreError("这份练习已提交或已结束。", 409);
    const requestedTimes = questionTimeSeconds === undefined ? {} : Object.fromEntries(Object.entries(questionTimeSeconds).filter(([key, value]) => key.length <= 64 && Number.isFinite(value) && value >= 0 && value <= 86_400));
    const times = { ...(current.questionTimeSeconds ?? {}) };
    for (const [key, value] of Object.entries(requestedTimes)) times[key] = Math.max(times[key] ?? 0, value);
    this.database.prepare("UPDATE drafts SET answers_json=?, question_time_seconds_json=?, client_revision=?, updated_at=? WHERE id=? AND status='in_progress' AND client_revision < ?")
      .run(JSON.stringify(answers), JSON.stringify(times), revision, utcNow(), attemptId, revision);
    const draft = this.draft(attemptId);
    if (!draft) throw new StoreError("这份练习已提交或已结束。", 409);
    return draft;
  }

  addHint(attemptId: string, questionId: string): AnswerDraft {
    const draft = this.draft(attemptId);
    if (!draft) throw new StoreError("这份练习已提交或已结束。", 409);
    const hinted = [...new Set([...draft.hintedQuestionIds, questionId])];
    this.database.prepare("UPDATE drafts SET hinted_json=?, updated_at=? WHERE id=?")
      .run(JSON.stringify(hinted), utcNow(), attemptId);
    return this.draft(attemptId)!;
  }

  markInterrupted(attemptId: string, reason: string): void {
    this.database.prepare("UPDATE drafts SET interruption=?, updated_at=? WHERE id=? AND status='in_progress'")
      .run(reason.slice(0, 240), utcNow(), attemptId);
  }

  abandonAttempt(attemptId: string): void {
    const result = this.database.prepare("UPDATE drafts SET status='abandoned', updated_at=? WHERE id=? AND status='in_progress'")
      .run(utcNow(), attemptId);
    if (result.changes === 1) return;
    if (!this.database.prepare("SELECT 1 FROM drafts WHERE id=? AND status='abandoned'").get(attemptId)) {
      throw new StoreError("这份练习已结束或找不到记录。", 404);
    }
  }

  submitDraft(draft: AnswerDraft, activity: Activity, responses: QuestionResult[]): AttemptResult {
    if (draft.mode !== "mock" && draft.mode !== "review" && draft.mode !== "practice") throw new Error("练习模式无效");
    const submittedAt = utcNow();
    const result: AttemptResult = { ...draft, pluginId: activity.pluginId, submittedAt, score: responses.filter((r) => r.correct).length, total: responses.length, responses, sample: activity.sample };
    this.database.exec("BEGIN IMMEDIATE;");
    try {
      const claimed = this.database.prepare("UPDATE drafts SET status='submitted', updated_at=? WHERE id=? AND status='in_progress'")
        .run(submittedAt, draft.attemptId);
      if (claimed.changes !== 1) {
        const existing = this.attempt(draft.attemptId);
        if (!existing) throw new StoreError("这份练习已提交或已结束。");
        this.database.exec("COMMIT;");
        return existing;
      }
      this.database.prepare(`INSERT INTO attempts (id,activity_id,plugin_id,mode,answers_json,hinted_json,started_at,submitted_at,score,total,responses_json,sample,question_time_seconds_json,exam_timing_json)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
        .run(result.attemptId, result.activityId, result.pluginId, result.mode, JSON.stringify(result.answers), JSON.stringify(result.hintedQuestionIds), result.startedAt, result.submittedAt, result.score, result.total, JSON.stringify(result.responses), Number(result.sample), JSON.stringify(result.questionTimeSeconds ?? {}), result.examTiming ? JSON.stringify(result.examTiming) : null);
      const upsert = this.database.prepare(`INSERT INTO review_schedule
        (question_id, activity_id, plugin_id, streak, interval_days, due_date, last_result, last_seen)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(question_id) DO UPDATE SET
          streak=CASE WHEN excluded.last_result='correct' THEN review_schedule.streak+1 ELSE 0 END,
          interval_days=excluded.interval_days, due_date=excluded.due_date,
          last_result=excluded.last_result, last_seen=excluded.last_seen, activity_id=excluded.activity_id`);
      for (const response of responses) {
        const prior = this.database.prepare("SELECT streak FROM review_schedule WHERE question_id=?").get(response.questionId) as { streak: number } | undefined;
        if (!prior && result.mode !== "review" && response.correct && response.independent) continue;
        const independentCorrect = response.correct && response.independent;
        const streak = independentCorrect ? (prior?.streak ?? 0) + 1 : 0;
        const interval = independentCorrect ? [1, 3, 7, 14][Math.min(Math.max(streak - 1, 0), 3)] : 1;
        const lastResult = independentCorrect ? "correct" : response.correct ? "hinted" : "incorrect";
        upsert.run(response.questionId, response.materialId, result.pluginId, streak, interval, this.dateAfter(interval), lastResult, submittedAt);
      }
      if (draft.taskId) this.database.prepare("UPDATE plan_tasks SET status='done' WHERE id=?").run(draft.taskId);
      this.database.exec("COMMIT;");
    } catch (error) {
      this.database.exec("ROLLBACK;");
      throw error;
    }
    return result;
  }

  private toAttempt(row: AttemptRow): AttemptResult {
    const examTiming = parse<ExamTiming | undefined>(row.exam_timing_json, undefined);
    const responses = parse(row.responses_json, [] as QuestionResult[]);
    const questionIds = [...new Set(responses.map((response) => response.questionId))];
    const draft: AnswerDraft = { ...(examTiming ? { examTiming, deadlineAt: examDeadline(row.started_at, examTiming) } : {}), attemptId: row.id, activityId: row.activity_id, mode: row.mode, ...(questionIds.length ? { questionIds } : {}), answers: parse(row.answers_json, {}), questionTimeSeconds: parse(row.question_time_seconds_json, {} as Record<string, number>), hintedQuestionIds: parse(row.hinted_json, []), startedAt: row.started_at, updatedAt: row.submitted_at };
    return { ...draft, pluginId: row.plugin_id, submittedAt: row.submitted_at, score: row.score, total: row.total, responses, sample: Boolean(row.sample) };
  }

  attempt(attemptId: string): AttemptResult | undefined {
    const row = this.database.prepare("SELECT * FROM attempts WHERE id=?").get(attemptId) as AttemptRow | undefined;
    return row ? this.toAttempt(row) : undefined;
  }

  saveCause(attemptId: string, questionId: string, skillTag: string, cause: string): void {
    this.database.prepare("INSERT INTO causes (id, attempt_id, question_id, skill_tag, cause, confirmed_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(crypto.randomUUID(), attemptId, questionId, skillTag, cause.slice(0, 120), utcNow());
  }

  evidence(): SkillEvidence[] {
    const attempts = this.database.prepare(`SELECT plugin_id, responses_json, question_time_seconds_json, submitted_at
      FROM attempts WHERE mode <> 'review' ORDER BY submitted_at ASC`).iterate() as unknown as Iterable<EvidenceAttemptRow>;
    const causes = this.database.prepare(`SELECT question_id, skill_tag, cause, confirmed_at
      FROM causes ORDER BY confirmed_at DESC`).iterate() as unknown as Iterable<EvidenceCauseRow>;
    return buildSkillEvidence(attempts, causes);
  }

  attemptedQuestionIds(): string[] {
    const rows = this.database.prepare("SELECT mode, responses_json FROM attempts ORDER BY submitted_at ASC").all() as Array<{ mode: ActivityMode; responses_json: string }>;
    const ids = new Set<string>();
    for (const row of rows) if (row.mode !== "review") for (const response of parse(row.responses_json, [] as QuestionResult[])) if (response.independent) ids.add(response.questionId);
    return [...ids];
  }

  questionTimingSamples(): Array<{ questionId: string; seconds: number; submittedAt: string }> {
    const rows = this.database.prepare("SELECT mode, responses_json, question_time_seconds_json, submitted_at FROM attempts ORDER BY submitted_at ASC").all() as Array<{ mode: ActivityMode; responses_json: string; question_time_seconds_json: string; submitted_at: string }>;
    const seen = new Set<string>();
    const samples: Array<{ questionId: string; seconds: number; submittedAt: string }> = [];
    for (const row of rows) {
      if (row.mode === "review") continue;
      const times = parse(row.question_time_seconds_json, {} as Record<string, number>);
      for (const response of parse(row.responses_json, [] as QuestionResult[])) {
        const seconds = times[response.questionId];
        if (!response.independent || seen.has(response.questionId) || !Number.isFinite(seconds) || seconds <= 0 || seconds > 86_400) continue;
        samples.push({ questionId: response.questionId, seconds, submittedAt: row.submitted_at });
        seen.add(response.questionId);
      }
    }
    return samples;
  }

  attempts(limit = 40): AttemptResult[] {
    const rows = this.database.prepare("SELECT * FROM attempts ORDER BY submitted_at DESC LIMIT ?").all(limit) as AttemptRow[];
    return rows.map((row) => this.toAttempt(row));
  }

  attemptsBySection(section: Section, limit = 200): AttemptResult[] {
    const rows = this.database.prepare("SELECT * FROM attempts WHERE plugin_id=? ORDER BY submitted_at DESC LIMIT ?").all(section, limit) as AttemptRow[];
    return rows.map((row) => this.toAttempt(row));
  }

  deleteAttempt(attemptId: string): AttemptResult | undefined {
    this.database.exec("BEGIN IMMEDIATE;");
    try {
      const row = this.database.prepare("SELECT * FROM attempts WHERE id=?").get(attemptId) as AttemptRow | undefined;
      if (!row) {
        this.database.exec("ROLLBACK;");
        return undefined;
      }
      const deleted = this.toAttempt(row);
      const affectedIds = new Set(deleted.responses.map((response) => response.questionId));
      this.database.prepare("DELETE FROM attempts WHERE id=?").run(attemptId);
      this.database.prepare("DELETE FROM causes WHERE attempt_id=?").run(attemptId);
      this.database.prepare("DELETE FROM drafts WHERE id=?").run(attemptId);
      this.database.prepare("DELETE FROM coach_messages WHERE conversation_id=?").run(`coach-${attemptId}`);
      if (affectedIds.size) {
        const removeReview = this.database.prepare("DELETE FROM review_schedule WHERE question_id=?");
        for (const questionId of affectedIds) removeReview.run(questionId);
        const remaining = this.database.prepare(
          "SELECT activity_id, plugin_id, mode, submitted_at, responses_json FROM attempts ORDER BY submitted_at ASC",
        ).iterate() as unknown as Iterable<ReviewAttemptRow>;
        const entries = rebuildReviewScheduleEntries(affectedIds, remaining);
        const upsert = this.database.prepare(`INSERT INTO review_schedule
          (question_id, activity_id, plugin_id, streak, interval_days, due_date, last_result, last_seen)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
        for (const entry of entries) {
          upsert.run(entry.questionId, entry.activityId, entry.pluginId, entry.streak, entry.intervalDays, entry.dueDate, entry.lastResult, entry.lastSeen);
        }
      }
      this.database.exec("COMMIT;");
      return deleted;
    } catch (error) {
      this.database.exec("ROLLBACK;");
      throw error;
    }
  }

  reviews(today = this.today()): Array<{ questionId: string; activityId: string; pluginId: Section; dueDate: string; lastResult: string; streak: number }> {
    return this.database.prepare("SELECT question_id AS questionId, activity_id AS activityId, plugin_id AS pluginId, due_date AS dueDate, last_result AS lastResult, streak FROM review_schedule WHERE due_date<=? ORDER BY due_date").all(today) as Array<{ questionId: string; activityId: string; pluginId: Section; dueDate: string; lastResult: string; streak: number }>;
  }

  dueReviewCount(): number {
    return Number((this.database.prepare("SELECT COUNT(*) AS count FROM review_schedule WHERE due_date<=?").get(this.today()) as { count: number }).count);
  }

  savePlan(tasks: PlanTask[], revision: string): void {
    this.database.exec("BEGIN IMMEDIATE;");
    try {
      const existing = this.database.prepare("SELECT id FROM plan_tasks WHERE id=? AND locked=1");
      const insert = this.database.prepare(`INSERT OR REPLACE INTO plan_tasks
        (id,date,activity_id,plugin_id,kind,title,description,minutes,reason,reason_en,review_question_ids_json,question_ids_json,focus_skill_tag,question_kind,locked,status,revision)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,COALESCE((SELECT locked FROM plan_tasks WHERE id=?),0),COALESCE((SELECT status FROM plan_tasks WHERE id=?),'pending'),?)`);
      for (const item of tasks) {
        if (existing.get(item.id)) continue;
        insert.run(item.id,item.date,item.activityId,item.pluginId,item.kind,item.title,item.description,item.minutes,item.reason,item.reasonEn ?? null,JSON.stringify(item.reviewQuestionIds ?? []),JSON.stringify(item.questionIds ?? []),item.focusSkillTag ?? null,item.questionKind ?? null,item.id,item.id,revision);
      }
      this.database.exec("COMMIT;");
    } catch (error) { this.database.exec("ROLLBACK;"); throw error; }
  }

  private planRows(sql: string, date: string): PlanTask[] {
    return this.database.prepare(sql).all(date).map((row) => {
      const task = row as Record<string, unknown>;
      const { reviewQuestionIdsJson, questionIdsJson, focusSkillTag, questionKind, ...fields } = task;
      return { ...fields, questionIds: parse(String(questionIdsJson ?? "[]"), [] as string[]), focusSkillTag: focusSkillTag ? String(focusSkillTag) : undefined, questionKind: questionKind as PlanTask["questionKind"],
        reviewQuestionIds: parse(String(reviewQuestionIdsJson ?? "[]"), [] as string[]), locked: Boolean(task.locked) } as unknown as PlanTask;
    });
  }

  plan(today = this.today()): PlanTask[] {
    return this.planRows(`SELECT id,date,activity_id AS activityId,plugin_id AS pluginId,kind,title,description,minutes,reason,reason_en AS reasonEn,
      review_question_ids_json AS reviewQuestionIdsJson,question_ids_json AS questionIdsJson,focus_skill_tag AS focusSkillTag,question_kind AS questionKind,locked,status
      FROM plan_tasks WHERE date=? ORDER BY kind DESC,id`, today);
  }

  overduePlanTasks(today = this.today()): PlanTask[] {
    return this.planRows(`SELECT id,date,activity_id AS activityId,plugin_id AS pluginId,kind,title,description,minutes,reason,reason_en AS reasonEn,
      review_question_ids_json AS reviewQuestionIdsJson,question_ids_json AS questionIdsJson,focus_skill_tag AS focusSkillTag,question_kind AS questionKind,locked,status
      FROM plan_tasks WHERE date<? AND status='pending' ORDER BY date,id LIMIT 80`, today);
  }

  planProposal(): PlanProposal & { inputRevision?: string } {
    const row = this.database.prepare("SELECT id, status, input_revision AS inputRevision, tasks_json AS tasksJson, changes_json AS changesJson, error, updated_at AS updatedAt, plan_date AS planDate FROM plan_proposals WHERE singleton=1").get() as {
      id: string; status: PlanProposal["status"]; inputRevision: string; tasksJson: string; changesJson: string; error: string | null; updatedAt: string; planDate: string | null;
    } | undefined;
    if (!row) return { status: "idle", changes: [] };
    return {
      id: row.id,
      status: row.status,
      ...(row.planDate ? { planDate: row.planDate } : {}),
      inputRevision: row.inputRevision,
      ...(row.status === "ready" ? { tasks: parse(row.tasksJson, [] as PlanTask[]) } : {}),
      changes: parse(row.changesJson, [] as PlanProposalChange[]),
      ...(row.error ? { error: row.error } : {}),
      updatedAt: row.updatedAt,
    };
  }

  beginPlanProposal(inputRevision: string, planDate = this.today()): string {
    const id = crypto.randomUUID();
    this.database.prepare(`INSERT INTO plan_proposals
      (singleton,id,status,input_revision,tasks_json,changes_json,error,updated_at,plan_date)
      VALUES (1,?,'generating',?,'[]','[]',NULL,?,?)
      ON CONFLICT(singleton) DO UPDATE SET id=excluded.id, status='generating', input_revision=excluded.input_revision,
        tasks_json='[]', changes_json='[]', error=NULL, updated_at=excluded.updated_at, plan_date=excluded.plan_date`)
      .run(id, inputRevision, utcNow(), planDate);
    return id;
  }

  beginPlanProposalIfIdle(inputRevision: string, planDate: string, options: { retryFailed?: boolean; recoverStaleBefore?: string } = {}): string | undefined {
    this.database.exec("BEGIN IMMEDIATE;");
    try {
      const row = this.database.prepare("SELECT status, plan_date AS planDate, updated_at AS updatedAt FROM plan_proposals WHERE singleton=1").get() as { status: PlanProposal["status"]; planDate: string | null; updatedAt: string } | undefined;
      if (row?.planDate === planDate) {
        const recover = row.status === "generating" && options.recoverStaleBefore !== undefined && row.updatedAt < options.recoverStaleBefore;
        const retry = row.status === "failed" && options.retryFailed === true;
        if (!recover && !retry) { this.database.exec("ROLLBACK;"); return undefined; }
      }
      const id = crypto.randomUUID();
      this.database.prepare(`INSERT INTO plan_proposals
        (singleton,id,status,input_revision,tasks_json,changes_json,error,updated_at,plan_date)
        VALUES (1,?,'generating',?,'[]','[]',NULL,?,?)
        ON CONFLICT(singleton) DO UPDATE SET id=excluded.id, status='generating', input_revision=excluded.input_revision,
          tasks_json='[]', changes_json='[]', error=NULL, updated_at=excluded.updated_at, plan_date=excluded.plan_date`)
        .run(id, inputRevision, utcNow(), planDate);
      this.database.exec("COMMIT;");
      return id;
    } catch (error) { this.database.exec("ROLLBACK;"); throw error; }
  }

  completePlanProposal(id: string, tasks: PlanTask[], changes: PlanProposalChange[]): boolean {
    const result = this.database.prepare(`UPDATE plan_proposals SET status='ready', tasks_json=?, changes_json=?, error=NULL, updated_at=?
      WHERE singleton=1 AND id=? AND status='generating'`)
      .run(JSON.stringify(tasks), JSON.stringify(changes), utcNow(), id);
    return Number(result.changes) === 1;
  }

  failPlanProposal(id: string, message: string): boolean {
    const result = this.database.prepare(`UPDATE plan_proposals SET status='failed', error=?, updated_at=?
      WHERE singleton=1 AND id=? AND status='generating'`)
      .run(message.slice(0, 240), utcNow(), id);
    return Number(result.changes) === 1;
  }

  failReadyPlanProposal(id: string, message: string): boolean {
    const result = this.database.prepare(`UPDATE plan_proposals SET status='failed', error=?, updated_at=?
      WHERE singleton=1 AND id=? AND status='ready'`)
      .run(message.slice(0, 240), utcNow(), id);
    return Number(result.changes) === 1;
  }

  dismissPlanProposal(id: string): boolean {
    const result = this.database.prepare(`UPDATE plan_proposals SET status='dismissed', updated_at=?
      WHERE singleton=1 AND id=? AND status='ready'`)
      .run(utcNow(), id);
    return Number(result.changes) === 1;
  }

  applyPlanProposal(id: string): boolean {
    this.database.exec("BEGIN IMMEDIATE;");
    try {
      const proposal = this.database.prepare("SELECT tasks_json,plan_date AS planDate FROM plan_proposals WHERE singleton=1 AND id=? AND status='ready'").get(id) as { tasks_json: string; planDate: string } | undefined;
      if (!proposal) { this.database.exec("ROLLBACK;"); return false; }
      const tasks = parse(proposal.tasks_json, [] as PlanTask[]);
      const planDate = proposal.planDate || this.today();
      if (planDate !== this.today()) throw new StoreError("这份方案不属于今天，请重新加载查看今日计划。");
      const fixed = this.plan(planDate).filter((task) => task.locked || task.status === "done");
      const error = planReplacementError(tasks, fixed, this.profile().dailyMinutes, planDate);
      if (error) {
        this.failReadyPlanProposal(id, error);
        this.database.exec("COMMIT;");
        return false;
      }
      this.database.prepare("UPDATE plan_tasks SET status='expired' WHERE date<? AND status='pending'").run(planDate);
      this.database.prepare("DELETE FROM plan_tasks WHERE date=? AND locked=0 AND status='pending'").run(planDate);
      const insert = this.database.prepare(`INSERT INTO plan_tasks
        (id,date,activity_id,plugin_id,kind,title,description,minutes,reason,reason_en,review_question_ids_json,question_ids_json,focus_skill_tag,question_kind,locked,status,revision)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,0,'pending',?)`);
      const revision = utcNow();
      for (const item of tasks) insert.run(item.id,item.date,item.activityId,item.pluginId,item.kind,item.title,item.description,item.minutes,item.reason,item.reasonEn ?? null,JSON.stringify(item.reviewQuestionIds ?? []),JSON.stringify(item.questionIds ?? []),item.focusSkillTag ?? null,item.questionKind ?? null,revision);
      const updated = this.database.prepare("UPDATE plan_proposals SET status='confirmed', updated_at=? WHERE singleton=1 AND id=? AND status='ready'").run(revision, id);
      if (Number(updated.changes) !== 1) { this.database.exec("ROLLBACK;"); return false; }
      this.database.exec("COMMIT;");
      return true;
    } catch (error) { this.database.exec("ROLLBACK;"); throw error; }
  }

  setPlanTask(id: string, changes: { locked?: boolean; status?: "pending" | "done" }): PlanTask | undefined {
    if (changes.locked !== undefined) this.database.prepare("UPDATE plan_tasks SET locked=? WHERE id=?").run(Number(changes.locked), id);
    if (changes.status !== undefined) this.database.prepare("UPDATE plan_tasks SET status=? WHERE id=?").run(changes.status, id);
    return this.planRows(`SELECT id,date,activity_id AS activityId,plugin_id AS pluginId,kind,title,description,minutes,reason,reason_en AS reasonEn,
      review_question_ids_json AS reviewQuestionIdsJson,question_ids_json AS questionIdsJson,focus_skill_tag AS focusSkillTag,question_kind AS questionKind,locked,status
      FROM plan_tasks WHERE id=? LIMIT 1`, id)[0];
  }

  coachReply(conversationId: string, requestId: string): CoachMessage | undefined {
    return this.database.prepare(`SELECT id, conversation_id AS conversationId, role, text, created_at AS createdAt
      FROM coach_messages WHERE conversation_id=? AND id=?`).get(conversationId, coachMessageId(requestId, "assistant")) as CoachMessage | undefined;
  }

  saveCoachTurn(conversationId: string, requestId: string, questionId: string, question: string, reply: string): CoachMessage {
    const message: CoachMessage = { id: coachMessageId(requestId, "assistant"), conversationId, role: "assistant", text: reply.slice(0, 8000), createdAt: utcNow() };
    try {
      this.database.prepare(`INSERT INTO coach_messages (id, conversation_id, role, text, created_at, question_id)
        VALUES (?, ?, 'user', ?, ?, ?), (?, ?, 'assistant', ?, ?, ?)`)
        .run(coachMessageId(requestId, "user"), conversationId, question, message.createdAt, questionId,
          message.id, conversationId, message.text, message.createdAt, questionId);
    } catch (error) {
      const existing = this.coachReply(conversationId, requestId);
      if (existing) return existing;
      throw error;
    }
    return message;
  }

  coachHistory(conversationId: string): CoachMessage[] {
    const rows = this.database.prepare("SELECT id, conversation_id AS conversationId, role, text, created_at AS createdAt FROM coach_messages WHERE conversation_id=? ORDER BY created_at DESC, id DESC LIMIT 20").all(conversationId) as unknown as CoachMessage[];
    return rows.reverse();
  }

  today(): string {
    return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Taipei", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  }

  private dateAfter(days: number): string {
    const next = new Date(`${this.today()}T12:00:00+08:00`);
    next.setDate(next.getDate() + days);
    return next.toISOString().slice(0, 10);
  }

  close(): void { this.database.close(); }
}

