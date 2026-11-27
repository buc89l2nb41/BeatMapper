import { movingAverage } from './util';

export interface TempoPoint {
  t: number;
  bpm: number;
}

export interface TempoResult {
  /** Median of the local tempo curve. */
  bpm: number;
  curve: TempoPoint[];
  /** Beat period in frames for every novelty frame. */
  periodFrames: Float32Array;
  /** Onset strength used for tempo/beat tracking (detrended, rectified). */
  strength: Float32Array;
}

export const BPM_MIN = 60;
export const BPM_MAX = 200;
const BPM_STEP = 0.5;
const WINDOW_SEC = 8;
const HOP_SEC = 1;
/** Log-normal tempo prior (center, octave std). */
const PRIOR_BPM = 120;
const PRIOR_OCTAVES = 1.0;
/** Allowed tempo drift between neighbouring windows (std of log ratio). */
const DRIFT_SIGMA = 0.04;
/** Cost of an abrupt tempo change between windows (log-score units); lets the path follow tempo steps. */
const JUMP_COST = 6;

export function onsetStrength(curve: Float32Array, frameRate: number): Float32Array {
  const w = Math.round(0.3 * frameRate);
  const avg = movingAverage(curve, w, w);
  const out = new Float32Array(curve.length);
  for (let i = 0; i < curve.length; i++) out[i] = Math.max(0, curve[i] - avg[i]);
  return out;
}

function autocorr(x: Float32Array, start: number, len: number, maxLag: number): Float64Array {
  const ac = new Float64Array(maxLag + 2);
  const end = Math.min(x.length, start + len);
  for (let lag = 0; lag <= maxLag + 1; lag++) {
    let s = 0;
    for (let i = start; i + lag < end; i++) s += x[i] * x[i + lag];
    const n = end - start - lag;
    ac[lag] = n > 0 ? s / n : 0;
  }
  return ac;
}

function interp(ac: Float64Array, lag: number): number {
  const i = Math.floor(lag);
  if (i + 1 >= ac.length) return 0;
  const f = lag - i;
  return ac[i] * (1 - f) + ac[i + 1] * f;
}

/** Local tempo by windowed autocorrelation, smoothed over time with a Viterbi pass. */
export function estimateTempo(curve: Float32Array, frameRate: number): TempoResult {
  const strength = onsetStrength(curve, frameRate);
  const bpms: number[] = [];
  for (let b = BPM_MIN; b <= BPM_MAX + 1e-9; b += BPM_STEP) bpms.push(b);
  const nB = bpms.length;
  const lagOf = bpms.map((b) => (60 * frameRate) / b);
  const prior = bpms.map((b) => Math.exp(-0.5 * (Math.log2(b / PRIOR_BPM) / PRIOR_OCTAVES) ** 2));
  const maxLag = Math.ceil(2 * lagOf[0]) + 1;

  const winLen = Math.round(WINDOW_SEC * frameRate);
  const hop = Math.round(HOP_SEC * frameRate);
  const n = strength.length;
  const starts: number[] = [];
  if (n <= winLen) starts.push(0);
  else for (let s = 0; s + winLen <= n + hop - 1; s += hop) starts.push(Math.min(s, n - winLen));

  const logScores: Float64Array[] = [];
  for (const s of starts) {
    const ac = autocorr(strength, s, winLen, maxLag);
    const sc = new Float64Array(nB);
    let mx = 0;
    for (let j = 0; j < nB; j++) {
      const l = lagOf[j];
      const v = Math.max(0, interp(ac, l)) + 0.5 * Math.max(0, interp(ac, 2 * l)) + 0.25 * Math.max(0, interp(ac, l / 2));
      sc[j] = v * prior[j];
      if (sc[j] > mx) mx = sc[j];
    }
    for (let j = 0; j < nB; j++) sc[j] = Math.log((mx > 0 ? sc[j] / mx : 0) + 1e-3);
    logScores.push(sc);
  }

  // Viterbi over windows; state = bpm index.
  const W = logScores.length;
  const logB = bpms.map((b) => Math.log(b));
  const maxJump = Math.ceil((3 * DRIFT_SIGMA) / Math.log(1 + BPM_STEP / BPM_MIN)) + 1;
  const back: Int32Array[] = [];
  let prev = Float64Array.from(logScores[0]);
  for (let w = 1; w < W; w++) {
    const cur = new Float64Array(nB);
    const bk = new Int32Array(nB);
    let gi = 0;
    for (let i = 1; i < nB; i++) if (prev[i] > prev[gi]) gi = i;
    for (let j = 0; j < nB; j++) {
      let best = prev[gi] - JUMP_COST;
      let bi = gi;
      for (let i = Math.max(0, j - maxJump); i <= Math.min(nB - 1, j + maxJump); i++) {
        const d = (logB[j] - logB[i]) / DRIFT_SIGMA;
        const v = prev[i] - 0.5 * d * d;
        if (v > best) {
          best = v;
          bi = i;
        }
      }
      cur[j] = best + logScores[w][j];
      bk[j] = bi;
    }
    back.push(bk);
    prev = cur;
  }
  let state = 0;
  for (let j = 1; j < nB; j++) if (prev[j] > prev[state]) state = j;
  const path = new Int32Array(W);
  path[W - 1] = state;
  for (let w = W - 1; w > 0; w--) {
    state = back[w - 1][state];
    path[w - 1] = state;
  }

  const curve2: TempoPoint[] = starts.map((s, w) => ({ t: (s + winLen / 2) / frameRate, bpm: bpms[path[w]] }));
  const periodFrames = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / frameRate;
    let bpm: number;
    if (t <= curve2[0].t) bpm = curve2[0].bpm;
    else if (t >= curve2[curve2.length - 1].t) bpm = curve2[curve2.length - 1].bpm;
    else {
      let k = 0;
      while (curve2[k + 1].t < t) k++;
      const a = curve2[k];
      const b = curve2[k + 1];
      bpm = a.bpm + ((t - a.t) / (b.t - a.t)) * (b.bpm - a.bpm);
    }
    periodFrames[i] = (60 * frameRate) / bpm;
  }
  const sorted = curve2.map((p) => p.bpm).sort((a, b) => a - b);
  return { bpm: sorted[Math.floor(sorted.length / 2)], curve: curve2, periodFrames, strength };
}
