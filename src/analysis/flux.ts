import { FFT } from './fft';

/** Band edges in Hz for the four lanes: kick / low-mid / snare-ish / hats. */
export const BAND_EDGES = [0, 150, 800, 4000, Infinity];
export const BAND_COUNT = 4;

export interface FluxResult {
  frameRate: number;
  hop: number;
  fftSize: number;
  /** Seconds to add to frameIndex / frameRate to get the onset time the frame represents. */
  timeOffset: number;
  /** Full-band spectral flux per frame. */
  novelty: Float32Array;
  /** Per-band spectral flux, BAND_COUNT arrays of the same length. */
  bands: Float32Array[];
  /** Per-band level (mean log magnitude) per frame; used to find sustained sounds for long notes. */
  bandLevel: Float32Array[];
}

const DECIM_TAPS = (() => {
  const n = 31;
  const h = new Float32Array(n);
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const m = i - (n - 1) / 2;
    const fc = 0.225; // cutoff as a fraction of the input rate (0.45 of the new Nyquist)
    const sinc = m === 0 ? 2 * fc : Math.sin(2 * Math.PI * fc * m) / (Math.PI * m);
    h[i] = sinc * (0.54 - 0.46 * Math.cos((2 * Math.PI * i) / (n - 1)));
    sum += h[i];
  }
  for (let i = 0; i < n; i++) h[i] /= sum;
  return h;
})();

/** Low-pass (31-tap windowed sinc) and keep every second sample. */
export function decimate2(x: Float32Array): Float32Array {
  const h = DECIM_TAPS;
  const off = (h.length - 1) / 2;
  const out = new Float32Array(Math.floor(x.length / 2));
  for (let j = 0; j < out.length; j++) {
    const c = 2 * j;
    let s = 0;
    if (c - off >= 0 && c + off < x.length) {
      for (let k = 0; k < h.length; k++) s += h[k] * x[c - off + k];
    } else {
      for (let k = 0; k < h.length; k++) {
        const idx = c - off + k;
        if (idx >= 0 && idx < x.length) s += h[k] * x[idx];
      }
    }
    out[j] = s;
  }
  return out;
}

/** Frame lag used for the difference (SuperFlux style); larger lag = less sensitive to slow changes. */
const LAG = 2;

/**
 * Log-compressed spectral flux with a 3-bin maximum filter on the reference frame,
 * which suppresses vibrato and slow pitch glides.
 */
export function spectralFlux(samples: Float32Array, inputRate: number, frameRate = 100): FluxResult {
  // 44.1/48 kHz input is halved first; content above ~10 kHz adds little to onset detection.
  const x = inputRate >= 32000 ? decimate2(samples) : samples;
  const sampleRate = inputRate >= 32000 ? inputRate / 2 : inputRate;
  const hop = Math.round(sampleRate / frameRate);
  const fftSize = 1024;
  const half = fftSize / 2;
  const fft = new FFT(fftSize);
  const win = new Float32Array(fftSize);
  let winSum = 0;
  for (let i = 0; i < fftSize; i++) {
    win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / fftSize);
    winSum += win[i];
  }
  const nFrames = Math.max(1, Math.ceil(x.length / hop));
  const binHz = sampleRate / fftSize;
  const bandOfBin = new Uint8Array(half + 1);
  for (let k = 0; k <= half; k++) {
    const f = k * binHz;
    let b = 0;
    while (b < BAND_COUNT - 1 && f >= BAND_EDGES[b + 1]) b++;
    bandOfBin[k] = b;
  }

  const re = new Float32Array(fftSize);
  const im = new Float32Array(fftSize);
  // Ring buffer of the last LAG+1 log spectra.
  const hist: Float32Array[] = [];
  for (let i = 0; i <= LAG; i++) hist.push(new Float32Array(half + 1));
  const novelty = new Float32Array(nFrames);
  const bands: Float32Array[] = [];
  for (let b = 0; b < BAND_COUNT; b++) bands.push(new Float32Array(nFrames));
  const gamma = 100 / (winSum / 2);
  const bandSum = new Float64Array(BAND_COUNT);
  const bandLevel: Float32Array[] = [];
  for (let b = 0; b < BAND_COUNT; b++) bandLevel.push(new Float32Array(nFrames));
  const binsInBand = new Float64Array(BAND_COUNT);
  for (let k = 1; k < half; k++) binsInBand[bandOfBin[k]]++;
  const levelSum = new Float64Array(BAND_COUNT);

  const processFrame = (n: number, cur: Float32Array) => {
    levelSum.fill(0);
    for (let k = 1; k < half; k++) levelSum[bandOfBin[k]] += cur[k];
    for (let b = 0; b < BAND_COUNT; b++) bandLevel[b][n] = binsInBand[b] ? levelSum[b] / binsInBand[b] : 0;
    if (n < LAG) return;
    const ref = hist[(n - LAG) % (LAG + 1)];
    bandSum.fill(0);
    let total = 0;
    for (let k = 1; k < half; k++) {
      const r = Math.max(ref[k - 1], ref[k], ref[k + 1]);
      const d = cur[k] - r;
      if (d > 0) {
        total += d;
        bandSum[bandOfBin[k]] += d;
      }
    }
    novelty[n] = total;
    for (let b = 0; b < BAND_COUNT; b++) bands[b][n] = bandSum[b];
  };

  // Two real frames per complex FFT: frame n in the real part, frame n+1 in the imaginary part.
  for (let n = 0; n < nFrames; n += 2) {
    const s0 = n * hop - half;
    const s1 = s0 + hop;
    for (let i = 0; i < fftSize; i++) {
      const a = s0 + i;
      const b = s1 + i;
      re[i] = a >= 0 && a < x.length ? x[a] * win[i] : 0;
      im[i] = n + 1 < nFrames && b >= 0 && b < x.length ? x[b] * win[i] : 0;
    }
    fft.transform(re, im);
    const c0 = hist[n % (LAG + 1)];
    const c1 = hist[(n + 1) % (LAG + 1)];
    for (let k = 0; k <= half; k++) {
      const m = (fftSize - k) & (fftSize - 1);
      const xr = 0.5 * (re[k] + re[m]);
      const xi = 0.5 * (im[k] - im[m]);
      const yr = 0.5 * (im[k] + im[m]);
      const yi = 0.5 * (re[m] - re[k]);
      c0[k] = Math.log1p(gamma * Math.sqrt(xr * xr + xi * xi));
      c1[k] = Math.log1p(gamma * Math.sqrt(yr * yr + yi * yi));
    }
    processFrame(n, c0);
    if (n + 1 < nFrames) processFrame(n + 1, c1);
  }
  return {
    frameRate: sampleRate / hop,
    hop,
    fftSize,
    timeOffset: 0,
    novelty,
    bands,
    bandLevel,
  };
}
