import { trackBeats } from './beats';
import { buildChart, DIFFICULTIES, type Difficulty, type Note } from './chart';
import { spectralFlux } from './flux';
import { barSections, buildOneKeyChart, loudnessCurve, makePitchFinder } from './onekey';
import { normalizeCurve, pickPeaks, type Onset } from './onset';
import { estimateTempo, type TempoPoint } from './tempo';
import { now } from './util';

export type { Difficulty, Note, Onset, TempoPoint };

export interface AnalysisTimings {
  flux: number;
  onsets: number;
  tempo: number;
  beats: number;
  chart: number;
  total: number;
}

export interface AnalysisResult {
  sampleRate: number;
  duration: number;
  frameRate: number;
  timeOffset: number;
  /** Min/max pairs for drawing (WAVE_PER_SEC per second). */
  wave: Float32Array;
  /** Normalized full-band novelty curve. */
  novelty: Float32Array;
  onsets: Onset[];
  beats: number[];
  bpm: number;
  tempoCurve: TempoPoint[];
  charts: Record<Difficulty, Note[]>;
  /** Rhythm-first charts for the 1-key mode (see onekey.ts). */
  oneKey: Record<Difficulty, Note[]>;
  /** Section index per bar (4 beats), from loudness changes. */
  barSection: number[];
  timings: AnalysisTimings;
}

/** Waveform min/max pairs per second of audio (capped for very long files). */
export const WAVE_PER_SEC = 200;
const WAVE_MAX_POINTS = 120000;

export function downmix(channels: Float32Array[]): Float32Array {
  if (channels.length === 1) return channels[0];
  const n = channels[0].length;
  const out = new Float32Array(n);
  for (const ch of channels) for (let i = 0; i < n; i++) out[i] += ch[i];
  const g = 1 / channels.length;
  for (let i = 0; i < n; i++) out[i] *= g;
  return out;
}

function wavePeaks(samples: Float32Array, points: number): Float32Array {
  const out = new Float32Array(points * 2);
  const per = samples.length / points;
  for (let p = 0; p < points; p++) {
    let mn = 0;
    let mx = 0;
    const a = Math.floor(p * per);
    const b = Math.min(samples.length, Math.floor((p + 1) * per));
    for (let i = a; i < b; i++) {
      const v = samples[i];
      if (v < mn) mn = v;
      if (v > mx) mx = v;
    }
    out[2 * p] = mn;
    out[2 * p + 1] = mx;
  }
  return out;
}

/** Sub-frame position of a peak by parabolic interpolation (unchanged if not a local maximum). */
function refinePeak(x: Float32Array, i: number): number {
  if (i <= 0 || i >= x.length - 1) return i;
  const a = x[i - 1];
  const b = x[i];
  const c = x[i + 1];
  if (b < a || b < c) return i;
  const den = a - 2 * b + c;
  return den < 0 ? i + Math.max(-0.5, Math.min(0.5, (0.5 * (a - c)) / den)) : i;
}

/**
 * The autocorrelation tempo has 0.5 BPM steps; the tracked beats give a finer value.
 * Local tempo at each beat = 60 / mean of the surrounding 8 intervals.
 */
function tempoFromBeats(beats: number[], fallbackBpm: number, fallbackCurve: TempoPoint[]): { bpm: number; curve: TempoPoint[] } {
  if (beats.length < 4) return { bpm: fallbackBpm, curve: fallbackCurve };
  const curve: TempoPoint[] = [];
  for (let i = 0; i < beats.length; i++) {
    const a = Math.max(0, i - 4);
    const b = Math.min(beats.length - 1, i + 4);
    curve.push({ t: beats[i], bpm: (60 * (b - a)) / (beats[b] - beats[a]) });
  }
  const sorted = curve.map((p) => p.bpm).sort((a, b) => a - b);
  return { bpm: sorted[Math.floor(sorted.length / 2)], curve };
}

export function analyze(samples: Float32Array, sampleRate: number): AnalysisResult {
  const t0 = now();
  const flux = spectralFlux(samples, sampleRate);
  const t1 = now();
  const novelty = normalizeCurve(flux.novelty);
  const onsets = pickPeaks(novelty, flux.frameRate, flux.timeOffset);
  const t2 = now();
  const tempo = estimateTempo(novelty, flux.frameRate);
  const t3 = now();
  const beatFrames = trackBeats(tempo.strength, tempo.periodFrames);
  const beats = beatFrames.map((f) => refinePeak(tempo.strength, f) / flux.frameRate + flux.timeOffset);
  const { bpm, curve: tempoCurve } = tempoFromBeats(beats, tempo.bpm, tempo.curve);
  const t4 = now();
  const duration = samples.length / sampleRate;
  const bandsNorm = flux.bands.map(normalizeCurve);
  const charts = {} as Record<Difficulty, Note[]>;
  for (const d of DIFFICULTIES) charts[d] = buildChart(onsets, beats, bandsNorm, duration, d, flux.bandLevel, flux.frameRate);
  const loud = loudnessCurve(flux.bandLevel);
  const bars: number[] = [];
  for (let b = 0; b * 4 < beats.length - 1; b++) {
    const f0 = Math.max(0, Math.floor(beats[b * 4] * flux.frameRate));
    const f1 = Math.min(loud.length, Math.max(f0 + 1, Math.floor(beats[Math.min(beats.length - 1, b * 4 + 4)] * flux.frameRate)));
    let sum = 0;
    for (let f = f0; f < f1; f++) sum += loud[f];
    bars.push(f1 > f0 ? sum / (f1 - f0) : 0);
  }
  const barSection = barSections(bars);
  const pitchAt = makePitchFinder(samples, sampleRate);
  const oneKey = {} as Record<Difficulty, Note[]>;
  for (const d of DIFFICULTIES) oneKey[d] = buildOneKeyChart(onsets, beats, bandsNorm, flux.bandLevel, flux.frameRate, d, bars, barSection, pitchAt);
  const wave = wavePeaks(samples, Math.max(1, Math.min(WAVE_MAX_POINTS, Math.round(duration * WAVE_PER_SEC))));
  const t5 = now();
  return {
    sampleRate,
    duration,
    frameRate: flux.frameRate,
    timeOffset: flux.timeOffset,
    wave,
    novelty,
    onsets,
    beats,
    bpm,
    tempoCurve,
    charts,
    oneKey,
    barSection,
    timings: { flux: t1 - t0, onsets: t2 - t1, tempo: t3 - t2, beats: t4 - t3, chart: t5 - t4, total: t5 - t0 },
  };
}
