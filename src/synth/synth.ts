/**
 * Tiny offline synthesizer used for both the verification tracks and the demo songs.
 * Everything here is generated from code, so no recorded or third-party audio is involved.
 */
import { rng } from '../analysis/util';

export class Mixer {
  readonly sr: number;
  readonly buf: Float32Array;
  readonly rand: () => number;

  constructor(seconds: number, sr = 44100, seed = 1) {
    this.sr = sr;
    this.buf = new Float32Array(Math.ceil(seconds * sr));
    this.rand = rng(seed);
  }

  get duration(): number {
    return this.buf.length / this.sr;
  }

  private add(t: number, len: number, fn: (i: number, s: number) => number): void {
    const start = Math.round(t * this.sr);
    const n = Math.round(len * this.sr);
    for (let i = 0; i < n; i++) {
      const idx = start + i;
      if (idx < 0 || idx >= this.buf.length) continue;
      this.buf[idx] += fn(i, i / this.sr);
    }
  }

  click(t: number, gain = 0.6, freq = 1500): void {
    this.add(t, 0.03, (_i, s) => gain * Math.sin(2 * Math.PI * freq * s) * Math.exp(-s * 180));
  }

  kick(t: number, gain = 0.9): void {
    let phase = 0;
    this.add(t, 0.35, (_i, s) => {
      const f = 45 + 110 * Math.exp(-s * 35);
      phase += (2 * Math.PI * f) / this.sr;
      return gain * Math.sin(phase) * Math.exp(-s * 9) * Math.min(1, s * 2000);
    });
  }

  snare(t: number, gain = 0.5): void {
    const r = this.rand;
    this.add(t, 0.22, (_i, s) => {
      const tone = Math.sin(2 * Math.PI * 190 * s) * Math.exp(-s * 25);
      const noise = (r() * 2 - 1) * Math.exp(-s * 18);
      return gain * (0.45 * tone + 0.75 * noise) * Math.min(1, s * 3000);
    });
  }

  hat(t: number, gain = 0.18, open = false): void {
    const r = this.rand;
    let prev = 0;
    this.add(t, open ? 0.25 : 0.05, (_i, s) => {
      const w = r() * 2 - 1;
      const hp = w - prev; // crude high-pass
      prev = w;
      return gain * hp * Math.exp(-s * (open ? 14 : 70));
    });
  }

  /** Plucked bass: saw with decaying low-pass-ish brightness. */
  bass(t: number, midi: number, len: number, gain = 0.32): void {
    const f = 440 * 2 ** ((midi - 69) / 12);
    this.add(t, len, (_i, s) => {
      const env = Math.min(1, s * 400) * Math.exp(-s * 3.5) * (s > len - 0.02 ? (len - s) / 0.02 : 1);
      let v = 0;
      for (let h = 1; h <= 6; h++) v += (Math.sin(2 * Math.PI * f * h * s) / h) * Math.exp(-s * h * 2.5);
      return gain * env * v;
    });
  }

  /** Soft pad: several detuned sines with slow attack. Weak onsets on purpose. */
  pad(t: number, midis: number[], len: number, gain = 0.08, attack = 0.25): void {
    const fs = midis.map((m) => 440 * 2 ** ((m - 69) / 12));
    this.add(t, len, (_i, s) => {
      const env = Math.min(1, s / attack) * Math.min(1, (len - s) / 0.3);
      let v = 0;
      for (const f of fs) v += Math.sin(2 * Math.PI * f * s) + 0.5 * Math.sin(2 * Math.PI * f * 1.003 * s);
      return gain * env * v;
    });
  }

  /** Bright pluck lead. */
  lead(t: number, midi: number, len: number, gain = 0.16): void {
    const f = 440 * 2 ** ((midi - 69) / 12);
    this.add(t, len, (_i, s) => {
      const env = Math.min(1, s * 600) * Math.exp(-s * 6) * Math.min(1, (len - s) / 0.02);
      const vib = 1 + 0.003 * Math.sin(2 * Math.PI * 5.5 * s);
      const ph = 2 * Math.PI * f * vib * s;
      return gain * env * (Math.sin(ph) + 0.4 * Math.sin(2 * ph) + 0.2 * Math.sin(3 * ph));
    });
  }

  /** Held synth note: quick attack, steady sustain with vibrato. Becomes a long note in the chart. */
  swell(t: number, midi: number, len: number, gain = 0.12): void {
    const f = 440 * 2 ** ((midi - 69) / 12);
    this.add(t, len, (_i, s) => {
      const env = Math.min(1, s * 120) * (0.75 + 0.25 * Math.exp(-s * 8)) * Math.min(1, (len - s) / 0.05);
      const ph = 2 * Math.PI * f * s + 0.02 * Math.sin(2 * Math.PI * 5 * s) * f / 5;
      let v = 0;
      for (let h = 1; h <= 5; h++) v += Math.sin(h * ph) / h;
      return gain * env * v;
    });
  }

  noise(gain: number): void {
    // Pink-ish noise (one-pole filtered white).
    let y = 0;
    for (let i = 0; i < this.buf.length; i++) {
      y = 0.97 * y + 0.03 * (this.rand() * 2 - 1) * 6;
      this.buf[i] += gain * y;
    }
  }

  normalize(peak = 0.89): Float32Array {
    let m = 0;
    for (let i = 0; i < this.buf.length; i++) m = Math.max(m, Math.abs(this.buf[i]));
    if (m > 0) for (let i = 0; i < this.buf.length; i++) this.buf[i] *= peak / m;
    return this.buf;
  }
}

/** Beat times for a tempo that changes linearly from bpmA to bpmB over [0, rampEnd], constant after. */
export function rampBeats(bpmA: number, bpmB: number, rampEnd: number, duration: number, start = 0.5): number[] {
  const beats: number[] = [];
  let phase = 0;
  const dt = 0.0005;
  let next = 0;
  for (let t = start; t < duration; t += dt) {
    if (phase >= next) {
      beats.push(t);
      next += 1;
    }
    const u = Math.min(1, (t - start) / Math.max(1e-6, rampEnd - start));
    const bpm = bpmA + (bpmB - bpmA) * u;
    phase += (bpm / 60) * dt;
  }
  return beats;
}

/** Encode mono float samples as a 16-bit PCM WAV file. */
export function encodeWav(samples: Float32Array, sr: number): Uint8Array {
  const out = new Uint8Array(44 + samples.length * 2);
  const v = new DataView(out.buffer);
  const w = (o: number, s: string) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  w(0, 'RIFF');
  v.setUint32(4, 36 + samples.length * 2, true);
  w(8, 'WAVE');
  w(12, 'fmt ');
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, sr, true);
  v.setUint32(28, sr * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  w(36, 'data');
  v.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    v.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return out;
}
