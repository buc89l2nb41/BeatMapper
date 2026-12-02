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
  /** Music (and calibration clicks) after the analyser, so visuals don't depend on the volume. */
  private musicGain: GainNode;
  /** Key-press sounds. */
  private sfxGain: GainNode;
  /** While true (game paused) resume() is ignored, so a click on the page can't restart the song. */
  hold = false;

  constructor() {
    this.ctx = new AudioContext({ latencyHint: 'interactive' });
    this.analyser = this.ctx.createAnalyser();
    this.analyser.fftSize = 512;
    this.analyser.smoothingTimeConstant = 0.6;
    this.musicGain = this.ctx.createGain();
    this.sfxGain = this.ctx.createGain();
    this.analyser.connect(this.musicGain).connect(this.ctx.destination);
    this.sfxGain.connect(this.ctx.destination);
  }

  /** Volumes from 0 to 1, applied on a squared curve so the slider feels even. */
  setVolumes(music: number, sfx: number): void {
    this.musicGain.gain.value = music * music;
    this.sfxGain.gain.value = sfx * sfx;
  }

  /**
   * Plays a short sound right away on the effects path (not through the analyser).
   * `cutoff` (Hz) adds a low-pass filter so quiet parts of a song get a softer sound.
   */
  playSfx(buf: AudioBuffer, gain = 1, rate = 1, cutoff = 0): void {
    if (this.ctx.state !== 'running') return;
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    src.playbackRate.value = rate;
    const g = this.ctx.createGain();
    g.gain.value = gain;
    let node: AudioNode = src;
    if (cutoff > 0 && cutoff < 18000) {
      const f = this.ctx.createBiquadFilter();
      f.type = 'lowpass';
      f.frequency.value = cutoff;
      node = node.connect(f);
    }
    node.connect(g).connect(this.sfxGain);
    src.start();
  }

  async resume(): Promise<void> {
    if (this.hold) return;
    if (this.ctx.state !== 'running') await this.ctx.resume();
  }

  private unlocked = false;
  /**
   * Call from inside a user gesture (touchend / click / keydown). Phones only let audio start from
   * such a gesture: resume() there and play one silent sample, which is what iOS needs to unlock.
   * The iOS silent switch would also mute Web Audio, so ask for "playback" audio like a music app.
   */
  unlock(): void {
    const nav = navigator as unknown as { audioSession?: { type: string } };
    try { if (nav.audioSession && nav.audioSession.type !== 'playback') nav.audioSession.type = 'playback'; } catch { /* unsupported */ }
    if (!this.hold && this.ctx.state !== 'running') void this.ctx.resume().catch(() => undefined);
    if (this.unlocked) return;
    this.unlocked = true;
    const src = this.ctx.createBufferSource();
    src.buffer = this.ctx.createBuffer(1, 1, this.ctx.sampleRate);
    src.connect(this.ctx.destination);
    src.start();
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
    const lat = (ctx.outputLatency || 0) + (ctx.baseLatency || 0);
    const simple = ctx.currentTime - lat - (performance.now() - perfMs) / 1000;
    const ts = ctx.getOutputTimestamp?.();
    if (ts && ts.contextTime !== undefined && ts.performanceTime !== undefined && ts.performanceTime > 0) {
      const precise = ts.contextTime + (perfMs - ts.performanceTime) / 1000;
      // some mobile browsers report the timestamp on another clock or stale; trust it only when close
      if (Math.abs(precise - simple) < 0.5) return precise;
    }
    return simple;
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
