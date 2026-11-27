import { addLongNotes, type Difficulty, type Note } from './chart';
import { FFT } from './fft';
import type { Onset } from './onset';

/**
 * Chart for the 1-key mode. With one key only the rhythm can vary, so this chart is built for rhythm
 * rather than for spreading notes over lanes:
 * - a 16th-note grid; off-beat (syncopated) onsets that are stronger than the beat before them get a bonus
 * - the number of notes per bar follows the song's loudness (sparse verses, dense choruses, real rests)
 * - short 16th runs where the music has them, capped per difficulty
 * - a bar whose rhythm repeats an earlier bar is varied (one note dropped or added, alternating)
 * - note types: holds (sustained sounds; release-judged when the sound stops sharply),
 *   rolls (dense snare/tom fills), and quick doubles (two onsets 70-120 ms apart)
 */
interface OneKeySpec {
  /** Average notes per beat at medium loudness. */
  perBeat: number;
  /** Smallest gap between notes, in 16ths. */
  minStep: 1 | 2;
  /** Most notes in a row at 16th spacing. */
  maxRun: number;
  /** Weight of 8th off-beats and of 16ths (0 = not used). */
  offW: number;
  sixW: number;
  rolls: boolean;
  /** Share of notes that may get a quick double. */
  dbl: number;
  holds: number;
  /** Weakest onset score that may become a note. */
  minScore: number;
}

const ONE_KEY: Record<Difficulty, OneKeySpec> = {
  easy: { perBeat: 0.8, minStep: 2, maxRun: 1, offW: 0.75, sixW: 0, rolls: false, dbl: 0, holds: 0.2, minScore: 0.2 },
  normal: { perBeat: 1.4, minStep: 1, maxRun: 3, offW: 1.0, sixW: 0.7, rolls: true, dbl: 0.03, holds: 0.15, minScore: 0.12 },
  hard: { perBeat: 2.1, minStep: 1, maxRun: 6, offW: 1.1, sixW: 0.95, rolls: true, dbl: 0.06, holds: 0.12, minScore: 0.05 },
};

interface GridPt { t: number; spacing: number; pos: number; bar: number }

/** 16th grid over the tracked beats; pos 0 = beat, 2 = 8th off-beat, 1/3 = 16ths. */
function grid16(beats: number[]): GridPt[] {
  const out: GridPt[] = [];
  for (let i = 0; i + 1 < beats.length; i++) {
    const d = (beats[i + 1] - beats[i]) / 4;
    for (let p = 0; p < 4; p++) out.push({ t: beats[i] + p * d, spacing: d, pos: p, bar: Math.floor(i / 4) });
  }
  return out;
}

/** Loudness per frame (mean band level), scaled to 0..1 between the 10th and 95th percentile. */
export function loudnessCurve(bandLevel: Float32Array[]): Float32Array {
  const n = bandLevel[0]?.length ?? 0;
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let s = 0;
    for (const b of bandLevel) s += b[i];
    out[i] = s / bandLevel.length;
  }
  const sample: number[] = [];
  for (let i = 0; i < n; i += 5) sample.push(out[i]);
  sample.sort((a, b) => a - b);
  const lo = sample[Math.floor(sample.length * 0.1)] ?? 0;
  const hi = sample[Math.floor(sample.length * 0.95)] ?? 1;
  for (let i = 0; i < n; i++) out[i] = hi > lo ? Math.min(1, Math.max(0, (out[i] - lo) / (hi - lo))) : 0.5;
  return out;
}

/**
 * Sections from loudness: a new section starts where a bar's loudness moves more than 0.22 away from
 * the running mean of the current section (after at least 4 bars), or after 16 bars.
 */
export function barSections(barLoud: number[]): number[] {
  const sec: number[] = [];
  let cur = 0;
  let start = 0;
  let sum = 0;
  for (let b = 0; b < barLoud.length; b++) {
    const len = b - start;
    const mean = len ? sum / len : barLoud[b];
    if (len >= 16 || (len >= 4 && Math.abs(barLoud[b] - mean) > 0.22)) {
      cur++;
      start = b;
      sum = 0;
    }
    sum += barLoud[b];
    sec.push(cur);
  }
  return sec;
}

