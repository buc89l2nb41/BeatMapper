import type { AnalysisResult } from '../analysis/index';
import type { Mode, PlayNote } from './judge';
import type { SongPlayer } from './audio';

/**
 * Key-press sounds. "music" picks a drum sound from the band of the note being played
 * (low = kick, low-mid = tom, high-mid = snare, high = hi-hat) and follows the song's loudness:
 * quiet sections get a softer, darker hit, loud sections a full, bright one.
 */
export type HitStyle = 'music' | 'tok' | 'off';
export const HIT_STYLES: Record<HitStyle, string> = { music: '곡에 맞춤', tok: '기본 (톡)', off: '끄기' };

function render(ctx: BaseAudioContext, dur: number, fn: (t: number, noise: number) => number): AudioBuffer {
  const sr = ctx.sampleRate;
  const n = Math.round(sr * dur);
  const b = ctx.createBuffer(1, n, sr);
  const d = b.getChannelData(0);
  let seed = 11;
  for (let i = 0; i < n; i++) {
    seed = (seed * 16807) % 2147483647;
    d[i] = fn(i / sr, (seed / 2147483647) * 2 - 1);
  }
  return b;
}

/** Sine with a pitch that slides from f0 to f1 (rate k), integrated so the phase stays smooth. */
function sweep(ctx: BaseAudioContext, dur: number, f0: number, f1: number, k: number, decay: number, extra: (t: number, noise: number) => number): AudioBuffer {
  let phase = 0;
  const dt = 1 / ctx.sampleRate;
  return render(ctx, dur, (t, noise) => {
    phase += 2 * Math.PI * (f1 + (f0 - f1) * Math.exp(-t * k)) * dt;
    return Math.sin(phase) * Math.exp(-t * decay) + extra(t, noise);
  });
}

export class HitSounds {
  readonly tok: AudioBuffer;
  /** kick, tom, snare, hi-hat */
  readonly kit: AudioBuffer[];

  constructor(ctx: BaseAudioContext) {
    this.tok = render(ctx, 0.06, (t, n) => 0.7 * Math.sin(2 * Math.PI * 1150 * t) * Math.exp(-t * 70) + 0.35 * n * Math.exp(-t * 400));
    let prev = 0;
    const hp = (n: number) => { const v = n - prev; prev = n; return v; }; // crude high-pass for hats
    this.kit = [
      sweep(ctx, 0.32, 160, 48, 30, 9, (t, n) => 0.25 * n * Math.exp(-t * 350)),
      sweep(ctx, 0.26, 230, 140, 22, 13, (t, n) => 0.12 * n * Math.exp(-t * 120)),
      sweep(ctx, 0.2, 260, 185, 40, 28, (t, n) => 0.75 * n * Math.exp(-t * 20)),
      render(ctx, 0.09, (t, n) => 0.6 * hp(n) * Math.exp(-t * 55)),
    ];
  }
}

/** Song loudness over time (4 values per second), smoothed over ~3 s and scaled to 0..1. */
export interface Intensity { rate: number; v: Float32Array }

export function intensityCurve(an: AnalysisResult): Intensity {
  const rate = 4;
  const pts = an.wave.length / 2;
  const perSec = pts / an.duration;
  const n = Math.max(1, Math.ceil(an.duration * rate));
  const raw = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const a = Math.floor((i / rate) * perSec);
    const b = Math.min(pts, Math.floor(((i + 1) / rate) * perSec));
    let s = 0;
    for (let k = a; k < b; k++) s += an.wave[2 * k + 1] - an.wave[2 * k];
    raw[i] = b > a ? s / (b - a) : 0;
  }
  const sm = new Float32Array(n);
  const W = 6;
  for (let i = 0; i < n; i++) {
    let s = 0;
    let c = 0;
    for (let k = Math.max(0, i - W); k <= Math.min(n - 1, i + W); k++) { s += raw[k]; c++; }
    sm[i] = s / c;
  }
  const sorted = [...sm].sort((a, b) => a - b);
  const lo = sorted[Math.floor(n * 0.1)];
  const hi = sorted[Math.min(n - 1, Math.floor(n * 0.95))];
  for (let i = 0; i < n; i++) sm[i] = hi > lo ? Math.min(1, Math.max(0, (sm[i] - lo) / (hi - lo))) : 0.7;
  return { rate, v: sm };
}

export function intensityAt(c: Intensity, t: number): number {
  const i = Math.round(t * c.rate);
  return c.v[Math.min(c.v.length - 1, Math.max(0, i))] ?? 0.7;
}

/** Band a lane stands for when there is no note nearby. */
function defaultBand(mode: Mode, lane: number): number {
  if (mode === 'line4v') return lane;
  if (mode === 'drum2') return lane === 0 ? 0 : 2;
  if (mode === 'orbit3') return [0, 1, 3][lane] ?? 1;
  return 1;
}

/** Band of the note this press most likely belongs to: the nearest one in the lane, else the next one. */
export function bandForPress(notes: PlayNote[], mode: Mode, lane: number, t: number): number {
  const anyLane = mode === 'orbit1' || mode === 'path1';
  let lo = 0;
  let hi = notes.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (notes[mid].t < t - 0.35) lo = mid + 1;
    else hi = mid;
  }
  let best: PlayNote | null = null;
  for (let i = lo; i < notes.length && notes[i].t <= t + 3; i++) {
    const n = notes[i];
    if (!anyLane && n.lane !== lane) continue;
    if (!best || Math.abs(n.t - t) < Math.abs(best.t - t)) best = n;
    if (n.t > t + 0.35 && best) break;
  }
  return best ? best.band : defaultBand(mode, lane);
}

/** Plays the press sound for `lane` at song time `t` (notes/curve may be missing, e.g. in the key test). */
export function playHit(p: SongPlayer, sounds: HitSounds, style: HitStyle, mode: Mode, lane: number, t: number, notes: PlayNote[] | null, curve: Intensity | null): void {
  if (style === 'off') return;
  if (style === 'tok') {
    p.playSfx(sounds.tok, 0.5, [1, 1.12, 1.26, 1.41][lane] ?? 1);
    return;
  }
  const band = notes ? bandForPress(notes, mode, lane, t) : defaultBand(mode, lane);
  const I = curve ? intensityAt(curve, Math.max(0, t)) : 0.7;
  p.playSfx(sounds.kit[band] ?? sounds.tok, 0.4 + 0.5 * I, 1, 1400 + 15000 * I * I);
}
