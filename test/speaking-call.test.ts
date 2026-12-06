import assert from "node:assert/strict";
import { test } from "node:test";
import { api } from "../src/services/api.js";
import { SpeakingCall, type CallPhase } from "../src/services/speaking-call.js";
import type { SpeakingLine } from "../src/shared/speaking.js";
import { parts } from "../src/services/speaking-topics.js";

class Channel {
  readyState = "open";
  sent: { type: string; session?: { turn_detection: unknown; modalities: string[]; instructions: string; voice?: string } }[] = [];
  onmessage?: (event: { data: string }) => void;
  send(json: string) { this.sent.push(JSON.parse(json)); }
  emit(type: string, props = {}) { this.onmessage?.({ data: JSON.stringify({ type, ...props }) }); }
  close() { this.readyState = "closed"; }
}

for (const contextFails of [false, true]) test(`context failure=${contextFails}: VAD Part 2 waits for initialization and the last submission, then reviews the same audio session`, async t => {
  const local = new Channel(), remote = new Channel();
  let attached = false, stopped = false, closed = false;
  const track = { enabled: true, stop() { stopped = true; } };
  class Peer {
    connectionState = "connected";
    iceGatheringState = "complete";
    localDescription = { sdp: "v=0\r\na=candidate:1 1 UDP 1 127.0.0.1 3478 typ host\r\n" };
    ondatachannel?: (event: { channel: Channel }) => void;
    createDataChannel() { return local; }
    addTransceiver() { return { sender: { async replaceTrack() { attached = true; } } }; }
    async createOffer() { return this.localDescription; }
    async setLocalDescription() {}
    async setRemoteDescription() { this.ondatachannel?.({ channel: remote }); }
    getReceivers() { return []; }
    close() { closed = true; }
  }
  Object.defineProperty(globalThis, "RTCPeerConnection", { value: Peer, configurable: true });
  Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: {
    async getUserMedia() { return { getTracks: () => [track], getAudioTracks: () => [track] }; },
  } });
  t.mock.method(api, "speakingContext", async () => { if (contextFails) throw new Error("context unavailable"); return ({ memories: [{ id: "preference", content: "先给例子", scope: "speaking" as const, active: true, source: "user" as const, sourceId: null, topic: "", updatedAt: "" }] }); });
  t.mock.method(api, "speakingOffer", async () => ({ answer: "answer", callId: "test-call", voice: "Tina" }));
  const report = t.mock.method(api, "reportSpeakingUsage", async () => {});
  let phase: CallPhase = "connecting";
  let lines: SpeakingLine[] = [];
  let result: unknown;
  const call = new SpeakingCall(2, parts[2].topics[0], {
    phase: value => { phase = value; }, status() {}, audio() {}, lines: value => { lines = value; },
    finished: (final, feedback, reason) => { result = { final, feedback, reason }; },
  });
  try {
    await call.start();
    remote.emit("session.created");
    assert.deepEqual(remote.sent[0].session?.turn_detection, { type: "server_vad", silence_duration_ms: 1000, create_response: false, interrupt_response: false });
    assert.equal(remote.sent[0].session?.voice, "Tina");
    assert.doesNotMatch(remote.sent[0].session!.instructions, /先给例子/);
    assert.equal(attached, false);
    remote.emit("session.updated");
    assert.equal(phase, "preparing");
    assert.equal(attached, false);
    await call.beginSpeaking();
    assert.ok(attached);
    call.mute(true); assert.equal(track.enabled, false);
    call.mute(false); assert.equal(track.enabled, true);
    remote.emit("input_audio_buffer.speech_started");
    remote.emit("conversation.item.input_audio_transcription.delta", { item_id: "a", text: "A", stash: " park" });
    remote.emit("input_audio_buffer.speech_stopped");
    assert.deepEqual(remote.sent.map(event => event.type), ["session.update"]);
    call.finish();
    assert.ok(stopped);
    // VAD submits audio; the client must not send a manual commit or start a review early.
    assert.ok(!remote.sent.some(event => event.type === "input_audio_buffer.commit"));
    assert.deepEqual(remote.sent.map(event => event.type), ["session.update"]);
    remote.emit("input_audio_buffer.committed", { item_id: "a" });
    remote.emit("conversation.item.input_audio_transcription.completed", { item_id: "a", transcript: "A park." });
    assert.deepEqual(lines, [{ id: "a", role: "learner", text: "A park." }]);
    assert.deepEqual(remote.sent.at(-1)?.session?.modalities, ["text"]);
    assert.deepEqual(remote.sent.at(-1)?.session?.turn_detection, { type: "server_vad", silence_duration_ms: 1000, create_response: false, interrupt_response: false });
    assert.equal(remote.sent.at(-1)!.session!.instructions.includes("先给例子"), !contextFails);
    assert.match(remote.sent.at(-1)!.session!.instructions, /Assess only the supplied Part 2/);
    assert.match(remote.sent.at(-1)!.session!.instructions, /"transcript":"A park\.".*"audioCommitted":true.*"sampleId":"P2-1"/);
    assert.deepEqual(remote.sent.map(event => event.type), ["session.update", "session.update"]);
    remote.emit("session.updated");
    remote.emit("session.updated");
    assert.deepEqual(remote.sent.map(event => event.type), ["session.update", "session.update", "response.create"]);
    remote.emit("response.created", { response: { id: "review" } });
    const rating = { band: null, note: "回答太短。" };
    const feedback = { advice: "用一个例子展开。", quote: "A park.", revision: "It is a park.", criteria: {
      fluency: rating, vocabulary: rating, grammar: rating, pronunciation: rating,
    } };
    remote.emit("response.text.done", { response_id: "review", text: JSON.stringify(feedback) });
    const usage = { input_tokens: 42, output_tokens: 17 };
    remote.emit("response.done", { response: { id: "review", status: "completed", usage } });
    assert.deepEqual(report.mock.calls.map((call) => call.arguments), [["test-call", "review", usage]]);
    assert.deepEqual(result, { final: lines, feedback, reason: "" });
    assert.ok(closed);
    assert.equal(remote.readyState, "closed");
  } finally {
    call.interrupt();
    Reflect.deleteProperty(globalThis, "RTCPeerConnection");
    Reflect.deleteProperty(navigator, "mediaDevices");
  }
});