/**
 * Pitch at time t: harmonic product spectrum (3 harmonics) of a 4096-sample frame starting 30 ms
 * after the onset, searched between 80 and 1100 Hz. Returns a MIDI number or undefined if too quiet.
 */
export function makePitchFinder(samples: Float32Array, sr: number): (t: number) => number | undefined {
  const N = 4096;
  const fft = new FFT(N);
  const re = new Float32Array(N);
  const im = new Float32Array(N);
  const mag = new Float32Array(N / 2);
  // the three difficulties share most notes, so results are cached per time
  const cache = new Map<number, number | undefined>();
  return (t: number) => {
    const key = Math.round(t * 1000);
    if (cache.has(key)) return cache.get(key);
    const v = pitchOnce(t);
    cache.set(key, v);
    return v;
  };
  function pitchOnce(t: number): number | undefined {
    const s0 = Math.round((t + 0.03) * sr);
    if (s0 < 0 || s0 + N > samples.length) return undefined;
    let energy = 0;
    for (let i = 0; i < N; i++) {
      const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N);
      re[i] = samples[s0 + i] * w;
      im[i] = 0;
      energy += re[i] * re[i];
    }
    if (energy / N < 1e-6) return undefined;
    fft.transform(re, im);
    for (let k = 0; k < N / 2; k++) mag[k] = Math.sqrt(re[k] * re[k] + im[k] * im[k]);
    const binHz = sr / N;
    let best = -1;
    let bestV = 0;
    for (let k = Math.ceil(80 / binHz); k <= Math.floor(1100 / binHz) && 3 * k < N / 2; k++) {
      const v = mag[k] * mag[2 * k] * mag[3 * k];
      if (v > bestV) { bestV = v; best = k; }
    }
    if (best < 0) return undefined;
    return 69 + 12 * Math.log2((best * binHz) / 440);
  }
}

