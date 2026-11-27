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
}

interface DifficultySpec {
  /** Grid subdivisions per beat. */
  subdiv: number;
  /** Max notes per second over the whole song. */
  density: number;
  /** Minimum gap between two notes (seconds). */
  minGap: number;
}

export const DIFFICULTY_SPECS: Record<Difficulty, DifficultySpec> = {
  easy: { subdiv: 1, density: 1.6, minGap: 0.32 },
  normal: { subdiv: 2, density: 3.0, minGap: 0.17 },
  hard: { subdiv: 4, density: 5.5, minGap: 0.09 },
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
    notes.push({ t: o.t, lane4, lane3, strength: o.strength });
  }
  return notes;
}
