import assert from "node:assert/strict";
import { test } from "node:test";
import {
  planSpeakingUploadBatches,
  prepareSpeakingUpload,
  type SpeakingUploadLimits,
} from "../src/shared/speaking-upload.js";
import type { MockAssessmentManifest } from "../src/shared/speaking.js";

const limits: SpeakingUploadLimits = {
  batchBytes: 450,
  clipBytes: 600,
  examBytes: 2_000,
  maxClips: 40,
  maxBatches: 4,
};

function manifest(sampleIds: string[]): MockAssessmentManifest {
  const parts = [1, 2, 3] as const;
  return {
    parts: parts.map(part => ({
      part,
      task: `Part ${part}`,
      questions: [`Question ${part}`],
      answers: sampleIds
        .filter(sampleId => Number(sampleId.slice(1, 2)) === part)
        .map(sampleId => ({
          sampleId, question: `Question ${sampleId}`, transcript: `Answer ${sampleId}`,
          durationMs: 1000, audio: true,
        })),
    })).filter(part => part.answers.length > 0),
  };
}

const blob = (size: number) => new Blob([Buffer.alloc(size)]);

test("batches keep manifest order and never split a turn", () => {
  const clips = [
    { sampleId: "P1-1", blob: blob(400) },
    { sampleId: "P1-2", blob: blob(400) },
    { sampleId: "P2-1", blob: blob(500) },
    { sampleId: "P3-1", blob: blob(200) },
  ];
  const batches = planSpeakingUploadBatches(clips, 900);
  assert.deepEqual(batches.map(batch => batch.clips.map(clip => clip.sampleId)), [
    ["P1-1", "P1-2"], ["P2-1", "P3-1"],
  ]);
  assert.deepEqual(batches.map(batch => batch.bytes), [800, 700]);
  assert.deepEqual(batches.map(batch => batch.index), [0, 1]);
});

test("a single clip over the batch limit stays alone", () => {
  const clips = [{ sampleId: "P1-1", blob: blob(1_200) }, { sampleId: "P1-2", blob: blob(300) }];
  const batches = planSpeakingUploadBatches(clips, 1_000);
  assert.deepEqual(batches.map(batch => batch.clips.map(clip => clip.sampleId)), [["P1-1"], ["P1-2"]]);
});

test("preparation downgrades short, oversized and excess recordings without mutating the source", () => {
  const source = {
    manifest: manifest(["P1-1", "P1-2", "P2-1", "P3-1"]),
    audio: {
      "P1-1": blob(400), "P1-2": blob(200), "P2-1": blob(700), "P3-1": blob(500),
    },
  };
  const before = JSON.stringify(source.manifest);
  const prepared = prepareSpeakingUpload(source, limits);
  assert.equal(JSON.stringify(source.manifest), before, "source manifest stays intact");
  assert.deepEqual(prepared.downgraded.sort(), ["P1-2", "P2-1"].sort());
  const audioFlags = prepared.manifest.parts.flatMap(part =>
    part.answers.map(answer => [answer.sampleId, answer.audio]));
  assert.deepEqual(audioFlags, [["P1-1", true], ["P1-2", false], ["P2-1", false], ["P3-1", true]]);
  assert.deepEqual(Object.keys(prepared.audio), ["P1-1", "P3-1"]);
  assert.deepEqual(prepared.batches.map(batch => batch.clips.map(clip => clip.sampleId)), [["P1-1"], ["P3-1"]]);
  assert.deepEqual(prepared.batches.map(batch => batch.count), [2, 2]);
});

test("preparation drops from the end to meet the whole-exam limit", () => {
  const source = {
    manifest: manifest(["P1-1", "P2-1", "P3-1"]),
    audio: { "P1-1": blob(600), "P2-1": blob(600), "P3-1": blob(600) },
  };
  const prepared = prepareSpeakingUpload(source, { ...limits, examBytes: 1_400, batchBytes: 10_000 });
  assert.deepEqual(prepared.downgraded, ["P3-1"]);
  assert.deepEqual(Object.keys(prepared.audio), ["P1-1", "P2-1"]);
  assert.equal(prepared.manifest.parts.find(part => part.part === 3)!.answers[0]!.audio, false);
});

test("preparation caps the number of batches", () => {
  const source = {
    manifest: manifest(["P1-1", "P1-2", "P2-1", "P3-1"]),
    audio: { "P1-1": blob(400), "P1-2": blob(400), "P2-1": blob(400), "P3-1": blob(400) },
  };
  const prepared = prepareSpeakingUpload(source, {
    batchBytes: 400, clipBytes: 600, examBytes: 2_000, maxClips: 40, maxBatches: 2,
  });
  assert.equal(prepared.batches.length, 2);
  assert.deepEqual(prepared.downgraded.sort(), ["P2-1", "P3-1"].sort());
  assert.deepEqual(Object.keys(prepared.audio), ["P1-1", "P1-2"]);
});
