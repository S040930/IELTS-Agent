/** Reads a MediaStream's audio energy without adding it to the audible output. */
export class SpeakingAudio {
  private context?: AudioContext;
  private analyser?: AnalyserNode;
  private source?: MediaStreamAudioSourceNode;
  private sink?: GainNode;
  private readonly samples = new Float32Array(1024);

  async start(play: boolean) {
    const context = new AudioContext();
    this.context = context;
    try {
      const analyser = context.createAnalyser();
      analyser.fftSize = this.samples.length;
      if (play) {
        analyser.connect(context.destination);
      } else if (typeof context.createGain === "function") {
        // Keep the analyser pulled in browsers that skip unconnected audio graphs
        // without duplicating audio output.
        const sink = context.createGain();
        sink.gain.value = 0;
        analyser.connect(sink);
        sink.connect(context.destination);
        this.sink = sink;
      }
      this.analyser = analyser;
      await context.resume();
    } catch (error) {
      await context.close().catch(() => undefined);
      this.context = undefined;
      this.analyser = undefined;
      this.sink = undefined;
      throw error;
    }
  }

  attach(stream: MediaStream) {
    if (!this.context || this.context.state !== "running" || !this.analyser) return;
    this.source?.disconnect();
    this.source = this.context.createMediaStreamSource(stream);
    this.source.connect(this.analyser);
  }

  get ready(): boolean {
    return this.context?.state === "running" && Boolean(this.analyser && this.source);
  }

  hasVoice(): boolean {
    if (!this.ready || !this.analyser) return false;
    this.analyser.getFloatTimeDomainData(this.samples);
    const energy = this.samples.reduce((sum, sample) => sum + sample * sample, 0) / this.samples.length;
    return energy > 0.000001;
  }

  close() {
    this.source?.disconnect();
    this.analyser?.disconnect?.();
    this.sink?.disconnect();
    if (this.context && this.context.state !== "closed") void this.context.close().catch(() => undefined);
    this.context = undefined;
    this.analyser = undefined;
    this.source = undefined;
    this.sink = undefined;
  }
}
