import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadLocalEnv } from "../server/local-env.js";
import { speakingReviewRequest, type SpeakingReviewPart } from "../src/services/speaking-review.js";
import type { SpeakingPart } from "../src/shared/speaking.js";

type ReasoningEffort = "none" | "low" | "medium" | "high" | "xhigh";

interface ClipSpec {
  part: SpeakingPart;
  sampleId: string;
  question: string;
  transcript: string;
  rateWpm?: number;
}

interface EncodedClip extends ClipSpec {
  mp3Bytes: Buffer;
  durationSec: number;
}

interface BenchResult {
  mode: string;
  ok: boolean;
  status: number;
  ttftMs: number | null;
  firstContentMs: number | null;
  totalMs: number;
  reasoningChars: number;
  contentChars: number;
  jsonValid: boolean;
  scoredCriteria: number;
  usage: Record<string, unknown> | null;
  error?: string;
}

const baseClips: readonly ClipSpec[] = [
  {
    part: 1,
    sampleId: "P1-1",
    question: "Do you work or are you a student?",
    transcript: "I currently work as a software engineer in Shanghai. I have been with my team for almost three years, mostly building web tools for internal operations and helping newer colleagues review their code.",
    rateWpm: 160,
  },
  {
    part: 1,
    sampleId: "P1-2",
    question: "What do you enjoy most about your job?",
    transcript: "What I enjoy most is solving practical problems that immediately save people time. When a workflow used to take half an hour and we turn it into a two-minute task, the feedback is very rewarding.",
    rateWpm: 155,
  },
  {
    part: 1,
    sampleId: "P1-3",
    question: "How do you usually spend your weekends?",
    transcript: "On Saturday mornings I usually sleep in a little, make coffee at home, and then go for a slow run along the river. In the afternoon I like catching up with friends or reading non-fiction.",
    rateWpm: 155,
  },
  {
    part: 1,
    sampleId: "P1-4",
    question: "Do you prefer spending time indoors or outdoors?",
    transcript: "It really depends on the weather. In spring and autumn I definitely prefer being outdoors because the air feels crisp, whereas in the middle of summer I stay indoors with air conditioning.",
    rateWpm: 150,
  },
  {
    part: 1,
    sampleId: "P1-5",
    question: "Did you enjoy learning new skills as a child?",
    transcript: "Yes, I was quite curious as a child, although I did not always stick with things for long. I tried drawing, table tennis, and even a bit of keyboard, and table tennis was the only one that lasted.",
    rateWpm: 150,
  },
  {
    part: 1,
    sampleId: "P1-6",
    question: "What kind of transport do you use most often?",
    transcript: "I take the metro almost every weekday because it is punctual and avoids traffic jams. For shorter trips around my neighbourhood, I usually rent a shared bicycle.",
    rateWpm: 160,
  },
  {
    part: 2,
    sampleId: "P2-1",
    question: "Describe a useful skill you learned recently. You should say what the skill is, how you learned it, why it was challenging, and explain how it helps you.",
    transcript: "A useful skill I learned recently is cooking simple, balanced weekday dinners from scratch. For a long time I relied heavily on food delivery, which was convenient but expensive and often too oily. About six months ago I decided to change that habit, so I started watching short technique videos online and practising three basic dishes every week. The hardest part at first was timing everything properly, because I would either overcook the vegetables while waiting for the rice, or forget to season the sauce until the very end. Gradually I learned to prepare and chop all the ingredients before turning on the stove, which made the whole process much calmer. Now I can put together a warm, healthy meal in around twenty-five minutes after work. Beyond saving money, it has become a reliable way for me to unwind in the evening and step away from screens for a while.",
    rateWpm: 145,
  },
  {
    part: 2,
    sampleId: "P2-2",
    question: "Would you like to teach this skill to someone else?",
    transcript: "Yes, I would be happy to share the basic routine with friends who think cooking takes too much effort, because once you simplify the prep, it feels much less intimidating.",
    rateWpm: 155,
  },
  {
    part: 3,
    sampleId: "P3-1",
    question: "Why do some adults find it harder to learn new practical skills than children?",
    transcript: "I think the main barrier is not necessarily ability, but time and fear of looking clumsy. Children are expected to make mistakes and try again, whereas adults often have tight schedules and feel embarrassed when they are beginners at something.",
    rateWpm: 150,
  },
  {
    part: 3,
    sampleId: "P3-2",
    question: "How has the internet changed the way people learn everyday skills?",
    transcript: "The internet has lowered the barrier dramatically. Previously you had to sign up for a local class or buy a thick manual, but now you can watch a five-minute demonstration, pause it at the exact step you need, and compare several different methods for free.",
    rateWpm: 150,
  },
  {
    part: 3,
    sampleId: "P3-3",
    question: "Do you think schools should spend more time teaching practical life skills?",
    transcript: "Yes, to a reasonable extent. Academic subjects are still essential for analytical thinking, but basic financial literacy, nutrition, and communication skills would prepare students far better for independent adulthood.",
    rateWpm: 150,
  },
  {
    part: 3,
    sampleId: "P3-4",
    question: "Are traditional crafts still valuable in a highly automated society?",
    transcript: "Definitely. Even when machines can produce goods faster and cheaper, handmade objects carry cultural memory and personal craftsmanship. People still value items that reflect human judgment and local heritage.",
    rateWpm: 148,
  },
];

