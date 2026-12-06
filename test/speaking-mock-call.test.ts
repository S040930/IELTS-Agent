import assert from "node:assert/strict";
import { test } from "node:test";
import { speakingBank } from "../server/content/speaking-bank.js";
import { api } from "../src/services/api.js";
import { SpeakingMockCall, type MockStage, type SpeakingMockBundle } from "../src/services/speaking-mock-call.js";
import type { SpeakingTurnRecorderLike } from "../src/services/speaking-recorder.js";
import { drawSpeakingMock } from "../src/services/speaking-topics.js";
import type { SpeakingReviewFailure } from "../src/shared/speaking.js";

const timedWrapUp = 'Say exactly: "Thank you."';
const mp3 = new Blob([new Uint8Array([0xFF, 0xFB, 0x90, 0x64, ...new Uint8Array(300)])], { type: "audio/mpeg" });

interface HarnessChannel {
  emit(type: string, props?: Record<string, unknown>): void;
}

interface Harness {
  call: SpeakingMockCall;
  channel: HarnessChannel;
  paper: ReturnType<typeof drawSpeakingMock>;
  instructions: string[];
  responses: string[];
  finished: Array<{ bundle: SpeakingMockBundle | null; reason: string; failure?: SpeakingReviewFailure }>;
  gainNodes: Array<{ gain: { value: number }; connectedTo: unknown[] }>;
  analyserTargets: unknown[];
  destination: unknown;
  recorder: {
    begins: string[]; ends: string[]; discards: string[]; flushed: number; disposed: number;
  };
  until(predicate: () => boolean, limit: number): Promise<void>;
  answer(text: string, confirm?: boolean): string;
  tick(ms: number): void;
  nextId(): string;
  disconnect(): void;
  get stage(): MockStage | undefined;
  get lastInstruction(): string;
  get mic(): { enabled: boolean; stop(): void } | undefined;
  get closing(): boolean;
  suppressAudio(): void;
}

