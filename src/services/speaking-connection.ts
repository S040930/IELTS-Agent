import { t } from "../i18n/index.js";
import { api } from "./api.js";

export interface ModelEvent {
  type: string; event_id?: string; item_id?: string; response_id?: string;
  delta?: string; text?: string; stash?: string; transcript?: string;
  part?: { text?: string; transcript?: string };
  session?: { turn_detection?: { create_response?: boolean } };
  error?: { code?: string; param?: string; message?: string };
  response?: {
    id: string;
    status: string;
    usage?: unknown;
    output?: Array<{ content?: Array<{ text?: string; transcript?: string }> }>;
    status_details?: { error?: { code?: string; param?: string; message?: string } };
  };
}

export function speakingModelError(event: ModelEvent): string {
  const error = event.error ?? event.response?.status_details?.error;
  const details = [error?.code, error?.param].filter((value): value is string =>
    typeof value === "string" && /^[\w.-]{1,100}$/.test(value));
  const message = typeof error?.message === "string" ? error.message.trim().slice(0, 500) : "";
  return t("speaking.error.modelFailed") + (details.length ? ` (${details.join(", ")})` : "") + (message ? ` ${message}` : "");
}

interface ConnectionEvents {
  ready: (voice?: string) => void;
  event: (value: ModelEvent) => void;
  audio: (stream: MediaStream) => void;
  failed: (reason: string) => void;
}

export async function speakingMicrophone(deviceId?: string): Promise<MediaStream> {
  try {
    if (!navigator.mediaDevices?.getUserMedia || typeof RTCPeerConnection === "undefined") throw new Error(t("speaking.error.unsupported"));
    const audio: MediaTrackConstraints = { echoCancellation: true };
    if (deviceId) audio.deviceId = { exact: deviceId };
    return await navigator.mediaDevices.getUserMedia({ audio, video: false });
  } catch (error) {
    if (error instanceof Error && error.name === "NotAllowedError") throw new Error(t("speaking.error.micDenied"));
    if (error instanceof Error && (error.name === "NotFoundError" || error.name === "OverconstrainedError")) {
      throw new Error(t("speaking.error.micMissing"));
    }
    throw error;
  }
}

export class SpeakingConnection {
  private readonly controller = new AbortController();
  private readonly channels = new Set<RTCDataChannel>();
  private readonly seen = new Set<string>();
  private peer?: RTCPeerConnection;
  private stream?: MediaStream;
  private sender?: RTCRtpSender;
  private channel?: RTCDataChannel;
  private callId?: string;
  private voice?: string;
  private ready = false;
  private connected = false;
  private failed = false;
  private disconnectTimer?: ReturnType<typeof setTimeout>;

  constructor(private events: ConnectionEvents) {}

  get closed() { return this.controller.signal.aborted; }

  async start(stream: MediaStream) {
    if (this.closed) { stream.getTracks().forEach(track => track.stop()); return; }
    this.stream = stream;
    const peer = new RTCPeerConnection();
    this.peer = peer;
    this.sender = peer.addTransceiver("audio", { direction: "sendrecv" }).sender;
    peer.ontrack = ({ track }) => {
      if (!this.closed) this.events.audio(new MediaStream([track]));
    };
    peer.ondatachannel = ({ channel }) => this.bind(channel);
    this.bind(peer.createDataChannel("oai-events"));
    peer.onconnectionstatechange = () => this.connectionChanged(peer);
    peer.oniceconnectionstatechange = () => {
      if (!this.closed) console.info("[speaking] ice", peer.iceConnectionState);
    };
    await peer.setLocalDescription(await peer.createOffer());
    await this.gatherIce(peer);
    if (this.closed) return;
    const sdp = peer.localDescription?.sdp ?? "";
    if (!sdp.includes("a=candidate:")) {
      console.warn("[speaking] no local ICE candidates", { gathering: peer.iceGatheringState });
      throw new Error(t("speaking.error.iceUnavailable"));
    }
    const { answer, callId, voice } = await api.speakingOffer(sdp, this.controller.signal);
    this.callId = callId ?? undefined;
    this.voice = voice ?? undefined;
    if (!this.closed) await peer.setRemoteDescription({ type: "answer", sdp: answer.trim().replace(/\r?\n/g, "\r\n") + "\r\n" });
  }

  private async gatherIce(peer: RTCPeerConnection) {
    if (peer.iceGatheringState === "complete") return;
    await new Promise<void>((resolve) => {
      const finish = () => {
        clearTimeout(timer);
        peer.removeEventListener("icegatheringstatechange", check);
        this.controller.signal.removeEventListener("abort", finish);
        resolve();
      };
      const check = () => { if (peer.iceGatheringState === "complete") finish(); };
      const timer = setTimeout(() => {
        console.warn("[speaking] ICE gathering timed out, using gathered candidates");
        finish();
      }, 10_000);
      peer.addEventListener("icegatheringstatechange", check);
      this.controller.signal.addEventListener("abort", finish, { once: true });
      check();
    });
  }

