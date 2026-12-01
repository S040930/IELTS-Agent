import type { QuestionResult, Section, SkillEvidence } from "../../src/shared/domain.js";
import { parseStoredJson } from "../store-json.js";

export interface EvidenceAttemptRow {
  plugin_id: Section;
  responses_json: unknown;
  question_time_seconds_json: unknown;
  submitted_at: string;
}

export interface EvidenceCauseRow {
  question_id: string;
  skill_tag: string;
  cause: string;
  confirmed_at: string;
}

interface FirstSeen {
  pluginId: Section;
  first: QuestionResult;
  firstAt: string;
  independent?: { response: QuestionResult; at: string; seconds?: number };
}

function median(values: number[] = []): number | undefined {
  if (!values.length) return undefined;
  values.sort((a, b) => a - b);
  const middle = Math.floor(values.length / 2);
  return values.length % 2 ? values[middle] : (values[middle - 1]! + values[middle]!) / 2;
}

export function buildSkillEvidence(attempts: Iterable<EvidenceAttemptRow>, causes: Iterable<EvidenceCauseRow>): SkillEvidence[] {
  const questions = new Map<string, FirstSeen>();
  for (const row of attempts) {
    const responses = parseStoredJson<QuestionResult[]>(row.responses_json, []);
    const times = parseStoredJson<Record<string, number>>(row.question_time_seconds_json, {});
    for (const response of responses) {
      const seen = questions.get(response.questionId) ?? { pluginId: row.plugin_id, first: response, firstAt: row.submitted_at };
      if (response.independent && !seen.independent) {
        const seconds = times[response.questionId];
        seen.independent = { response, at: row.submitted_at, ...(Number.isFinite(seconds) && seconds > 0 && seconds <= 86_400 ? { seconds } : {}) };
      }
      questions.set(response.questionId, seen);
    }
  }

  const cutoff = Date.now() - 30 * 86_400_000;
  const groups = new Map<string, SkillEvidence>();
  const timesByTag = new Map<string, { all: number[]; recent: number[] }>();
  for (const { pluginId, first, firstAt, independent } of questions.values()) {
    const response = independent?.response ?? first;
    const timestamp = independent?.at ?? firstAt;
    const recent = Date.parse(timestamp) >= cutoff;
    const independentTags = independent?.response.skillTags ?? [];
    for (const tag of new Set([...first.skillTags, ...independentTags])) {
      const id = `${pluginId}:${tag}`;
      const evidence = groups.get(id) ?? {
        pluginId, skillTag: tag, observed: 0, independent: 0, total: 0, hinted: 0, lastSeen: "", confidence: "emerging" as const,
        independentSamples: 0, recentTotal: 0, recentCorrect: 0, recentIndependentCorrect: 0,
        recentIndependentSamples: 0, recentHinted: 0, recentCauseCount: 0, userConfirmedCause: undefined,
      };
      const independentForTag = independentTags.includes(tag);
      const independentCorrect = independentForTag && response.correct;
      const hinted = !first.independent && first.skillTags.includes(tag);
      evidence.total++;
      evidence.independentSamples = (evidence.independentSamples ?? 0) + Number(Boolean(independent));
      evidence.observed += Number(response.correct);
      evidence.independent += Number(independentCorrect);
      evidence.hinted += Number(hinted);
      if (timestamp > evidence.lastSeen) evidence.lastSeen = timestamp;
      if (recent) {
        evidence.recentTotal = (evidence.recentTotal ?? 0) + 1;
        evidence.recentCorrect = (evidence.recentCorrect ?? 0) + Number(response.correct);
        evidence.recentIndependentCorrect = (evidence.recentIndependentCorrect ?? 0) + Number(independentCorrect);
        evidence.recentIndependentSamples = (evidence.recentIndependentSamples ?? 0) + Number(independentForTag);
        evidence.recentHinted = (evidence.recentHinted ?? 0) + Number(hinted && Date.parse(firstAt) >= cutoff);
      }
      groups.set(id, evidence);
    }
    if (independent?.seconds !== undefined) {
      for (const tag of independentTags) {
        const id = `${pluginId}:${tag}`;
        const times = timesByTag.get(id) ?? { all: [], recent: [] };
        times.all.push(independent.seconds);
        if (recent) times.recent.push(independent.seconds);
        timesByTag.set(id, times);
      }
    }
  }

  const causeSeen = new Set<string>();
  for (const row of causes) {
    const pluginId = questions.get(row.question_id)?.pluginId;
    if (!pluginId) continue;
    const evidence = groups.get(`${pluginId}:${row.skill_tag}`);
    if (!evidence) continue;
    evidence.userConfirmedCause ??= row.cause;
    const key = `${pluginId}:${row.question_id}:${row.skill_tag}`;
    if (causeSeen.has(key)) continue;
    causeSeen.add(key);
    if (Date.parse(row.confirmed_at) >= cutoff) evidence.recentCauseCount = (evidence.recentCauseCount ?? 0) + 1;
  }

  for (const [id, evidence] of groups) {
    const times = timesByTag.get(id);
    evidence.confidence = evidence.total >= 8 ? "established" : evidence.total >= 3 ? "developing" : "emerging";
    evidence.evidenceStatus = (evidence.independentSamples ?? 0) < 3 ? "insufficient" : "observed";
    evidence.recentMedianSeconds = median(times?.recent);
    evidence.lifetimeMedianSeconds = median(times?.all);
  }
  return [...groups.values()].sort((a, b) => a.pluginId.localeCompare(b.pluginId) || a.skillTag.localeCompare(b.skillTag));
}