function createHarness(t: { mock: { timers: { enable: (opts: { apis: ("Date" | "setInterval" | "setTimeout")[]; now: number }) => void; tick: (ms: number) => void }; method: typeof import("node:test").mock.method }; after: (fn: () => void) => void }): Harness {
  t.mock.timers.enable({ apis: ["Date", "setInterval", "setTimeout"], now: 1_000_000 });
  let voiceUntil = 0;
  let lastInstruction = "";
  let sequence = 0;
  let stage: MockStage | undefined;
  let microphone: { enabled: boolean; stop(): void } | undefined;
  let closing = false;
  let hasInput = false;
  const instructions: string[] = [];
  const responses: string[] = [];
  const gainNodes: Array<{ gain: { value: number }; connectedTo: unknown[] }> = [];
  const analyserTargets: unknown[] = [];
  const paper = drawSpeakingMock(speakingBank, () => 0);
  const recorder = { begins: [] as string[], ends: [] as string[], discards: [] as string[], flushed: 0, disposed: 0 };

  class Channel {
    readyState = "open";
    onmessage?: (event: { data: string }) => void;
    emit(type: string, props = {}) { this.onmessage?.({ data: JSON.stringify({ type, ...props }) }); }
    send(raw: string) {
      const { type, session, item, response } = JSON.parse(raw);
      if (type === "conversation.item.create") {
        assert.equal(item.role, "user");
        assert.ok(item.content[0].text);
        hasInput = true;
      }
      if (type === "session.update") {
        lastInstruction = session.instructions;
        instructions.push(lastInstruction);
        // The mock must never switch this live session into a text review.
        assert.notEqual(session.modalities?.length === 1 && session.modalities[0], "text");
        if (session.input_audio_transcription) assert.equal(session.turn_detection.create_response, false);
        if (lastInstruction.includes(timedWrapUp)) {
          setTimeout(() => this.emit("session.updated"), 200);
          return;
        }
        this.emit("session.updated");
      }
      if (type !== "response.create") return;
      assert.equal(hasInput, true, "The opening response must have input or conversation history");
      if (response?.instructions) {
        lastInstruction = response.instructions;
        instructions.push(lastInstruction);
      }
      responses.push(lastInstruction);
      assert.ok(!lastInstruction.includes("Assess all three parts"), "The live session must not request a review");
      const id = "response-" + ++sequence;
      this.emit("response.created", { response: { id } });
      voiceUntil = Date.now() + 720;
      closing ||= lastInstruction.includes("the end of the speaking test");
      this.emit("response.audio_transcript.done", {
        response_id: id, item_id: id,
        transcript: lastInstruction.includes("full name") ? "Could you tell me your full name, please?" : "An examiner prompt.",
      });
      this.emit("response.done", { response: { id, status: "completed" } });
    }
    close() { this.readyState = "closed"; }
  }
  const channel = new Channel();
  let peerInstance: {
    connectionState: string; onconnectionstatechange?: () => void; disconnect(): void; close(): void;
  } | undefined;
  class Peer {
    connectionState = "connected";
    iceGatheringState = "complete";
    localDescription = { sdp: "v=0\r\na=candidate:1 1 UDP 1 127.0.0.1 3478 typ host\r\n" };
    ondatachannel?: (event: { channel: Channel }) => void;
    onconnectionstatechange?: () => void;
    ontrack?: (event: { track: unknown }) => void;
    constructor() { peerInstance = this; }
    createDataChannel() { return channel; }
    addTransceiver() { return { sender: { async replaceTrack() {} } }; }
    async createOffer() { return this.localDescription; }
    async setLocalDescription() {}
    async setRemoteDescription() {
      this.ontrack?.({ track: { stop() {} } });
      this.ondatachannel?.({ channel });
      channel.emit("session.created");
    }
    getReceivers() { return []; }
    close() {}
    disconnect() { this.connectionState = "disconnected"; this.onconnectionstatechange?.(); }
  }
  const destination = { kind: "destination" };
  class Audio {
    state = "running";
    destination = destination;
    async resume() {}
    async close() { this.state = "closed"; }
    createGain() {
      const node = { gain: { value: 1 }, connectedTo: [] as unknown[], connect(target: unknown) { this.connectedTo.push(target); }, disconnect() {} };
      gainNodes.push(node);
      return node;
    }
    createAnalyser() {
      return { connect(target: unknown) { analyserTargets.push(target); }, disconnect() {}, getFloatTimeDomainData(samples: Float32Array) { samples.fill(Date.now() < voiceUntil ? 0.03 : 0); } };
    }
    createMediaStreamSource() { return { connect() {}, disconnect() {} }; }
  }
  const overrides = { RTCPeerConnection: Peer, MediaStream: class {}, AudioContext: Audio };
  const descriptors = new Map(Object.keys(overrides).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(overrides)) Object.defineProperty(globalThis, key, { value, configurable: true });
  const media = Object.getOwnPropertyDescriptor(navigator, "mediaDevices");
  Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: {
    async getUserMedia() {
      microphone = { enabled: true, stop() {} };
      return { getTracks: () => [microphone], getAudioTracks: () => [microphone] };
    },
  } });
  t.mock.method(api, "speakingOffer", async () => ({ answer: "answer", callId: null, voice: null }));
  const finished: Harness["finished"] = [];
  const fakeRecorder: SpeakingTurnRecorderLike = {
    beginTurn(turnId) { recorder.begins.push(turnId); },
    endTurn(turnId) {
      recorder.ends.push(turnId);
      return Promise.resolve({ blob: mp3, durationMs: 1_000 + recorder.ends.length * 10 });
    },
    discardTurn(turnId) { recorder.discards.push(turnId); },
    flushAll() { recorder.flushed += 1; return Promise.resolve(); },
    dispose() { recorder.disposed += 1; },
  };
  const call = new SpeakingMockCall(paper, {
    stage(value) { stage = value; },
    finished(bundle, reason, failure) { finished.push({ bundle, reason, failure }); },
  }, async () => fakeRecorder);
  t.after(() => {
    call.interrupt();
    for (const [key, descriptor] of descriptors) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
    if (media) Object.defineProperty(navigator, "mediaDevices", media);
    else Reflect.deleteProperty(navigator, "mediaDevices");
  });

  async function until(predicate: () => boolean, limit: number) {
    const stopAt = Date.now() + limit;
    while (!predicate() && Date.now() < stopAt) {
      t.mock.timers.tick(60);
      await Promise.resolve();
    }
    assert.ok(predicate(), `Timed out at ${JSON.stringify(stage)}`);
  }
  function answer(text: string, confirm = true) {
    const item_id = "learner-" + ++sequence;
    channel.emit("input_audio_buffer.speech_started", { item_id });
    channel.emit("input_audio_buffer.speech_stopped", { item_id });
    channel.emit("input_audio_buffer.committed", { item_id });
    if (confirm) channel.emit("conversation.item.input_audio_transcription.completed", { item_id, transcript: text });
    return item_id;
  }
  return {
    call, channel, paper, instructions, responses, finished, gainNodes, analyserTargets, destination, recorder,
    until, answer, tick: ms => t.mock.timers.tick(ms), nextId: () => "learner-" + ++sequence,
    disconnect() { peerInstance?.disconnect(); },
    get stage() { return stage; },
    get lastInstruction() { return lastInstruction; },
    get mic() { return microphone; },
    get closing() { return closing; },
    suppressAudio() { voiceUntil = 0; },
  };
}

