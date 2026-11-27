import type { Onset } from './onset';

export type Difficulty = 'easy' | 'normal' | 'hard';
export const DIFFICULTIES: Difficulty[] = ['easy', 'normal', 'hard'];

export interface Note {
  /** Seconds. */
  t: number;
  /** 0..3: low / low-mid / high-mid / high band. */
  lane4: number;
  /** 0..2: low / mid / high band. */
  lane3: number;
  strength: number;
  /** Strongest band at the note (0..3), before lanes are spread out. */
  band: number;
  /** Length in seconds for a long note (hold / roll), 0 for a tap. */
  dur: number;
  /** 1-key chart: a roll (hit as often as you like) instead of a hold. */
  roll?: boolean;
  /** Hold judged on release: the sound stops sharply at the end, so letting go is timed too. */
  rel?: boolean;
  /** Second hit of a quick double (flam). */
  dbl?: boolean;
  /** Estimated pitch at the note (MIDI number, fractional), if found. */
  pitch?: number;
  /** Section index (sections follow changes in loudness). */
  sec?: number;
}

/** Long-note options: share of notes that may become long, overlap with other notes, release-judged holds. */
export interface LongSpec {
  holds: number;
  holdOverlap: boolean;
  release?: boolean;
}

interface DifficultySpec {
  /** Grid subdivisions per beat. */
  subdiv: number;
  /** Max notes per second over the whole song. */
  density: number;
  /** Minimum gap between two notes (seconds). */
  minGap: number;
  /** Share of notes that may get a second note at the same time (a chord). */
  chords: number;
  /** Share of notes that may become long notes. */
  holds: number;
  /** Whether other notes may come while a long note is held. */
  holdOverlap: boolean;
}

export const DIFFICULTY_SPECS: Record<Difficulty, DifficultySpec> = {
  easy: { subdiv: 1, density: 1.6, minGap: 0.32, chords: 0, holds: 0.2, holdOverlap: false },
  normal: { subdiv: 2, density: 3.0, minGap: 0.17, chords: 0.1, holds: 0.16, holdOverlap: false },
  hard: { subdiv: 4, density: 5.5, minGap: 0.09, chords: 0.2, holds: 0.14, holdOverlap: true },
};

/** Same lane twice within this gap gets moved to the next strongest band. */
const JACK_GAP = 0.2;

function gridPoints(beats: number[], subdiv: number): { t: number; spacing: number }[] {
  const out: { t: number; spacing: number }[] = [];
  for (let i = 0; i + 1 < beats.length; i++) {
    const d = (beats[i + 1] - beats[i]) / subdiv;
    for (let s = 0; s < subdiv; s++) out.push({ t: beats[i] + s * d, spacing: d });
  }
  if (beats.length) out.push({ t: beats[beats.length - 1], spacing: out.length ? out[out.length - 1].spacing : 0.5 });
  return out;
}

function rankLanes(values: number[]): number[] {
  return values.map((v, i) => [v, i] as const).sort((a, b) => b[0] - a[0]).map((x) => x[1]);
}

/**
 * Notes are onsets that sit on the beat grid. Higher difficulty uses a finer grid and allows more notes.
 * bandsNorm: per-band novelty normalized per band (BAND_COUNT arrays).
 */
export function buildChart(
  onsets: Onset[],
  beats: number[],
  bandsNorm: Float32Array[],
  duration: number,
  difficulty: Difficulty,
  bandLevel: Float32Array[] = [],
  frameRate = 100,
): Note[] {
  const spec = DIFFICULTY_SPECS[difficulty];
  const grid = gridPoints(beats, spec.subdiv);
  const cands: Onset[] = [];
  let oi = 0;
  for (const g of grid) {
    const tol = Math.min(0.35 * g.spacing, 0.06);
    while (oi < onsets.length && onsets[oi].t < g.t - tol) oi++;
    let best: Onset | null = null;
    for (let j = oi; j < onsets.length && onsets[j].t <= g.t + tol; j++) {
      if (!best || onsets[j].strength > best.strength) best = onsets[j];
    }
    if (best && (cands.length === 0 || cands[cands.length - 1] !== best)) cands.push(best);
  }

  // Keep the strongest candidates subject to min gap and overall density.
  const maxNotes = Math.max(1, Math.round(spec.density * duration));
  const byStrength = [...cands].sort((a, b) => b.strength - a.strength);
  const accepted: Onset[] = [];
  const times: number[] = [];
  for (const c of byStrength) {
    if (accepted.length >= maxNotes) break;
    // binary search for neighbours
    let lo = 0;
    let hi = times.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (times[mid] < c.t) lo = mid + 1;
      else hi = mid;
    }
    const tooClose =
      (lo < times.length && times[lo] - c.t < spec.minGap) || (lo > 0 && c.t - times[lo - 1] < spec.minGap);
    if (tooClose) continue;
    times.splice(lo, 0, c.t);
    accepted.splice(lo, 0, c);
  }

  const notes: Note[] = [];
  const chordCands: { note: Note; second4: number; second3: number; score: number }[] = [];
  let prev4 = { lane: -1, t: -Infinity };
  let prev3 = { lane: -1, t: -Infinity };
  for (const o of accepted) {
    const v4: number[] = [];
    for (let b = 0; b < bandsNorm.length; b++) {
      const arr = bandsNorm[b];
      let m = 0;
      for (let k = Math.max(0, o.frame - 1); k <= Math.min(arr.length - 1, o.frame + 1); k++) m = Math.max(m, arr[k]);
      v4.push(m);
    }
    const v3 = [v4[0], Math.max(v4[1], v4[2]), v4[3]];
    const r4 = rankLanes(v4);
    const r3 = rankLanes(v3);
    let lane4 = r4[0];
    if (lane4 === prev4.lane && o.t - prev4.t < JACK_GAP) lane4 = r4[1];
    let lane3 = r3[0];
    if (lane3 === prev3.lane && o.t - prev3.t < JACK_GAP) lane3 = r3[1];
    prev4 = { lane: lane4, t: o.t };
    prev3 = { lane: lane3, t: o.t };
    const note: Note = { t: o.t, lane4, lane3, strength: o.strength, band: r4[0], dur: 0 };
    notes.push(note);
    // chord candidate: a strong onset where a second band is almost as strong as the first
    const second4 = r4.find((l) => l !== lane4)!;
    const second3 = r3.find((l) => l !== lane3)!;
    if (v4[second4] >= 0.6 * v4[lane4]) chordCands.push({ note, second4, second3, score: o.strength * (v4[second4] / Math.max(1e-6, v4[lane4])) });
  }

  // chords: the strongest candidates, up to the difficulty's share
  const extra: Note[] = [];
  const maxChords = Math.round(spec.chords * notes.length);
  chordCands.sort((a, b) => b.score - a.score);
  for (const c of chordCands.slice(0, maxChords)) {
    extra.push({ t: c.note.t, lane4: c.second4, lane3: c.second3, strength: c.note.strength, band: c.second4, dur: 0 });
  }
  const all = [...notes, ...extra].sort((a, b) => a.t - b.t);
  if (bandLevel.length) addLongNotes(all, beats, bandLevel, frameRate, spec);
  return all;
}

