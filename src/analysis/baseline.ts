/**
 * Control method: frame energy (RMS) rise above a global threshold, a fixed tempo from the
 * inter-onset-interval histogram, and a constant beat grid anchored at the first onset.
 * It exists only to be compared against the main pipeline in scripts/verify.
 */
export interface BaselineResult {
  onsets: number[];
  bpm: number;
  beats: number[];
}

export function baselineAnalyze(samples: Float32Array, sampleRate: number, frameRate = 100): BaselineResult {
  const hop = Math.round(sampleRate / frameRate);
  const win = hop * 2;
  const n = Math.ceil(samples.length / hop);
  const energy = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let s = 0;
    const start = i * hop - win / 2;
    for (let j = 0; j < win; j++) {
      const idx = start + j;
      if (idx >= 0 && idx < samples.length) s += samples[idx] * samples[idx];
    }
    energy[i] = Math.sqrt(s / win);
  }
  const diff = new Float32Array(n);
  for (let i = 1; i < n; i++) diff[i] = Math.max(0, energy[i] - energy[i - 1]);
  let mean = 0;
  for (let i = 0; i < n; i++) mean += diff[i];
  mean /= n;
  let v = 0;
  for (let i = 0; i < n; i++) v += (diff[i] - mean) ** 2;
  const thr = mean + 1.0 * Math.sqrt(v / n);
  const wait = Math.round(0.05 * frameRate);
  const onsets: number[] = [];
  let last = -Infinity;
  for (let i = 1; i < n - 1; i++) {
    if (diff[i] > thr && diff[i] >= diff[i - 1] && diff[i] >= diff[i + 1] && i - last >= wait) {
      onsets.push(i / frameRate);
      last = i;
    }
  }

  // Tempo: most common inter-onset interval folded into 60..200 BPM (histogram of 1 BPM bins).
  const hist = new Float64Array(201);
  for (let i = 1; i < onsets.length; i++) {
    let bpm = 60 / (onsets[i] - onsets[i - 1]);
    if (!isFinite(bpm) || bpm <= 0) continue;
    while (bpm > 200) bpm /= 2;
    while (bpm < 60) bpm *= 2;
    hist[Math.round(bpm)] += 1;
  }
  let bpm = 120;
  let best = 0;
  for (let b = 60; b <= 200; b++) if (hist[b] > best) { best = hist[b]; bpm = b; }

  const beats: number[] = [];
  if (onsets.length) {
    const period = 60 / bpm;
    const duration = samples.length / sampleRate;
    for (let t = onsets[0]; t < duration; t += period) beats.push(t);
  }
  return { onsets, bpm, beats };
}