async function beginExam(h: Harness) {
  await h.call.start();
  h.tick(60);
  await h.until(() => h.lastInstruction.includes("full name") && h.stage?.status === "answer", 2_500);
  const alias = h.answer("My full name is Test Alias.");
  await h.until(() => h.lastInstruction.includes("What shall I call you") && h.stage?.status === "answer", 5_000);
  h.answer("Please call me Test.");
  await h.until(() => h.lastInstruction.includes("Do you work or are you a student?"), 5_000);
  await h.until(() => h.stage?.status === "answer", 2_500);
  return alias;
}

async function answerPart1Round(h: Harness, text: string) {
  const previous = h.lastInstruction;
  h.answer(text);
  await h.until(() => h.stage?.part !== 1 || (h.stage?.status === "answer" && h.lastInstruction !== previous), 8_000);
}

async function continuePart1(h: Harness) {
  while (h.stage?.part === 1) await answerPart1Round(h, "A concise Part 1 answer about my routine.");
}

async function finishPart1(h: Harness, firstAnswer = "I work as a teacher.") {
  await answerPart1Round(h, firstAnswer);
  await continuePart1(h);
}

async function finishPart2(h: Harness) {
  await h.until(() => h.stage?.status === "preparing", 25_000);
  h.tick(60_500);
  await h.until(() => h.stage?.status === "longTurn", 2_500);
  const talkBegan = Date.now();
  h.answer("This is the first example from my long turn.");
  while (Date.now() - talkBegan < 4_000) h.tick(60);
  h.answer("This is another example, after a natural pause.");
  while (Date.now() - talkBegan < 7_000) h.tick(60);
  const responseCount = h.responses.filter(value => value.includes("Can you tell me anything more")).length;
  const last = h.nextId();
  h.channel.emit("input_audio_buffer.speech_started", { item_id: last });
  while (Date.now() - talkBegan < 119_900) h.tick(60);
  assert.equal(h.responses.filter(value => value.includes("Can you tell me anything more")).length, responseCount);
  assert.ok(h.mic?.enabled);
  await h.until(() => h.mic?.enabled === false, 500);
  h.channel.emit("input_audio_buffer.speech_stopped", { item_id: last });
  h.channel.emit("input_audio_buffer.committed", { item_id: last });
  h.channel.emit("conversation.item.input_audio_transcription.completed", {
    item_id: last, transcript: "This is the final sentence at the time limit.",
  });
  await h.until(() => h.stage?.part === 3 || h.stage?.status === "answer", 8_000);
  while (h.stage?.part === 2) {
    await h.until(() => h.stage?.part !== 2 || h.stage?.status === "answer", 8_000);
    if (h.stage?.part !== 2) break;
    h.answer("A short personal follow-up answer.");
    await h.until(() => h.stage?.part !== 2 || h.stage?.status !== "answer", 8_000);
  }
}

