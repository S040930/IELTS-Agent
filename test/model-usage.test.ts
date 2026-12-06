import assert from "node:assert/strict";
import { test } from "node:test";
import { omniAssessmentUsage, textUsage, voiceUsage } from "../server/services/model-usage.js";

const deepSeekOrigin = "https://api.deepseek.com";
const text = { prompt_tokens: 1_000, completion_tokens: 100, prompt_cache_hit_tokens: 400, prompt_cache_miss_tokens: 600 };

test("DeepSeek Flash charges cached and uncached tokens at Beijing peak and off-peak rates", () => {
  for (const [time, cost] of [
    ["2026-12-02T08:59:59+08:00", 1_008_000],
    ["2026-12-02T09:00:00+08:00", 2_016_000],
    ["2026-12-02T12:00:00+08:00", 1_008_000],
    ["2026-12-02T14:00:00+08:00", 2_016_000],
    ["2026-12-02T18:00:00+08:00", 1_008_000],
    ["2026-10-10T10:00:00+08:00", 1_008_000],
    ["2026-10-06T10:00:00+08:00", 1_008_000],
    ["2027-02-05T10:00:00+08:00", 1_008_000],
    ["2028-01-03T10:00:00+08:00", null],
  ] as const) {
    assert.deepEqual(textUsage(text, "deepseek-flash", deepSeekOrigin, Date.parse(time)),
      { input: 1_000, output: 100, costCnyNanos: cost }, time);
  }
});

test("DeepSeek rates require the official endpoint, Flash model and a consistent cache breakdown", () => {
  const time = Date.parse("2026-12-02T10:00:00+08:00");
  assert.equal(textUsage(text, "deepseek-v4-flash", deepSeekOrigin, time).costCnyNanos, 2_016_000);
  assert.equal(textUsage(text, "deepseek-v4-pro", deepSeekOrigin, time).costCnyNanos, null);
  assert.equal(textUsage(text, "deepseek-flash", "https://proxy.example.test", time).costCnyNanos, null);
  const totals = { prompt_tokens: 1_000, completion_tokens: 100 };
  assert.deepEqual(textUsage(totals, "deepseek-flash", deepSeekOrigin, time),
    { input: 1_000, output: 100, costCnyNanos: null });
  assert.equal(textUsage({ ...text, prompt_cache_miss_tokens: 599 }, "deepseek-flash", deepSeekOrigin, time).costCnyNanos, null);
  assert.equal(textUsage({ ...totals, prompt_tokens_details: { cached_tokens: 400 } }, "deepseek-flash", deepSeekOrigin, time).costCnyNanos, 2_016_000);
});

test("Qwen realtime uses regional rates for audio and accompanying text", () => {
  const model = "qwen3.8-omni-flash-realtime";
  const usage = {
    input_tokens: 120, output_tokens: 80,
    input_tokens_details: { audio_tokens: 100, text_tokens: 20 },
    output_tokens_details: { audio_tokens: 50, text_tokens: 30 },
  };
  const measured = { input: 120, output: 80, inputAudio: 100, outputAudio: 50 };
  assert.deepEqual(voiceUsage(usage, model, "cn-beijing"), { ...measured, costCnyNanos: 1_365_000 });
  assert.deepEqual(voiceUsage(usage, model, "ap-southeast-1"), { ...measured, costCnyNanos: 1_546_560 });
  assert.deepEqual(voiceUsage(usage, model, "cn-shanghai"), { ...measured, costCnyNanos: null });
  assert.deepEqual(voiceUsage(usage, "another-model", "cn-beijing"), { ...measured, costCnyNanos: null });
  assert.deepEqual(voiceUsage({ ...usage, output_tokens_details: undefined }, model, "cn-beijing"),
    { ...measured, outputAudio: null, costCnyNanos: null });
  assert.deepEqual(voiceUsage({ ...usage, output_tokens_details: { text_tokens: 80 } }, model, "cn-beijing"),
    { ...measured, outputAudio: 0, costCnyNanos: 990_000 });
});

test("the non-realtime Omni assessment prices audio, cached text and text output by region", () => {
  const usage = {
    prompt_tokens: 120, completion_tokens: 80,
    prompt_tokens_details: { audio_tokens: 100, text_tokens: 20, cached_tokens: 20 },
    completion_tokens_details: { text_tokens: 80, audio_tokens: 0 },
  };
  const measured = { input: 120, output: 80, inputAudio: 100, outputAudio: 0 };
  assert.deepEqual(omniAssessmentUsage(usage, "qwen3.8-omni-flash", "cn-beijing"), { ...measured, costCnyNanos: 972_000 });
  assert.deepEqual(omniAssessmentUsage(usage, "qwen3.8-omni-flash", "ap-southeast-1"), { ...measured, costCnyNanos: 1_099_840 });
  assert.deepEqual(omniAssessmentUsage(usage, "another-model", "cn-beijing"), { ...measured, costCnyNanos: null });
  assert.deepEqual(omniAssessmentUsage({ ...usage, prompt_tokens_details: { audio_tokens: 100, text_tokens: 20 } },
    "qwen3.8-omni-flash", "cn-beijing"), { ...measured, costCnyNanos: 990_000 });
  assert.equal(omniAssessmentUsage({ ...usage, prompt_tokens_details: { audio_tokens: 100, text_tokens: 20, cached_tokens: 21 } },
    "qwen3.8-omni-flash", "cn-beijing").costCnyNanos, null);
  assert.equal(omniAssessmentUsage({ ...usage, prompt_tokens_details: { audio_tokens: 121, text_tokens: 20 } },
    "qwen3.8-omni-flash", "cn-beijing").costCnyNanos, null);
});
