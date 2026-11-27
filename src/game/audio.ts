/**
 * Song playback and the audio clock. All game timing is expressed in "song time" as heard:
 * the context time of the sample currently leaving the speakers, minus the scheduled start.
 */
export class SongPlayer {
  readonly ctx: AudioContext;
  readonly analyser: AnalyserNode;
  private source: AudioBufferSourceNode | null = null;
  private startAt = 0;
  playing = false;

  constructor() {
    this.ctx = new AudioContext({ latencyHint: 'interactive' });
    this.analyser = this.ctx.createAnalyser();
    this.analyser.fftSize = 512;
    this.analyser.smoothingTimeConstant = 0.6;
    this.analyser.connect(this.ctx.destination);
  }

  async resume(): Promise<void> {
    if (this.ctx.state !== 'running') await this.ctx.resume();
  }

  /** Starts the buffer so that song time 0 is heard `leadIn` seconds from now. */
  play(buffer: AudioBuffer, leadIn: number): void {
    this.stop();
    const src = this.ctx.createBufferSource();
    src.buffer = buffer;
    src.connect(this.analyser);
    this.startAt = this.ctx.currentTime + leadIn;
    src.start(this.startAt);
    this.source = src;
    this.playing = true;
  }

  stop(): void {
    if (this.source) {
      try { this.source.stop(); } catch { /* already stopped */ }
      this.source.disconnect();
      this.source = null;
    }
    this.playing = false;
  }

  /** Context time being heard at a given performance.now() timestamp. */
  heardContextTime(perfMs: number): number {
    const ctx = this.ctx;
    const ts = ctx.getOutputTimestamp?.();
    if (ts && ts.contextTime !== undefined && ts.performanceTime !== undefined && ts.performanceTime > 0) {
      return ts.contextTime + (perfMs - ts.performanceTime) / 1000;
    }
    const lat = (ctx.outputLatency || 0) + (ctx.baseLatency || 0);
    return ctx.currentTime - lat - (performance.now() - perfMs) / 1000;
  }

  /** Song time heard at performance.now() = perfMs (defaults to now). */
  songTime(perfMs = performance.now()): number {
    return this.heardContextTime(perfMs) - this.startAt;
  }

  get outputLatencyMs(): number {
    return ((this.ctx.outputLatency || 0) + (this.ctx.baseLatency || 0)) * 1000;
  }
}

/** Short synthesized click buffer used for calibration. */
export function clickTrack(ctx: BaseAudioContext, bpm: number, count: number, lead: number): { buffer: AudioBuffer; times: number[] } {
  const sr = ctx.sampleRate;
  const period = 60 / bpm;
  const dur = lead + period * count + 0.5;
  const buffer = ctx.createBuffer(1, Math.ceil(dur * sr), sr);
  const data = buffer.getChannelData(0);
  const times: number[] = [];
  for (let i = 0; i < count; i++) {
    const t = lead + i * period;
    times.push(t);
    const start = Math.round(t * sr);
    const f = i % 4 === 0 ? 1760 : 1320;
    for (let j = 0; j < sr * 0.04; j++) {
      const s = j / sr;
      if (start + j < data.length) data[start + j] += 0.6 * Math.sin(2 * Math.PI * f * s) * Math.exp(-s * 120);
    }
  }
  return { buffer, times };
}