async function finishPart3(h: Harness, answerText = "A concise Part 3 answer.") {
  await h.until(() => h.stage?.part === 3 && h.stage?.status === "answer", 6_000);
  while (!h.closing) {
    await h.until(() => h.closing || h.stage?.status === "answer", 8_000);
    if (h.closing) break;
    h.answer(answerText);
    await h.until(() => h.closing || h.stage?.status !== "answer", 8_000);
  }
  await h.until(() => h.finished.length === 1, 8_000);
  return h.finished[0]!;
}

test("one live session packages per-turn MP3s for the post-exam assessment", async t => {
  const h = createHarness(t);
  const alias = await beginExam(h);
  // The first formal Part 1 question is already open; both identity turns were not recorded.
  assert.equal(h.recorder.begins.length, 1);
  await finishPart1(h);
  await finishPart2(h);
  const final = await finishPart3(h);
  assert.ok(final.bundle);
  assert.equal(final.reason, "");
  assert.equal(final.failure, undefined);
  assert.equal(h.recorder.disposed, 1);
  assert.ok(h.recorder.flushed >= 1);
  assert.ok(h.responses.every(value => !value.includes("Assess all three parts")));
  assert.ok(h.instructions.every(value => !value.includes("Assess all three parts")));

  const { sections, manifest, audio } = final.bundle;
  assert.deepEqual(Object.keys(sections), ["1", "2", "3"]);
  assert.ok(!Object.values(sections).some(section => section.lines.some(line => line.id === alias)));
  assert.ok(!manifest.parts.some(part => part.answers.some(answer => answer.transcript?.includes("Test Alias"))));
  assert.deepEqual(manifest.parts.map(part => part.part), [1, 2, 3]);
  assert.ok(manifest.parts[1]!.answers.length >= 1);
  const p1 = manifest.parts[0]!.answers;
  const p2 = manifest.parts[1]!.answers;
  const p3 = manifest.parts[2]!.answers;
  assert.ok(p1.length >= 2 && p3.length >= 2);
  assert.equal(p1.at(-1)!.sampleId, `P1-${p1.length}`);
  assert.equal(p2[0]!.sampleId, "P2-1");
  assert.equal(p3.at(-1)!.sampleId, `P3-${p3.length}`);
  assert.equal(p2[0]!.question, h.paper[2].prompt);
  assert.ok(manifest.parts.every(part => part.task && part.questions.length > 0));
  assert.equal(Object.keys(audio).length, p1.length + p2.length + p3.length);
  assert.ok(Object.values(audio).every(blob => blob instanceof Blob && blob.type === "audio/mpeg"));
  assert.deepEqual(h.recorder.ends.length, h.recorder.begins.length);
  assert.ok(manifest.parts[0]!.answers.every(answer => answer.audio && answer.transcript));
});

test("pure clarification turns stay in the transcript but are discarded from the assessment", async t => {
  const h = createHarness(t);
  await beginExam(h);
  h.answer("I work as a teacher.");
  await h.until(() => h.lastInstruction.includes("What kind of work do you do?") && h.stage?.status === "answer", 6_000);
  const clarification = h.answer("Could you repeat the question?");
  await h.until(() => h.lastInstruction.includes("Repeat this question exactly"), 6_000);
  await h.until(() => h.stage?.status === "answer", 3_000);
  await answerPart1Round(h, "I teach mathematics to secondary students.");
  await continuePart1(h);
  await finishPart2(h);
  const final = await finishPart3(h);
  assert.ok(final.bundle);
  assert.ok(h.recorder.discards.length === 1);
  assert.ok(final.bundle.sections[1].lines.some(line => line.id === clarification && line.text === "Could you repeat the question?"));
  assert.ok(!final.bundle.manifest.parts[0]!.answers.some(answer => answer.transcript?.includes("Could you repeat")));
  assert.ok(final.bundle.manifest.parts[0]!.answers.some(answer => answer.transcript?.includes("I teach mathematics")));
});