function parseArgs(argv: string[]) {
  let efforts: ReasoningEffort[] = ["none", "low", "medium"];
  let budgets: number[] = [];
  let targetSeconds = 360;
  let model = process.env.IELTS_SPEAKING_ASSESSMENT_MODEL?.trim() || "qwen3.8-omni-flash";
  let baseUrl = "";
  let timeoutMs = 60_000;
  let locale: "zh" | "en" = "zh";

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = argv[i + 1];
    if (arg === "--efforts" && next) {
      efforts = next.split(",").map(item => item.trim()).filter(Boolean) as ReasoningEffort[];
      i += 1;
    } else if (arg === "--budgets" && next) {
      budgets = next.split(",").map(item => Number(item.trim())).filter(num => Number.isInteger(num) && num > 0);
      efforts = [];
      i += 1;
    } else if (arg === "--target-seconds" && next) {
      targetSeconds = Math.max(60, Number(next) || 360);
      i += 1;
    } else if (arg === "--model" && next) {
      model = next.trim();
      i += 1;
    } else if (arg === "--base-url" && next) {
      baseUrl = next.trim();
      i += 1;
    } else if (arg === "--timeout-ms" && next) {
      timeoutMs = Math.max(10_000, Number(next) || 60_000);
      i += 1;
    } else if (arg === "--locale" && (next === "zh" || next === "en")) {
      locale = next;
      i += 1;
    }
  }
  return { efforts, budgets, targetSeconds, model, baseUrl, timeoutMs, locale };
}

function synthMp3(text: string, rateWpm: number, cacheDir: string): { mp3Bytes: Buffer; durationSec: number } {
  const hash = createHash("sha256").update(`${rateWpm}:${text}`).digest("hex").slice(0, 16);
  const mp3Path = join(cacheDir, `${hash}.mp3`);
  const metaPath = join(cacheDir, `${hash}.json`);
  if (existsSync(mp3Path) && existsSync(metaPath)) {
    const mp3Bytes = readFileSync(mp3Path);
    const meta = JSON.parse(readFileSync(metaPath, "utf8")) as { durationSec: number };
    if (mp3Bytes.length > 512 && meta.durationSec > 0.5) return { mp3Bytes, durationSec: meta.durationSec };
  }
  const aiffPath = join(cacheDir, `${hash}.aiff`);
  execFileSync("/usr/bin/say", ["-r", String(rateWpm), "-o", aiffPath, text], { stdio: "pipe" });
  execFileSync("/opt/homebrew/bin/ffmpeg", [
    "-y", "-i", aiffPath, "-ar", "24000", "-ac", "1", "-b:a", "32k", "-f", "mp3", mp3Path,
  ], { stdio: "pipe" });
  const probe = execFileSync("/opt/homebrew/bin/ffprobe", [
    "-v", "error", "-show_entries", "format=duration", "-of", "default=noprint_wrappers=1:nokey=1", mp3Path,
  ], { encoding: "utf8" }).trim();
  const durationSec = Number(probe) || 0;
  const mp3Bytes = readFileSync(mp3Path);
  if (mp3Bytes.length <= 512 || durationSec <= 0.5) {
    throw new Error(`Synthesized MP3 is empty (${mp3Bytes.length} bytes, ${durationSec}s)`);
  }
  writeFileSync(metaPath, JSON.stringify({ durationSec }));
  return { mp3Bytes, durationSec };
}

