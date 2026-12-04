import assert from "node:assert/strict";
import { test } from "node:test";
import { speakingBank } from "../server/content/speaking-bank.js";
import { api } from "../src/services/api.js";
import { SpeakingMockCall, type MockStage } from "../src/services/speaking-mock-call.js";
import { drawSpeakingMock } from "../src/services/speaking-topics.js";
import { speakingBand, type SpeakingFeedback, type SpeakingMockSections } from "../src/shared/speaking.js";

for (const outcome of ["completed", "early-long-turn", "review-disconnect", "interview-disconnect"] as const) {
  test(`continuous speaking mock, ${outcome}`, async t => {
    t.mock.timers.enable({ apis: ["Date", "setInterval", "setTimeout"], now: 1_000_000 });
    let voiceUntil = 0;
    let peer: Peer;
    let microphone: { enabled: boolean; stop(): void };
    let stage: MockStage | undefined;
    let lastInstruction = "";
    let closing = false;
    let sequence = 0;
    let hasInput = false;
    const stops: string[] = [];
    const instructions: string[] = [];
    const stages: MockStage[] = [];
    const stageTimes: Array<{ stage: MockStage; time: number }> = [];
    const requests: string[] = [];
    const paper = drawSpeakingMock(speakingBank, () => 0);
    const spoken = "It gives me a good reason to get outdoors.";
    const rating = (band: number | null) => ({ band, note: "Evidence from the interview." });
    const feedback: SpeakingFeedback = {
      advice: "Use a specific example.",
      quote: "",
      revision: "",
      criteria: { fluency: rating(6), grammar: rating(7), vocabulary: rating(6), pronunciation: rating(7) },
    };
    const audioEvidence = [
      { sampleId: "P1-1", observation: "A pause mid-clause breaks up the first answer." },
      { sampleId: "P2-1", observation: "The opening of the long turn flows in clear thought groups." },
    ];
    const textEvidence = [{ sampleId: "P1-1", observation: "Uses a natural expression to give a reason.", quote: "a good reason to get outdoors" }];
    const reviewPayload = { ...feedback, quote: "Call me Test Alias.", revision: "You can call me Test Alias.", criteria: {
      fluency: { ...feedback.criteria.fluency, evidence: audioEvidence },
      vocabulary: { ...feedback.criteria.vocabulary, evidence: textEvidence },
      grammar: { ...feedback.criteria.grammar, evidence: textEvidence },
      pronunciation: { ...feedback.criteria.pronunciation, evidence: audioEvidence },
    } };
    const result: Array<{ sections: SpeakingMockSections | null; feedback: SpeakingFeedback | null; reason: string }> = [];

    class Channel {
      readyState = "open";
      onmessage?: (event: { data: string }) => void;
      emit(type: string, props = {}) { this.onmessage?.({ data: JSON.stringify({ type, ...props }) }); }
      send(raw: string) {
        const { type, session, item, response } = JSON.parse(raw);
        requests.push(type);
        if (type === "conversation.item.create") {
          assert.equal(item.role, "user");
          assert.ok(item.content[0].text);
          hasInput = true;
        }
        if (type === "session.update") {
          lastInstruction = session.instructions;
          instructions.push(lastInstruction);
          if (session.input_audio_transcription) assert.equal(session.turn_detection.create_response, false);
          this.emit("session.updated");
        }
        if (type !== "response.create") return;
        assert.equal(hasInput, true, "The opening response must have input or conversation history");
        assert.equal(response?.instructions, lastInstruction, "Each response must carry the current turn instructions");
        const id = "response-" + ++sequence;
        this.emit("response.created", { response: { id } });
        if (lastInstruction.includes("Assess all three parts")) {
          if (outcome === "review-disconnect") {
            peer.disconnect();
            return;
          }
          this.emit("response.text.done", { response_id: id, text: JSON.stringify(reviewPayload) });
        } else {
          // The Part 2 instructions take longer than a short question when spoken aloud.
          voiceUntil = Date.now() + (lastInstruction.includes("Announce Part 2") ? 20_000 : 720);
          closing ||= lastInstruction.includes("the end of the speaking test");
          this.emit("response.audio_transcript.done", { response_id: id, item_id: id, transcript: lastInstruction.includes("full name") ? "Could you tell me your full name, please?" : "An examiner prompt." });
        }
        // Generation completes immediately in the mock, before the audio has drained.
        this.emit("response.done", { response: { id, status: "completed" } });
      }
      close() { this.readyState = "closed"; }
    }
    const channel = new Channel();
    class Peer {
      connectionState = "connected";
      iceGatheringState = "complete";
      localDescription = { sdp: "v=0\r\na=candidate:1 1 UDP 1 127.0.0.1 3478 typ host\r\n" };
      ondatachannel?: (event: { channel: Channel }) => void;
      onconnectionstatechange?: () => void;
      ontrack?: (event: { track: unknown }) => void;
      constructor() { peer = this; }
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
      close() { stops.push("peer"); }
      disconnect() { this.connectionState = "disconnected"; this.onconnectionstatechange?.(); }
    }
    class Audio {
      state = "running";
      async resume() {}
      async close() { this.state = "closed"; }
      createAnalyser() {
        return { connect() {}, getFloatTimeDomainData(samples: Float32Array) { samples.fill(Date.now() < voiceUntil ? 0.03 : 0); } };
      }
      createMediaStreamSource() { return { connect() {}, disconnect() {} }; }
    }
    const overrides = { RTCPeerConnection: Peer, MediaStream: class {}, AudioContext: Audio };
    const descriptors = new Map(Object.keys(overrides).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
    for (const [key, value] of Object.entries(overrides)) Object.defineProperty(globalThis, key, { value, configurable: true });
    const media = Object.getOwnPropertyDescriptor(navigator, "mediaDevices");
    Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: {
      async getUserMedia() {
        microphone = { enabled: true, stop() { stops.push("mic"); } };
        return { getTracks: () => [microphone], getAudioTracks: () => [microphone] };
      },
    } });
    const offer = t.mock.method(api, "speakingOffer", async () => ({ answer: "answer", callId: null, voice: null }));
    const call = new SpeakingMockCall(paper, {
      stage(value) { stage = value; stages.push(value); stageTimes.push({ stage: value, time: Date.now() }); },
      finished(sections, finalFeedback, reason) { result.push({ sections, feedback: finalFeedback, reason }); },
    });
    t.after(() => {
      call.interrupt();
      for (const [key, descriptor] of descriptors) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else Reflect.deleteProperty(globalThis, key);
      }
      if (media) Object.defineProperty(navigator, "mediaDevices", media);
      else Reflect.deleteProperty(navigator, "mediaDevices");
    });

    function until(predicate: () => boolean, limit: number) {
      const stopAt = Date.now() + limit;
      while (!predicate() && Date.now() < stopAt) t.mock.timers.tick(60);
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

    const examBegan = Date.now();
    await call.start();
    t.mock.timers.tick(60);
    assert.equal(stage?.status, "examiner");
    assert.equal(microphone!.enabled, false);
    until(() => lastInstruction.includes("full name") && stage?.status === "answer", 2500);
    const alias = answer("My full name is Test Alias.");
    until(() => lastInstruction.includes("identification check is simulated"), 5000);
    until(() => lastInstruction.includes(paper[1].prompt) && stage?.status === "answer", 5000);
    assert.ok(lastInstruction.includes("first part of the test"));
    assert.ok(lastInstruction.includes(paper[1].segments![0].title.en));
    assert.ok(instructions.findIndex(value => value.includes("full name")) < instructions.findIndex(value => value.includes("identification check is simulated")));
    assert.ok(instructions.findIndex(value => value.includes("identification check is simulated")) < instructions.findIndex(value => value.includes(paper[1].prompt)));
    answer(spoken);
    if (outcome === "interview-disconnect") {
      peer!.disconnect();
      // A brief disconnected state is recoverable; the call ends after the grace period.
      until(() => result.length === 1, 6_000);
      assert.equal(result[0].sections, null);
      assert.ok(result[0].reason);
      assert.equal(offer.mock.callCount(), 1);
      return;
    }

    // Keep the short-answer rounds moving without skipping the Part 1 time window.
    while (stage?.part === 1) {
      until(() => stage?.part !== 1 || stage.status === "answer", 2500);
      if (stage?.part !== 1) break;
      answer(spoken);
      until(() => stage?.status !== "answer", 2500);
    }
    assert.ok(instructions.some(value => value.includes("Now, I'd like to ask you about")));
    assert.ok(instructions.some(value => value.includes("let's move on to")));
    const part1Duration = stageTimes.find(value => value.stage.part === 2)!.time - examBegan;
    assert.ok(part1Duration >= 240_000 && part1Duration <= 300_000, `Part 1 lasted ${part1Duration}ms`);
    until(() => stage?.status === "preparing", 23_000);
    assert.equal(stage?.cardVisible, true);
    assert.equal(microphone!.enabled, false);
    const preparationBegan = Date.now();
    while (Date.now() - preparationBegan < 59_900) t.mock.timers.tick(60);
    assert.equal(stage?.status, "preparing");
    until(() => stage?.status === "longTurn", 2500);
    assert.ok(Date.now() - preparationBegan >= 60_000);
    assert.equal(microphone!.enabled, true);
    const talkBegan = Date.now();
    const responseCount = requests.filter(type => type === "response.create").length;
    let longAnswer: string;
    if (outcome === "early-long-turn") {
      longAnswer = answer("This is my example, and that's all.");
      until(() => lastInstruction.includes("Can you tell me anything more about that?"), 2500);
      until(() => stage?.status === "longTurn" && microphone!.enabled, 2500);
      answer("I've finished.");
    } else {
      answer("This is the first example from my long turn.");
      while (Date.now() - talkBegan < 10_000) t.mock.timers.tick(60);
      answer("This is another example, after a natural pause.");
      while (Date.now() - talkBegan < 13_000) t.mock.timers.tick(60);
      assert.equal(requests.filter(type => type === "response.create").length, responseCount);
      longAnswer = "learner-" + ++sequence;
      channel.emit("input_audio_buffer.speech_started", { item_id: longAnswer });
      while (Date.now() - talkBegan < 119_900) t.mock.timers.tick(60);
      assert.equal(microphone!.enabled, true);
      until(() => !microphone!.enabled, 400);
      channel.emit("input_audio_buffer.speech_stopped", { item_id: longAnswer });
      channel.emit("input_audio_buffer.committed", { item_id: longAnswer });
      channel.emit("conversation.item.input_audio_transcription.completed", { item_id: longAnswer, transcript: "This is the final sentence at the time limit." });
    }
    until(() => stage?.part === 2 && stage.status === "answer", 2500);
    assert.equal(stage?.cardVisible, false);
    assert.match(lastInstruction, /close the long turn/);
    answer(spoken);
    until(() => stage?.status !== "answer", 2500);
    if (stage?.part === 2) {
      until(() => stage?.part === 3 || stage?.status === "answer", 2500);
      if (stage?.part === 2) {
        answer(spoken);
        until(() => stage?.part === 3, 2500);
      }
    }
    until(() => stage?.part === 3 && stage.status === "answer", 2500);
    assert.ok(lastInstruction.includes(paper[3].prompt));
    while (!closing) {
      until(() => closing || stage?.status === "answer", 2500);
      if (closing) break;
      answer(spoken);
      until(() => closing || stage?.status !== "answer", 2500);
    }
    assert.equal(result.length, 0);
    assert.notEqual(stage?.status, "reviewing");
    until(() => stages.some(stage => stage.status === "reviewing"), 2500);
    until(() => result.length === 1, 6_000);
    const [final] = result;
    assert.ok(final.sections);
    assert.equal(final.sections[2].title.en, final.sections[3].title.en);
    assert.ok(final.sections[2].lines.some(line => line.id === longAnswer));
    assert.ok(!Object.values(final.sections).some(section => section.lines.some(line => line.id === alias || line.text.includes("What would you like me to call you"))));
    assert.ok(!lastInstruction.includes("Call me Test Alias"));
    assert.ok(!lastInstruction.includes(JSON.stringify({ itemId: alias }).slice(1, -1)));
    assert.ok(lastInstruction.includes('"sampleId":"P3-1"'));
    assert.equal(requests.includes("input_audio_buffer.commit"), false);
    assert.equal(offer.mock.callCount(), 1);
    assert.deepEqual(stops, ["mic", "peer"]);
    const duration = Date.now() - examBegan;
    assert.ok((outcome === "early-long-turn" || duration >= 11 * 60_000) && duration <= 14 * 60_000, `mock interview lasted ${Math.round(duration / 1000)}s`);
    const part3Started = stageTimes.find(value => value.stage.part === 3)!.time;
    const reviewStarted = stageTimes.find(value => value.stage.status === "reviewing")!.time;
    assert.ok(reviewStarted - part3Started >= 240_000 && reviewStarted - part3Started <= 300_000);
    if (outcome === "completed" || outcome === "early-long-turn") {
      assert.deepEqual(final.feedback, feedback);
      assert.equal(speakingBand(final.feedback!), 6.5);
      assert.equal(speakingBand({ ...feedback, criteria: { ...feedback.criteria, pronunciation: rating(null) } }), null);
    } else {
      assert.equal(final.feedback, null);
      assert.ok(final.reason);
    }
  });
}