  private connectionChanged(peer: RTCPeerConnection) {
    if (this.closed) return;
    console.info("[speaking] connection", peer.connectionState);
    if (peer.connectionState === "connected") {
      this.connected = true;
      clearTimeout(this.disconnectTimer);
      this.disconnectTimer = undefined;
      this.initialize();
      return;
    }
    if (peer.connectionState === "failed" || peer.connectionState === "closed") {
      this.fail(peer);
      return;
    }
    if (peer.connectionState === "disconnected") {
      // "disconnected" can recover on its own; give ICE a moment before ending the call.
      if (this.disconnectTimer) return;
      this.disconnectTimer = setTimeout(() => {
        this.disconnectTimer = undefined;
        if (!this.closed && peer.connectionState === "disconnected") this.fail(peer);
      }, 5_000);
      return;
    }
    this.initialize();
  }

  private fail(peer: RTCPeerConnection) {
    if (this.failed || this.closed) return;
    this.failed = true;
    console.warn("[speaking] media connection failed", peer.connectionState, peer.iceConnectionState);
    try {
      void peer.getStats().then((stats) => {
        const pairs: Record<string, unknown>[] = [];
        stats.forEach((entry) => {
          if (entry.type === "candidate-pair") pairs.push({
            state: entry.state, nominated: entry.nominated, requestsSent: entry.requestsSent,
            responsesReceived: entry.responsesReceived, bytesSent: entry.bytesSent, bytesReceived: entry.bytesReceived,
          });
        });
        console.warn("[speaking] ICE diagnostics", { connection: peer.connectionState, ice: peer.iceConnectionState, gathering: peer.iceGatheringState, pairs });
      }).catch(() => undefined);
    } catch { /* stats are diagnostic only */ }
    this.events.failed(t(this.connected ? "speaking.error.disconnected" : "speaking.error.iceFailed"));
  }

  private bind(channel: RTCDataChannel) {
    this.channels.add(channel);
    channel.onopen = () => this.initialize();
    channel.onclose = () => {
      if (!this.closed && channel === this.channel) this.events.failed(t("speaking.error.channelClosed"));
    };
    channel.onmessage = ({ data }) => {
      if (this.closed) return;
      let event: ModelEvent;
      try { event = JSON.parse(data); } catch { return; }
      if (!event?.type || (event.event_id && this.seen.has(event.event_id))) return;
      if (event.event_id) this.seen.add(event.event_id);
      try {
        if (event.type === "session.created") {
          this.channel = channel;
          this.initialize();
          return;
        }
        if (event.type === "response.done" && this.callId && event.response?.id) {
          void api.reportSpeakingUsage(this.callId, event.response.id, event.response.usage).catch(() => undefined);
        }
        this.events.event(event);
      } catch { this.events.failed(t("speaking.error.eventFailed")); }
    };
  }

  private initialize() {
    if (this.closed || this.ready || this.peer?.connectionState !== "connected" || this.channel?.readyState !== "open") return;
    this.ready = true;
    this.events.ready(this.voice);
  }

  send(type: string, data: Record<string, unknown> = {}) {
    if (this.channel?.readyState !== "open") throw new Error(t("speaking.error.channelClosed"));
    this.channel.send(JSON.stringify({ type, event_id: crypto.randomUUID(), ...data }));
  }

  say(instruction: string, responseInstructions?: string) {
    this.send("conversation.item.create", { item: { type: "message", role: "user", content: [{ type: "input_text", text: instruction }] } });
    this.send("response.create", responseInstructions ? { response: { instructions: responseInstructions } } : {});
  }

  async attachMicrophone(enabled: boolean) {
    this.setMicrophone(enabled);
    await this.sender!.replaceTrack(this.stream!.getAudioTracks()[0]);
  }

  setMicrophone(enabled: boolean) {
    for (const track of this.stream?.getAudioTracks() ?? []) track.enabled = enabled;
  }

  stopMicrophone() {
    this.stream?.getTracks().forEach(track => track.stop());
    this.stream = undefined;
  }

  async level(muted: boolean): Promise<number> {
    if (!this.peer || this.closed) return 0;
    const stats = await this.peer.getStats();
    let volume = 0;
    stats.forEach(entry => {
      if (entry.kind === "audio" && (entry.type === "inbound-rtp" || (!muted && entry.type === "media-source"))) {
        volume = Math.max(volume, Number(entry.audioLevel) || 0);
      }
    });
    return Math.min(1, volume * 4);
  }

  close() {
    if (this.closed) return;
    clearTimeout(this.disconnectTimer);
    this.disconnectTimer = undefined;
    this.controller.abort();
    this.stopMicrophone();
    this.peer?.getReceivers().forEach(receiver => receiver.track?.stop());
    for (const channel of this.channels) channel.close();
    this.peer?.close();
  }
}