function buildDataset(targetSeconds: number): EncodedClip[] {
  const cacheDir = join(tmpdir(), "ielts-omni-bench-24k-32k-v2");
  mkdirSync(cacheDir, { recursive: true });

  const baseEncoded: EncodedClip[] = baseClips.map((clip) => {
    const { mp3Bytes, durationSec } = synthMp3(clip.transcript, clip.rateWpm ?? 150, cacheDir);
    return { ...clip, mp3Bytes, durationSec };
  });

  const clips: EncodedClip[] = [...baseEncoded];
  let totalSec = clips.reduce((sum, item) => sum + item.durationSec, 0);
  const partCounts: Record<SpeakingPart, number> = {
    1: clips.filter(item => item.part === 1).length,
    2: clips.filter(item => item.part === 2).length,
    3: clips.filter(item => item.part === 3).length,
  };

  let cursor = 0;
  while (totalSec < targetSeconds) {
    const template = baseEncoded[cursor % baseEncoded.length]!;
    partCounts[template.part] += 1;
    clips.push({
      ...template,
      sampleId: `P${template.part}-${partCounts[template.part]}`,
    });
    totalSec += template.durationSec;
    cursor += 1;
  }
  return clips;
}

function buildReviewParts(clips: readonly EncodedClip[]): SpeakingReviewPart[] {
  return ([1, 2, 3] as const).map((part) => {
    const partClips = clips.filter(clip => clip.part === part);
    return {
      part,
      task: part === 1
        ? "Work / Weekends / Transport"
        : part === 2
          ? "Describe a useful skill you learned recently."
          : "Learning practical skills and modern society",
      questions: partClips.map(clip => clip.question),
      answers: partClips.map(clip => ({
        itemId: clip.sampleId,
        transcript: clip.transcript,
        audioCommitted: true,
      })),
    };
  });
}

async function runOne(
  endpoint: string,
  apiKey: string,
  model: string,
  mode: string,
  thinkingParams: Record<string, unknown>,
  clips: readonly EncodedClip[],
  locale: "zh" | "en",
  timeoutMs: number,
): Promise<BenchResult> {
  const parts = buildReviewParts(clips);
  const review = speakingReviewRequest(locale, "mock", parts);
  const contentBlocks: Array<Record<string, unknown>> = [
    {
      type: "text",
      text: `${review.instructions}\n\nBelow are the candidate's original audio clips, each preceded by its sampleId.`,
    },
  ];
  for (const clip of clips) {
    contentBlocks.push({ type: "text", text: `Audio for ${clip.sampleId} (Part ${clip.part}):` });
    contentBlocks.push({
      type: "input_audio",
      input_audio: {
        data: `data:audio/mp3;base64,${clip.mp3Bytes.toString("base64")}`,
        format: "mp3",
      },
    });
  }

  const payload = {
    model,
    stream: true,
    stream_options: { include_usage: true },
    modalities: ["text"],
    ...thinkingParams,
    messages: [{ role: "user", content: contentBlocks }],
  };

  const startedAt = performance.now();
  let ttftMs: number | null = null;
  let firstContentMs: number | null = null;
  let reasoningText = "";
  let contentText = "";
  let usage: Record<string, unknown> | null = null;

  try {
    const response = await fetch(endpoint, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (!response.ok) {
      const errorText = (await response.text()).slice(0, 500);
      return {
        mode,
        ok: false,
        status: response.status,
        ttftMs: null,
        firstContentMs: null,
        totalMs: Math.round(performance.now() - startedAt),
        reasoningChars: 0,
        contentChars: 0,
        jsonValid: false,
        scoredCriteria: 0,
        usage: null,
        error: errorText,
      };
    }

    const reader = response.body?.getReader();
    if (!reader) throw new Error("Empty response body");
    const decoder = new TextDecoder();
    let buffer = "";

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed.startsWith("data:")) continue;
        const data = trimmed.slice(5).trim();
        if (!data || data === "[DONE]") continue;
        let parsed: Record<string, unknown>;
        try { parsed = JSON.parse(data) as Record<string, unknown>; } catch { continue; }
        if (parsed.usage && typeof parsed.usage === "object") {
          usage = parsed.usage as Record<string, unknown>;
        }
        const choices = parsed.choices as Array<{ delta?: { content?: string; reasoning_content?: string } }> | undefined;
        const delta = choices?.[0]?.delta;
        if (!delta) continue;
        const now = Math.round(performance.now() - startedAt);
        if (typeof delta.reasoning_content === "string" && delta.reasoning_content.length > 0) {
          if (ttftMs === null) ttftMs = now;
          reasoningText += delta.reasoning_content;
        }
        if (typeof delta.content === "string" && delta.content.length > 0) {
          if (ttftMs === null) ttftMs = now;
          if (firstContentMs === null) firstContentMs = now;
          contentText += delta.content;
        }
      }
    }

    const parsedFeedback = review.parse(contentText);
    const scoredCriteria = parsedFeedback
      ? Object.values(parsedFeedback.criteria).filter(item => item.band !== null).length
      : 0;

    return {
      mode,
      ok: true,
      status: response.status,
      ttftMs,
      firstContentMs,
      totalMs: Math.round(performance.now() - startedAt),
      reasoningChars: reasoningText.length,
      contentChars: contentText.length,
      jsonValid: parsedFeedback !== null,
      scoredCriteria,
      usage,
    };
  } catch (error) {
    return {
      mode,
      ok: false,
      status: 0,
      ttftMs,
      firstContentMs,
      totalMs: Math.round(performance.now() - startedAt),
      reasoningChars: reasoningText.length,
      contentChars: contentText.length,
      jsonValid: false,
      scoredCriteria: 0,
      usage,
      error: error instanceof Error ? `${error.name}: ${error.message}` : String(error),
    };
  }
}

