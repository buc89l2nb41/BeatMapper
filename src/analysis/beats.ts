import { movingAverage } from './util';

/** Transition tightness: how strongly the gap between beats must match the local period. */
const TIGHTNESS = 100;

/**
 * Dynamic-programming beat tracker with a time-varying period.
 * Returns beat frame indices (fractional after local refinement).
 */
export function trackBeats(strength: Float32Array, periodFrames: Float32Array): number[] {
  const n = strength.length;
  if (n === 0) return [];
  let mean = 0;
  for (let i = 0; i < n; i++) mean += strength[i];
  mean /= n;
  let varSum = 0;
  for (let i = 0; i < n; i++) varSum += (strength[i] - mean) ** 2;
  const std = Math.sqrt(varSum / n) || 1;
  const o = new Float32Array(n);
  for (let i = 0; i < n; i++) o[i] = strength[i] / std;

  const score = new Float64Array(n);
  const back = new Int32Array(n).fill(-1);
  for (let t = 0; t < n; t++) {
    const P = periodFrames[t];
    const lo = Math.max(0, Math.round(t - 2 * P));
    const hi = Math.round(t - P / 2);
    let best = -Infinity;
    let bi = -1;
    for (let tau = lo; tau <= hi; tau++) {
      const pen = Math.log((t - tau) / P);
      const v = score[tau] - TIGHTNESS * pen * pen;
      if (v > best) {
        best = v;
        bi = tau;
      }
    }
    if (bi >= 0 && best > 0) {
      score[t] = o[t] + best;
      back[t] = bi;
    } else {
      score[t] = o[t];
    }
  }

  // Start backtracking from the best-scoring local maximum in the last period.
  const lastP = Math.round(periodFrames[n - 1]);
  let end = n - 1;
  for (let t = Math.max(0, n - 1 - lastP); t < n; t++) if (score[t] > score[end]) end = t;
  const beats: number[] = [];
  for (let t = end; t >= 0; t = back[t]) {
    beats.push(t);
    if (back[t] < 0) break;
  }
  beats.reverse();

  // Trim beats in quiet lead-in / tail: local strength below 10% of the overall average.
  const w = Math.round(periodFrames[0]);
  const local = movingAverage(o, w, w);
  let globalMean = 0;
  for (let i = 0; i < n; i++) globalMean += local[i];
  globalMean /= n;
  const thr = 0.1 * globalMean;
  let a = 0;
  let b = beats.length - 1;
  while (a <= b && local[beats[a]] < thr) a++;
  while (b >= a && local[beats[b]] < thr) b--;
  return beats.slice(a, b + 1);
}
