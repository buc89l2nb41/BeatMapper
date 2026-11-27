import { movingAverage, percentile } from './util';

export interface Onset {
  /** Seconds. */
  t: number;
  /** Frame index in the novelty curve. */
  frame: number;
  /** Normalized novelty height at the peak (roughly 0..1+). */
  strength: number;
}

export interface PeakPickOptions {
  preMaxMs: number;
  postMaxMs: number;
  preAvgMs: number;
  postAvgMs: number;
  /** Height above the local mean, in units of the normalized curve. */
  delta: number;
  /** Minimum gap between onsets. */
  waitMs: number;
}

export const DEFAULT_PEAK_PICK: PeakPickOptions = {
  preMaxMs: 30,
  postMaxMs: 30,
  preAvgMs: 100,
  postAvgMs: 70,
  delta: 0.06,
  waitMs: 30,
};

/** Scale a curve so its 99.5th percentile is 1. */
export function normalizeCurve(x: Float32Array): Float32Array {
  const scale = percentile(x, 99.5) || 1;
  const out = new Float32Array(x.length);
  for (let i = 0; i < x.length; i++) out[i] = x[i] / scale;
  return out;
}

/** Local-maximum + adaptive-threshold peak picking on a normalized novelty curve. */
export function pickPeaks(
  curve: Float32Array,
  frameRate: number,
  timeOffset: number,
  opts: PeakPickOptions = DEFAULT_PEAK_PICK,
): Onset[] {
  const f = (ms: number) => Math.max(0, Math.round((ms / 1000) * frameRate));
  const preMax = f(opts.preMaxMs);
  const postMax = f(opts.postMaxMs);
  const wait = f(opts.waitMs);
  const avg = movingAverage(curve, f(opts.preAvgMs), f(opts.postAvgMs));
  const out: Onset[] = [];
  let last = -Infinity;
  for (let i = 0; i < curve.length; i++) {
    const v = curve[i];
    if (v < avg[i] + opts.delta) continue;
    let isMax = true;
    for (let j = Math.max(0, i - preMax); j <= Math.min(curve.length - 1, i + postMax); j++) {
      if (curve[j] > v || (curve[j] === v && j < i)) {
        isMax = false;
        break;
      }
    }
    if (!isMax) continue;
    if (i - last < wait) continue;
    // Parabolic interpolation for sub-frame timing.
    let frac = 0;
    if (i > 0 && i < curve.length - 1) {
      const a = curve[i - 1];
      const c = curve[i + 1];
      const den = a - 2 * v + c;
      if (den < 0) frac = Math.max(-0.5, Math.min(0.5, (0.5 * (a - c)) / den));
    }
    out.push({ t: (i + frac) / frameRate + timeOffset, frame: i, strength: v });
    last = i;
  }
  return out;
}
