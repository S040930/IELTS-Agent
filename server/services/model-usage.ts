import { defaultAssessmentModel, defaultSpeakingModel } from "./speaking.js";

type JsonObject = Record<string, unknown>;

function object(value: unknown): JsonObject {
  return value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : {};
}

function tokens(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 10_000_000 ? value : null;
}

export interface MeasuredUsage {
  input: number | null;
  output: number | null;
  costCnyNanos: number | null;
  inputAudio?: number | null;
  outputAudio?: number | null;
}

const deepSeekModels = new Set(["deepseek-flash", "deepseek-v4-flash", "deepseek-v4-flash-vision-exp"]);
const deepSeekRateStart = Date.parse("2026-09-10T12:00:00+08:00");

// Mainland holiday breaks from the State Council's 2026 and 2027 notices.
// Weekend make-up workdays still use DeepSeek's off-peak rate.
const chinaHolidays: Readonly<Record<number, readonly (readonly [string, string])[]>> = {
  2026: [["09-25", "09-27"], ["10-01", "10-07"]],
  2027: [["01-01", "01-03"], ["02-05", "02-13"], ["04-03", "04-05"],
    ["05-01", "05-05"], ["06-09", "06-09"], ["09-15", "09-15"], ["10-01", "10-07"]],
};

function deepSeekRateMultiplier(timestamp: number): 1 | 2 | null {
  if (!Number.isFinite(timestamp) || timestamp < deepSeekRateStart) return null;
  const beijingTime = new Date(timestamp + 8 * 3_600_000);
  if (!Number.isFinite(beijingTime.getTime())) return null;
  const weekday = beijingTime.getUTCDay();
  const hour = beijingTime.getUTCHours();
  if (weekday === 0 || weekday === 6 || !(hour >= 9 && hour < 12 || hour >= 14 && hour < 18)) return 1;
  const holidays = chinaHolidays[beijingTime.getUTCFullYear()];
  if (!holidays) return null;
  const date = beijingTime.toISOString().slice(5, 10);
  return holidays.some(([start, end]) => start <= date && date <= end) ? 1 : 2;
}

export function textUsage(value: unknown, model: string, origin: string, timestamp: number): MeasuredUsage {
  const usage = object(value);
  const input = tokens(usage.prompt_tokens);
  const output = tokens(usage.completion_tokens);
  if (input === null || output === null) return { input: null, output: null, costCnyNanos: null };
  const measured = { input, output, costCnyNanos: null };
  if (origin !== "https://api.deepseek.com" || !deepSeekModels.has(model)) return measured;

  const hits = tokens(usage.prompt_cache_hit_tokens) ?? tokens(object(usage.prompt_tokens_details).cached_tokens);
  const misses = tokens(usage.prompt_cache_miss_tokens);
  const cached = hits ?? (misses === null ? (input === 0 ? 0 : null) : input - misses);
  const multiplier = deepSeekRateMultiplier(timestamp);
  if (cached === null || cached < 0 || cached > input || (misses !== null && cached + misses !== input) || multiplier === null) return measured;

  // Yuan per million tokens converted to integer nanoyuan per token.
  return { input, output, costCnyNanos: (cached * 20 + (input - cached) * 1_000 + output * 4_000) * multiplier };
}

// Official CNY list rates, in nanoyuan per token.
const voicePrices = new Map([
  ["cn-beijing", { inputText: 1_500, inputAudio: 6_000, outputText: 4_500, outputAudio: 12_000 }],
  ["ap-southeast-1", { inputText: 1_677, inputAudio: 6_781, outputText: 5_104, outputAudio: 13_636 }],
]);

function audioTokens(value: unknown, total: number): number | null {
  const details = object(value);
  const text = tokens(details.text_tokens ?? 0);
  const audio = tokens(details.audio_tokens ?? 0);
  return text !== null && audio !== null && text + audio === total ? audio : null;
}

export function voiceUsage(value: unknown, model: string, region: string): MeasuredUsage {
  const usage = object(value);
  const input = tokens(usage.input_tokens);
  const output = tokens(usage.output_tokens);
  if (input === null || output === null) return { input: null, output: null, costCnyNanos: null };

  const inputAudio = audioTokens(usage.input_tokens_details, input);
  const outputAudio = audioTokens(usage.output_tokens_details, output);
  const measured = { input, output, inputAudio, outputAudio, costCnyNanos: null };
  const price = voicePrices.get(region.toLowerCase());
  if (model !== defaultSpeakingModel || !price || inputAudio === null || outputAudio === null) return measured;

  const costCnyNanos = (input - inputAudio) * price.inputText + inputAudio * price.inputAudio +
    (output - outputAudio) * price.outputText + outputAudio * price.outputAudio;
  return { ...measured, costCnyNanos };
}

// Same published regional Omni rates as the realtime model. Assessment requests
// send audio and ask for text only; cached text input is billed at 40% of input.
const assessmentPrices = new Map([
  ["cn-beijing", { inputText: 1_500, cachedText: 600, inputAudio: 6_000, outputText: 4_500, outputAudio: 12_000 }],
  ["ap-southeast-1", { inputText: 1_677, cachedText: 671, inputAudio: 6_781, outputText: 5_104, outputAudio: 13_636 }],
]);

export function omniAssessmentUsage(value: unknown, model: string, region: string): MeasuredUsage {
  const usage = object(value);
  const input = tokens(usage.prompt_tokens);
  const output = tokens(usage.completion_tokens);
  if (input === null || output === null) return { input: null, output: null, costCnyNanos: null };

  const promptDetails = object(usage.prompt_tokens_details);
  const completionDetails = object(usage.completion_tokens_details);
  const inputAudio = tokens(promptDetails.audio_tokens);
  const outputAudio = tokens(completionDetails.audio_tokens ?? 0);
  const cached = tokens(promptDetails.cached_tokens ?? 0);
  const measured = { input, output, inputAudio, outputAudio, costCnyNanos: null };
  const price = assessmentPrices.get(region.toLowerCase());
  if (model !== defaultAssessmentModel || !price || inputAudio === null || outputAudio === null || cached === null) return measured;
  if (inputAudio > input || outputAudio > output) return measured;
  const textInput = input - inputAudio;
  if (cached > textInput) return measured;

  const costCnyNanos = (textInput - cached) * price.inputText + cached * price.cachedText +
    inputAudio * price.inputAudio + (output - outputAudio) * price.outputText + outputAudio * price.outputAudio;
  return { ...measured, costCnyNanos };
}