export function buildOneKeyChart(
  onsets: Onset[],
  beats: number[],
  bandsNorm: Float32Array[],
  bandLevel: Float32Array[],
  frameRate: number,
  difficulty: Difficulty,
  barLoud: number[],
  sections: number[],
  pitchAt: (t: number) => number | undefined,
): Note[] {
  const spec = ONE_KEY[difficulty];
  const grid = grid16(beats);
  if (!grid.length) return [];

  // strongest onset per grid point (each onset goes to its nearest point)
  const cand: (Onset | null)[] = grid.map(() => null);
  let gi = 0;
  for (const o of onsets) {
    while (gi + 1 < grid.length && Math.abs(grid[gi + 1].t - o.t) <= Math.abs(grid[gi].t - o.t)) gi++;
    const g = grid[gi];
    if (Math.abs(g.t - o.t) > Math.min(0.3 * g.spacing, 0.05)) continue;
    if (!cand[gi] || o.strength > cand[gi]!.strength) cand[gi] = o;
  }

  const posW = (pos: number) => (pos === 0 ? 1 : pos === 2 ? spec.offW : spec.sixW);
  const score = grid.map((g, i) => {
    const o = cand[i];
    if (!o || posW(g.pos) === 0) return 0;
    let sc = o.strength * posW(g.pos);
    // syncopation: an off-beat onset louder than the beat before it
    if (g.pos !== 0) {
      const beatIdx = i - g.pos;
      const prev = beatIdx >= 0 ? cand[beatIdx] : null;
      if (!prev || o.strength > prev.strength) sc *= 1.25;
    }
    return sc;
  });

  const picked = new Set<number>();
  /** Can grid point i be added without breaking the minimum gap or the run limit? */
  const fits = (i: number): boolean => {
    for (let d = 1; d < spec.minStep; d++) if (picked.has(i - d) || picked.has(i + d)) return false;
    if (spec.minStep === 1) {
      let run = 1;
      for (let k = i - 1; picked.has(k); k--) run++;
      for (let k = i + 1; picked.has(k); k++) run++;
      if (run > spec.maxRun) return false;
    }
    return true;
  };

  // per bar: a quota from the bar's loudness, filled by score
  const seen = new Map<string, number>();
  for (let bar = 0; bar < barLoud.length; bar++) {
    const idx: number[] = [];
    for (let i = bar * 16; i < Math.min(grid.length, bar * 16 + 16); i++) if (score[i] > spec.minScore) idx.push(i);
    if (!idx.length) continue;
    const I = barLoud[bar];
    let quota = Math.round(spec.perBeat * 4 * (0.45 + 1.1 * I));
    if (I < 0.08) quota = Math.min(quota, 1);
    idx.sort((a, b) => score[b] - score[a]);
    const chosen: number[] = [];
    for (const i of idx) {
      if (chosen.length >= quota) break;
      if (!fits(i)) continue;
      picked.add(i);
      chosen.push(i);
    }
    // a bar that repeats an earlier bar's rhythm gets a small change, alternating drop / add
    const key = chosen.map((i) => i - bar * 16).sort((a, b) => a - b).join(',');
    const times = seen.get(key) ?? 0;
    seen.set(key, times + 1);
    if (times > 0 && chosen.length) {
      if (times % 2 === 1 && chosen.length >= 3) {
        const weakest = chosen.reduce((a, b) => (score[b] < score[a] ? b : a));
        picked.delete(weakest);
      } else {
        const extra = idx.find((i) => !picked.has(i) && fits(i));
        if (extra !== undefined) picked.add(extra);
      }
    }
  }

  const bandOf = (o: Onset) => {
    let best = 0;
    for (let b = 1; b < bandsNorm.length; b++) if ((bandsNorm[b][o.frame] ?? 0) > (bandsNorm[best][o.frame] ?? 0)) best = b;
    return best;
  };
  const make = (o: Onset, bar: number): Note => ({
    t: o.t, lane4: 0, lane3: 0, strength: o.strength, band: bandOf(o), dur: 0,
    sec: sections[Math.min(sections.length - 1, bar)] ?? 0,
  });
  let notes: Note[] = [...picked].sort((a, b) => a - b).map((i) => make(cand[i]!, grid[i].bar));
  const barOf = (t: number) => {
    let b = 0;
    while (b + 1 < barLoud.length && beats[(b + 1) * 4] <= t) b++;
    return b;
  };

  // rolls: runs of 4+ onsets 70-160 ms apart where snare/tom bands lead, 0.4-2.5 s long
  if (spec.rolls) {
    const rolls: Note[] = [];
    let a = 0;
    while (a < onsets.length) {
      let b = a;
      while (b + 1 < onsets.length && onsets[b + 1].t - onsets[b].t <= 0.16 && onsets[b + 1].t - onsets[b].t >= 0.07) b++;
      const len = onsets[b].t - onsets[a].t;
      const mid = onsets.slice(a, b + 1);
      const drumish = mid.filter((o) => { const bd = bandOf(o); return bd === 1 || bd === 2; }).length >= mid.length * 0.6;
      if (b - a + 1 >= 4 && len >= 0.4 && len <= 2.5 && drumish) {
        const r = make(onsets[a], barOf(onsets[a].t));
        r.dur = len;
        r.roll = true;
        rolls.push(r);
      }
      a = b + 1;
    }
    for (const r of rolls) notes = notes.filter((n) => n.t < r.t - 0.15 || n.t > r.t + r.dur + 0.15);
    notes.push(...rolls);
    notes.sort((x, y) => x.t - y.t);
  }

  // holds on sustained sounds (one lane, so no overlaps), release-judged when the sound stops sharply
  addLongNotes(notes, beats, bandLevel, frameRate, { holds: spec.holds, holdOverlap: false, release: true });

  // quick doubles: a tap followed 70-120 ms later by another onset at least 40% as strong
  if (spec.dbl > 0) {
    const max = Math.round(spec.dbl * notes.length);
    const cands: { n: Note; o: Onset }[] = [];
    for (let i = 0; i < notes.length; i++) {
      const n = notes[i];
      if (n.dur > 0) continue;
      const next = notes[i + 1];
      const o = onsets.find((x) => x.t - n.t >= 0.07 && x.t - n.t <= 0.12 && x.strength >= 0.4 * n.strength);
      if (o && (!next || next.t - o.t >= 0.15)) cands.push({ n, o });
    }
    cands.sort((a, b) => b.o.strength - a.o.strength);
    for (const c of cands.slice(0, max)) notes.push({ ...make(c.o, barOf(c.o.t)), dbl: true });
    notes.sort((x, y) => x.t - y.t);
  }

  for (const n of notes) {
    const p = pitchAt(n.t);
    if (p !== undefined) n.pitch = p;
  }
  return notes;
}