/** Seconds per beat around time t (0.5 when no beats were found). */
export function beatAt(beats: number[], t: number): number {
  if (beats.length < 2) return 0.5;
  let lo = 1;
  while (lo < beats.length - 1 && beats[lo] < t) lo++;
  return beats[lo] - beats[lo - 1];
}

/**
 * Long notes come from sustained sounds: after the onset, the level of the note's band stays above
 * 60% of the way from the band's quiet floor to its level at the onset. The note may not run into
 * the next note in its lane (nor any note, unless the difficulty allows overlaps), is at least one
 * beat long, and is rounded down to half beats. The longest ones win, up to the difficulty's share.
 */
export function addLongNotes(notes: Note[], beats: number[], level: Float32Array[], frameRate: number, spec: LongSpec): void {
  const floors = level.map((arr) => {
    const s: number[] = [];
    for (let i = 0; i < arr.length; i += 4) s.push(arr[i]);
    s.sort((a, b) => a - b);
    return s.length ? s[Math.floor(s.length * 0.2)] : 0;
  });
  const cands: { n: Note; dur: number; rel: boolean }[] = [];
  for (let i = 0; i < notes.length; i++) {
    const n = notes[i];
    let nextSame = Infinity;
    let nextAny = Infinity;
    for (let k = i + 1; k < notes.length; k++) {
      const d = notes[k].t - n.t;
      if (d < 0.005) {
        if (notes[k].lane4 === n.lane4) { nextSame = 0; break; }
        continue; // other half of a chord
      }
      nextAny = Math.min(nextAny, notes[k].t);
      if (notes[k].lane4 === n.lane4) { nextSame = notes[k].t; break; }
    }
    // a chord's other note at the same time: only one of the two may become long
    if (i > 0 && notes[i - 1].t > n.t - 0.005) continue;
    let limit = nextSame - 0.25;
    if (!spec.holdOverlap) limit = Math.min(limit, nextAny - 0.2);
    const beat = beatAt(beats, n.t);
    const minDur = Math.max(0.45, beat * 0.95);
    if (limit - n.t < minDur) continue;
    const arr = level[n.band];
    const f0 = Math.round(n.t * frameRate);
    let l0 = 0;
    for (let f = f0; f < Math.min(arr.length, f0 + 5); f++) l0 = Math.max(l0, arr[f]);
    const floor = floors[n.band];
    if (l0 - floor < 0.05) continue;
    const thr = floor + 0.6 * (l0 - floor);
    let f = f0 + 5;
    const fLimit = Math.min(arr.length - 3, Math.floor(limit * frameRate), f0 + Math.round(4 * frameRate));
    while (f < fLimit && (arr[f] + arr[f + 1] + arr[f + 2]) / 3 >= thr) f++;
    // a sharp stop (the level falls to 30% within 40 ms) makes a release-judged hold, ending on the
    // nearest 16th; otherwise the end is rounded down to half beats
    const sharp = spec.release && f < fLimit && Math.min(...[1, 2, 3, 4].map((d) => arr[Math.min(arr.length - 1, f + d)])) < floor + 0.3 * (l0 - floor);
    const step = sharp ? beat / 4 : beat / 2;
    const raw = f / frameRate - n.t;
    let dur = sharp ? Math.round(raw / step) * step : Math.floor(raw / step) * step;
    if (n.t + dur > limit) dur -= step;
    if (dur >= minDur) cands.push({ n, dur, rel: !!sharp });
  }
  cands.sort((a, b) => b.dur - a.dur);
  for (const c of cands.slice(0, Math.round(spec.holds * notes.length))) {
    c.n.dur = c.dur;
    if (c.rel) c.n.rel = true;
  }
}
