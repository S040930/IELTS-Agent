import assert from "node:assert/strict";
import { test } from "node:test";
import { api } from "../src/services/api.js";
import { SpeakingCall, type CallPhase, type SpeakingPracticeBundle } from "../src/services/speaking-call.js";
import type { SpeakingTurnRecorderLike } from "../src/services/speaking-recorder.js";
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

function fakeRecorder(): SpeakingTurnRecorderLike {
  const turns = new Set<string>();
  return {
    beginTurn(turnId) { turns.add(turnId); },
    async endTurn(turnId) {
      if (!turns.has(turnId)) return null;
      return { blob: new Blob(["ID3mockmp3"], { type: "audio/mpeg" }), durationMs: 2400 };
    },
    discardTurn(turnId) { turns.delete(turnId); },
    async flushAll() {},
    dispose() { turns.clear(); },
  };
}

test("VAD Part 2 records learner audio and builds a practice bundle without realtime review", async t => {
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
  t.mock.method(api, "speakingOffer", async () => ({ answer: "answer", callId: "test-call", voice: "Tina" }));

  let phase: CallPhase = "connecting";
  let lines: SpeakingLine[] = [];
  let result: { final: SpeakingLine[]; bundle: SpeakingPracticeBundle | null; reason: string } | undefined;
  const call = new SpeakingCall(2, parts[2].topics[0], {
    phase: value => { phase = value; }, status() {}, audio() {}, lines: value => { lines = value; },
    finished: (final, bundle, reason) => { result = { final, bundle, reason }; },
  }, { createRecorder: async () => fakeRecorder() });
  try {
    await call.start();
    remote.emit("session.created");
    assert.deepEqual(remote.sent[0].session?.turn_detection, { type: "server_vad", silence_duration_ms: 1000, create_response: false, interrupt_response: false });
    assert.equal(remote.sent[0].session?.voice, "Tina");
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
    call.finish();
    assert.equal(track.enabled, false);
    remote.emit("input_audio_buffer.committed", { item_id: "a" });
    remote.emit("conversation.item.input_audio_transcription.completed", { item_id: "a", transcript: "A park." });
    for (let i = 0; i < 5; i++) await Promise.resolve();
    assert.deepEqual(lines, [{ id: "a", role: "learner", text: "A park." }]);
    assert.deepEqual(remote.sent.map(event => event.type), ["session.update", "input_audio_buffer.commit"]);
    assert.equal(result?.reason, "");
    assert.deepEqual(result?.final, lines);
    assert.equal(result?.bundle?.part, 2);
    assert.equal(result?.bundle?.answers.length, 1);
    assert.equal(result?.bundle?.answers[0].sampleId, "P2-1");
    assert.equal(result?.bundle?.answers[0].transcript, "A park.");
    assert.equal(result?.bundle?.answers[0].audio, true);
    assert.ok(result?.bundle?.audio["P2-1"] instanceof Blob);
    assert.ok(closed);
    assert.ok(stopped);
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
  t.mock.method(api, "speakingOffer", async () => ({ answer: "answer", callId: "test-call", voice: null }));

  let result: { final: SpeakingLine[]; bundle: unknown; reason: string } | undefined;
  const call = new SpeakingCall(2, parts[2].topics[0], {
    phase() {}, status() {}, audio() {}, lines() {},
    finished: (final, bundle, reason) => { result = { final, bundle, reason }; },
  }, { createRecorder: async () => null });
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

test("SpeakingCall.finish() clears pendingTranscripts after drain timeout and returns transcript bundle", async t => {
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
  t.mock.method(api, "speakingOffer", async () => ({ answer: "answer", callId: "test-call", voice: null }));

  let result: { final: SpeakingLine[]; bundle: SpeakingPracticeBundle | null; reason: string } | undefined;
  const call = new SpeakingCall(1, parts[1].topics[0], {
    phase() {}, status() {}, audio() {}, lines() {},
    finished: (final, bundle, reason) => { result = { final, bundle, reason }; },
  }, { createRecorder: async () => null });
  try {
    await call.start();
    remote.emit("session.created");
    remote.emit("session.updated");
    for (let i = 0; i < 5; i++) await Promise.resolve();
    remote.emit("input_audio_buffer.speech_started", { item_id: "u1" });
    remote.emit("input_audio_buffer.speech_stopped", { item_id: "u1" });
    remote.emit("input_audio_buffer.committed", { item_id: "u1" });
    remote.emit("conversation.item.input_audio_transcription.completed", { item_id: "u1", transcript: "I enjoy the parks near my home." });
    remote.emit("input_audio_buffer.speech_started", { item_id: "u2" });
    call.finish();
    assert.equal(result, undefined);
    t.mock.timers.tick(5_000);
    for (let i = 0; i < 5; i++) await Promise.resolve();
    const done = result as { final: SpeakingLine[]; bundle: SpeakingPracticeBundle | null; reason: string } | undefined;
    assert.ok(done);
    assert.equal(done.reason, "");
    assert.equal(done.bundle?.answers.length, 1);
    assert.equal(done.bundle?.answers[0].transcript, "I enjoy the parks near my home.");
    assert.equal(done.bundle?.answers[0].audio, false);
  } finally {
    call.interrupt();
    Reflect.deleteProperty(globalThis, "RTCPeerConnection");
    Reflect.deleteProperty(navigator, "mediaDevices");
  }
});

test("practice mutes the microphone while the examiner responds and ignores residual echo", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1_000_000 });
  const local = new Channel(), remote = new Channel();
  let track: { enabled: boolean; stop(): void } | undefined;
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
    async getUserMedia() {
      track = { enabled: true, stop() {} };
      return { getTracks: () => [track], getAudioTracks: () => [track] };
    },
  } });
  t.mock.method(api, "speakingOffer", async () => ({ answer: "answer", callId: null, voice: null }));

  let lines: SpeakingLine[] = [];
  const call = new SpeakingCall(1, parts[1].topics[0], {
    phase() {}, status() {}, audio() {}, lines: value => { lines = value; }, finished() {},
  }, { createRecorder: async () => null });
  try {
    await call.start();
    remote.emit("session.created");
    remote.emit("session.updated");
    for (let i = 0; i < 5; i++) await Promise.resolve();
    assert.ok(track);
    assert.equal(track.enabled, true);

    remote.emit("response.created", { response: { id: "examiner-1" } });
    assert.equal(track.enabled, false);

    remote.emit("input_audio_buffer.speech_started", { item_id: "echo-1" });
    remote.emit("input_audio_buffer.speech_stopped", { item_id: "echo-1" });
    remote.emit("input_audio_buffer.committed", { item_id: "echo-1" });
    remote.emit("conversation.item.input_audio_transcription.completed", {
      item_id: "echo-1", transcript: "This is the examiner.",
    });
    assert.deepEqual(lines, []);

    remote.emit("response.done", { response: { id: "examiner-1", status: "completed" } });
    t.mock.timers.tick(900);
    for (let i = 0; i < 5; i++) await Promise.resolve();
    assert.equal(track.enabled, true);
  } finally {
    call.interrupt();
    Reflect.deleteProperty(globalThis, "RTCPeerConnection");
    Reflect.deleteProperty(navigator, "mediaDevices");
  }
});