async function main() {
  loadLocalEnv(".env");
  const { efforts, budgets, targetSeconds, model, baseUrl, timeoutMs, locale } = parseArgs(process.argv.slice(2));
  const apiKey = process.env.DASHSCOPE_API_KEY?.trim() ?? "";
  const host = process.env.IELTS_REALTIME_HOST?.trim() ?? "";
  if (!apiKey) {
    console.error("Missing DASHSCOPE_API_KEY in environment or .env");
    process.exit(1);
  }
  const endpoint = baseUrl
    ? (baseUrl.endsWith("/chat/completions") ? baseUrl : `${baseUrl.replace(/\/+$/, "")}/chat/completions`)
    : host
      ? `https://${host}/compatible-mode/v1/chat/completions`
      : "";
  if (!endpoint) {
    console.error("Missing IELTS_REALTIME_HOST (or pass --base-url)");
    process.exit(1);
  }

  console.log(`Generating/loading 24 kHz 32 kbps MP3 dataset (target >= ${targetSeconds}s)...`);
  const clips = buildDataset(targetSeconds);
  const totalSec = clips.reduce((sum, clip) => sum + clip.durationSec, 0);
  const totalMp3Bytes = clips.reduce((sum, clip) => sum + clip.mp3Bytes.length, 0);
  const totalBase64Bytes = clips.reduce((sum, clip) => sum + Math.ceil(clip.mp3Bytes.length / 3) * 4, 0);

  const runs: Array<{ mode: string; params: Record<string, unknown> }> = [
    ...efforts.map(effort => ({ mode: `effort:${effort}`, params: { reasoning_effort: effort } })),
    ...budgets.map(budget => ({ mode: `budget:${budget}`, params: { enable_thinking: true, thinking_budget: budget } })),
  ];

  console.log(JSON.stringify({
    endpoint,
    model,
    clipCount: clips.length,
    totalAudioSeconds: Number(totalSec.toFixed(1)),
    totalMp3MB: Number((totalMp3Bytes / (1024 * 1024)).toFixed(2)),
    totalBase64MB: Number((totalBase64Bytes / (1024 * 1024)).toFixed(2)),
    runs: runs.map(run => run.mode),
  }, null, 2));

  const results: BenchResult[] = [];
  for (const run of runs) {
    console.log(`\nRunning ${run.mode} ...`);
    const result = await runOne(endpoint, apiKey, model, run.mode, run.params, clips, locale, timeoutMs);
    results.push(result);
    console.log(JSON.stringify({
      mode: result.mode,
      ok: result.ok,
      status: result.status,
      ttftMs: result.ttftMs,
      firstContentMs: result.firstContentMs,
      totalMs: result.totalMs,
      reasoningChars: result.reasoningChars,
      contentChars: result.contentChars,
      jsonValid: result.jsonValid,
      scoredCriteria: result.scoredCriteria,
      usage: result.usage,
      ...(result.error ? { error: result.error } : {}),
    }, null, 2));
  }

  console.log("\nSummary:");
  console.table(results.map((item) => ({
    mode: item.mode,
    ok: item.ok,
    status: item.status,
    ttftMs: item.ttftMs,
    firstContentMs: item.firstContentMs,
    totalMs: item.totalMs,
    promptTokens: item.usage?.prompt_tokens ?? null,
    completionTokens: item.usage?.completion_tokens ?? null,
    reasoningTokens: (item.usage?.completion_tokens_details as Record<string, unknown> | undefined)?.reasoning_tokens ?? null,
    reasoningChars: item.reasoningChars,
    jsonValid: item.jsonValid,
    scored: `${item.scoredCriteria}/4`,
  })));
}

void main();