test("late transcripts return to their own recorded turn", async t => {
  const h = createHarness(t);
  await beginExam(h);
  const previous = h.lastInstruction;
  const late = h.answer("This answer arrives without a transcript yet.", false);
  await h.until(() => h.stage?.status === "answer" && h.lastInstruction !== previous, 8_000);
  h.channel.emit("conversation.item.input_audio_transcription.completed", {
    item_id: late, transcript: "This late transcript still belongs to the first answer.",
  });
  await finishPart1(h);
  await finishPart2(h);
  const final = await finishPart3(h);
  const answer = final.bundle?.manifest.parts[0]?.answers.find(item => item.transcript?.includes("late transcript"));
  assert.ok(answer);
  assert.ok(final.bundle?.sections[1].lines.some(line => line.id === late && line.text?.includes("late transcript")));
});

test("Part 2 continuations and follow-ups share one group ID", async t => {
  const h = createHarness(t);
  await beginExam(h);
  await finishPart1(h);
  await h.until(() => h.stage?.status === "preparing", 25_000);
  h.tick(60_500);
  await h.until(() => h.stage?.status === "longTurn", 2_500);
  h.answer("This is my example, and that's all.");
  await h.until(() => h.lastInstruction.includes("Can you tell me anything more about that?"), 6_000);
  await h.until(() => h.stage?.status === "longTurn" && Boolean(h.mic?.enabled), 3_000);
  h.answer("Here is one more detail about the same example.");
  await h.until(() => h.stage?.part !== 2 || h.stage?.status !== "longTurn", 12_000);
  while (h.stage?.part === 2) {
    await h.until(() => h.stage?.part !== 2 || h.stage?.status === "answer", 12_000);
    if (h.stage?.part !== 2) break;
    h.answer("A short personal follow-up answer.");
    await h.until(() => h.stage?.part !== 2 || h.stage?.status !== "answer", 12_000);
  }
  const final = await finishPart3(h);
  const part2 = final.bundle!.manifest.parts[1]!.answers;
  const part1 = final.bundle!.manifest.parts[0]!.answers;
  assert.ok(part2.length >= 2);
  assert.equal(new Set(part2.map(answer => answer.groupId)).size, 1);
  assert.ok(part2.every(answer => answer.groupId));
  assert.ok(part1.every(answer => answer.groupId === undefined));
});

test("a disconnect before the interview ends returns no bundle and keeps a retry path", async t => {
  const h = createHarness(t);
  await beginExam(h);
  h.disconnect();
  await h.until(() => h.finished.length === 1, 7_000);
  assert.equal(h.finished[0]!.bundle, null);
  assert.ok(h.finished[0]!.reason);
  assert.equal(h.finished[0]!.failure, undefined);
});

test("Web Audio attaches a zero-gain sink and recovers if live playback drains while blocked", async t => {
  const h = createHarness(t);
  await h.call.start();
  assert.equal(h.gainNodes.length, 1);
  assert.equal(h.gainNodes[0]!.gain.value, 0);
  assert.equal(h.analyserTargets[0], h.gainNodes[0]);
  assert.equal(h.gainNodes[0]!.connectedTo[0], h.destination);

  h.call.setPlaybackBlocked(true);
  h.suppressAudio();
  h.tick(3_000);
  assert.equal(h.finished.length, 0);
  h.call.setPlaybackBlocked(false);
  h.suppressAudio();
  await h.until(() => h.responses.filter(value => value.includes("full name")).length === 2, 2_500);
  await h.until(() => h.stage?.status === "answer", 2_500);
  assert.equal(h.finished.length, 0);
});