test("Part 2 practice rejects server auto-response during initialization", async t => {
  const local = new Channel(), remote = new Channel();
  class Peer {
    connectionState = "connected";
    iceGatheringState = "complete";
    localDescription = { sdp: "v=0\r\na=candidate:1 1 UDP 1 127.0.0.1 3478 typ host\r\n" };
    ondatachannel?: (event: { channel: Channel }) => void;
    createDataChannel() { return local; }
    addTransceiver() { return { sender: { async replaceTrack() {} } }; }
    async createOffer() { return this.localDescription; }
    async setLocalDescription() {}
    async setRemoteDescription() { this.ondatachannel?.({ channel: remote }); }
    getReceivers() { return []; }
    close() {}
  }
  Object.defineProperty(globalThis, "RTCPeerConnection", { value: Peer, configurable: true });
  Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: {
    async getUserMedia() { return { getTracks: () => [{ enabled: true, stop() {} }], getAudioTracks: () => [] }; },
  } });
  t.mock.method(api, "speakingContext", async () => ({ memories: [] }));
  t.mock.method(api, "speakingOffer", async () => ({ answer: "answer", callId: "test-call", voice: null }));

  let result: { final: SpeakingLine[]; feedback: unknown; reason: string } | undefined;
  const call = new SpeakingCall(2, parts[2].topics[0], {
    phase() {}, status() {}, audio() {}, lines() {},
    finished: (final, feedback, reason) => { result = { final, feedback, reason }; },
  });
  try {
    await call.start();
    remote.emit("session.created");
    remote.emit("session.updated", { session: { turn_detection: { create_response: true } } });
    assert.ok(result?.reason);
    assert.deepEqual(result?.final, []);
  } finally {
    call.interrupt();
    Reflect.deleteProperty(globalThis, "RTCPeerConnection");
    Reflect.deleteProperty(navigator, "mediaDevices");
  }
});

