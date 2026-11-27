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

  private tick: AudioBuffer | null = null;

  /**
   * Short key-press sound ("tok"), played right away on its own path to the speakers
   * (not through the analyser). Lanes get slightly different pitches.
   */
  hitSound(lane: number, volume = 0.5): void {
    if (this.ctx.state !== 'running') return;
    if (!this.tick) {
      const sr = this.ctx.sampleRate;
      const n = Math.round(sr * 0.06);
      const b = this.ctx.createBuffer(1, n, sr);
      const d = b.getChannelData(0);
      let seed = 7;
      for (let i = 0; i < n; i++) {
        const t = i / sr;
        seed = (seed * 16807) % 2147483647;
        const noise = (seed / 2147483647) * 2 - 1;
        d[i] = 0.7 * Math.sin(2 * Math.PI * 1150 * t) * Math.exp(-t * 70) + 0.35 * noise * Math.exp(-t * 400);
      }
      this.tick = b;
    }
    const src = this.ctx.createBufferSource();
    src.buffer = this.tick;
    src.playbackRate.value = [1, 1.12, 1.26, 1.41][lane] ?? 1;
    const gain = this.ctx.createGain();
    gain.gain.value = volume;
    src.connect(gain).connect(this.ctx.destination);
    src.start();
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
/**
 * Click times for offset calibration: 4 steady count-in clicks (practice, discarded), then an
 * uneven rhythm on a 100 BPM eighth-note grid (gaps of 1 to 4 eighths) so taps follow the
 * falling notes and the sound rather than a steady pulse the player can just anticipate.
 */
export const CALIB_PRACTICE = 4;
export function calibrationTimes(lead: number): number[] {
  const eighth = 60 / 100 / 2;
  const gaps = [2, 2, 2, 3, 1, 4, 2, 1, 3, 3, 2, 1, 1, 4, 3, 2, 1, 2, 4, 1, 3, 2];
  const times: number[] = [];
  let t = lead;
  for (let i = 0; i < CALIB_PRACTICE; i++) { times.push(t); t += 2 * eighth; }
  for (const g of gaps) { times.push(t); t += g * eighth; }
  times.push(t);
  return times;
}

export function clickTrack(ctx: BaseAudioContext, times: number[]): AudioBuffer {
  const sr = ctx.sampleRate;
  const dur = times[times.length - 1] + 0.5;
  const buffer = ctx.createBuffer(1, Math.ceil(dur * sr), sr);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < times.length; i++) {
    const t = times[i];
    const start = Math.round(t * sr);
    const f = i < CALIB_PRACTICE ? 1760 : 1320;
    for (let j = 0; j < sr * 0.04; j++) {
      const s = j / sr;
      if (start + j < data.length) data[start + j] += 0.6 * Math.sin(2 * Math.PI * f * s) * Math.exp(-s * 120);
    }
  }
  return buffer;
}