test("SpeakingCall.finish() clears pendingResponse after drain timeout instead of hanging", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1_000_000 });
  const local = new Channel(), remote = new Channel();
  class Peer {
    connectionState = "connected";
    iceGatheringState = "complete";
    localDescription = { sdp: "v=0\r\na=candidate:1 1 UDP 1 127.0.0.1 3478 typ host\r\n" };
    ondatachannel?: (event: { channel: Channel }) => void;
    createDataChannel() { return local; }
    addTransceiver() { return { sender: { async replaceTrack() {} } }; }
    async createOffer() { return this.localDescription; }
    async setLocalDescription() {}
    async setRemoteDescription() { this.ondatachannel?.({ channel: remote }); }
    getReceivers() { return []; }
    close() {}
  }
  Object.defineProperty(globalThis, "RTCPeerConnection", { value: Peer, configurable: true });
  Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: {
    async getUserMedia() { return { getTracks: () => [{ enabled: true, stop() {} }], getAudioTracks: () => [] }; },
  } });
  t.mock.method(api, "speakingContext", async () => ({ memories: [] }));
  t.mock.method(api, "speakingOffer", async () => ({ answer: "answer", callId: "test-call", voice: null }));

  let result: { final: SpeakingLine[]; feedback: unknown; reason: string } | undefined;
  const call = new SpeakingCall(1, parts[1].topics[0], {
    phase() {}, status() {}, audio() {}, lines() {},
    finished: (final, feedback, reason) => { result = { final, feedback, reason }; },
  });
  try {
    await call.start();
    remote.emit("session.created");
    remote.emit("session.updated");
    for (let i = 0; i < 5; i++) await Promise.resolve();
    remote.emit("response.created", { response: { id: "opening" } });
    remote.emit("response.done", { response: { id: "opening", status: "completed" } });
    remote.emit("input_audio_buffer.speech_started", { item_id: "u1" });
    remote.emit("input_audio_buffer.speech_stopped", { item_id: "u1" });
    remote.emit("input_audio_buffer.committed", { item_id: "u1" });
    remote.emit("conversation.item.input_audio_transcription.completed", { item_id: "u1", transcript: "I enjoy the parks near my home." });
    // pendingResponse is now true because response.created never arrived; finish() must still recover at 6s.
    call.finish();
    const isReviewConfig = (event: { session?: { modalities: string[] } }) =>
      event.session?.modalities.length === 1 && event.session.modalities[0] === "text";
    assert.ok(!remote.sent.some(isReviewConfig));
    t.mock.timers.tick(6_000);
    assert.equal(result, undefined);
    assert.deepEqual(remote.sent.at(-1)?.session?.modalities, ["text"]);
    assert.deepEqual(remote.sent.at(-1)?.session?.turn_detection, { type: "server_vad", silence_duration_ms: 3000, create_response: false, interrupt_response: false });
  } finally {
    call.interrupt();
    Reflect.deleteProperty(globalThis, "RTCPeerConnection");
    Reflect.deleteProperty(navigator, "mediaDevices");
  }
});

test("SpeakingCall collects review feedback from response.text.delta and reports incomplete status errors", async t => {
  const local = new Channel(), remote = new Channel();
  class Peer {
    connectionState = "connected";
    iceGatheringState = "complete";
    localDescription = { sdp: "v=0\r\na=candidate:1 1 UDP 1 127.0.0.1 3478 typ host\r\n" };
    ondatachannel?: (event: { channel: Channel }) => void;
    createDataChannel() { return local; }
    addTransceiver() { return { sender: { async replaceTrack() {} } }; }
    async createOffer() { return this.localDescription; }
    async setLocalDescription() {}
    async setRemoteDescription() { this.ondatachannel?.({ channel: remote }); }
    getReceivers() { return []; }
    close() {}
  }
  Object.defineProperty(globalThis, "RTCPeerConnection", { value: Peer, configurable: true });
  Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: {
    async getUserMedia() { return { getTracks: () => [{ enabled: true, stop() {} }], getAudioTracks: () => [] }; },
  } });
  t.mock.method(api, "speakingContext", async () => ({ memories: [] }));
  t.mock.method(api, "speakingOffer", async () => ({ answer: "answer", callId: "test-call", voice: null }));

  let result: { final: SpeakingLine[]; feedback: unknown; reason: string } | undefined;
  const call = new SpeakingCall(2, parts[2].topics[0], {
    phase() {}, status() {}, audio() {}, lines() {},
    finished: (final, feedback, reason) => { result = { final, feedback, reason }; },
  });
  try {
    await call.start();
    remote.emit("session.created");
    remote.emit("session.updated");
    await call.beginSpeaking();
    remote.emit("input_audio_buffer.committed", { item_id: "a" });
    remote.emit("conversation.item.input_audio_transcription.completed", { item_id: "a", transcript: "A park." });
    call.finish();
    remote.emit("session.updated");
    remote.emit("response.created", { response: { id: "review" } });
    const rating = { band: null, note: "回答太短。" };
    const feedback = { advice: "用一个例子展开。", quote: "A park.", revision: "It is a park.", criteria: {
      fluency: rating, vocabulary: rating, grammar: rating, pronunciation: rating,
    } };
    const json = JSON.stringify(feedback);
    remote.emit("response.text.delta", { response_id: "review", delta: json.slice(0, 20) });
    remote.emit("response.text.delta", { delta: json.slice(20) });
    remote.emit("response.done", { response: { id: "review", status: "completed" } });
    assert.deepEqual(result, { final: [{ id: "a", role: "learner", text: "A park." }], feedback, reason: "" });
  } finally {
    call.interrupt();
    Reflect.deleteProperty(globalThis, "RTCPeerConnection");
    Reflect.deleteProperty(navigator, "mediaDevices");
  }
});
