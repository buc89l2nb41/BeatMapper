import type { Note } from '../analysis/chart';

export type Mode = 'orbit3' | 'orbit1' | 'line4' | 'line4v';
export const MODES: Mode[] = ['orbit3', 'orbit1', 'line4', 'line4v'];
export const MODE_LANES: Record<Mode, number> = { orbit3: 3, orbit1: 1, line4: 4, line4v: 4 };
export const MODE_LABEL: Record<Mode, string> = {
  orbit3: '원형 궤도 3키',
  orbit1: '원형 궤도 1키',
  line4: '가로 타임라인 4키',
  line4v: '세로 낙하 4키',
};
/** 4-lane modes: notes travel along a straight track (horizontal or vertical). */
export const isLineMode = (m: Mode): boolean => m === 'line4' || m === 'line4v';
/** Default key bindings (KeyboardEvent.code); users can change them in the key settings panel. */
export const DEFAULT_KEYS: Record<Mode, string[][]> = {
  orbit3: [['KeyD', 'ArrowLeft'], ['KeyF', 'KeyJ', 'ArrowUp'], ['KeyK', 'ArrowRight']],
  orbit1: [['Space', 'KeyF', 'KeyJ']],
  line4: [['KeyD'], ['KeyF'], ['KeyJ'], ['KeyK']],
  line4v: [['KeyD'], ['KeyF'], ['KeyJ'], ['KeyK']],
};

export type Grade = 'perfect' | 'great' | 'good' | 'miss';
export const WINDOWS_MS = { perfect: 35, great: 70, good: 110 };
export const GRADE_LABEL: Record<Grade, string> = { perfect: 'PERFECT', great: 'GREAT', good: 'GOOD', miss: 'MISS' };
const GRADE_SCORE: Record<Grade, number> = { perfect: 1, great: 0.7, good: 0.4, miss: 0 };

export interface PlayNote {
  t: number;
  lane: number;
  judged: Grade | null;
  errMs: number;
  judgedAt: number;
}

export interface HitEvent {
  note: PlayNote;
  grade: Grade;
  errMs: number;
  at: number;
}

export function playNotes(notes: Note[], mode: Mode): PlayNote[] {
  return notes.map((n) => ({
    t: n.t,
    lane: mode === 'orbit3' ? n.lane3 : isLineMode(mode) ? n.lane4 : 0,
    judged: null,
    errMs: 0,
    judgedAt: 0,
  }));
}

export function gradeOf(absMs: number): Grade {
  if (absMs <= WINDOWS_MS.perfect) return 'perfect';
  if (absMs <= WINDOWS_MS.great) return 'great';
  if (absMs <= WINDOWS_MS.good) return 'good';
  return 'miss';
}

export class Judge {
  readonly notes: PlayNote[];
  combo = 0;
  maxCombo = 0;
  readonly hits: HitEvent[] = [];
  private cursor = 0;

  constructor(notes: PlayNote[]) {
    this.notes = notes;
  }

  /** Marks notes that passed the late window as misses. Returns new misses. */
  update(songTime: number): HitEvent[] {
    const out: HitEvent[] = [];
    const late = WINDOWS_MS.good / 1000;
    while (this.cursor < this.notes.length && this.notes[this.cursor].judged) this.cursor++;
    for (let i = this.cursor; i < this.notes.length; i++) {
      const n = this.notes[i];
      if (n.t > songTime - late) break;
      if (n.judged) continue;
      n.judged = 'miss';
      n.judgedAt = songTime;
      this.combo = 0;
      const ev = { note: n, grade: 'miss' as Grade, errMs: 0, at: songTime };
      this.hits.push(ev);
      out.push(ev);
    }
    return out;
  }

  /** A key press in `lane` at song time `t` (already offset-corrected). */
  press(lane: number, t: number): HitEvent | null {
    const win = WINDOWS_MS.good / 1000;
    let best: PlayNote | null = null;
    let bestD = Infinity;
    for (let i = this.cursor; i < this.notes.length; i++) {
      const n = this.notes[i];
      if (n.t > t + win) break;
      if (n.judged || n.lane !== lane) continue;
      const d = Math.abs(n.t - t);
      if (d <= win && d < bestD) { best = n; bestD = d; }
    }
    if (!best) return null;
    const errMs = (t - best.t) * 1000;
    const grade = gradeOf(Math.abs(errMs));
    best.judged = grade;
    best.errMs = errMs;
    best.judgedAt = t;
    this.combo++;
    this.maxCombo = Math.max(this.maxCombo, this.combo);
    const ev = { note: best, grade, errMs, at: t };
    this.hits.push(ev);
    return ev;
  }

  get done(): boolean {
    return this.notes.every((n) => n.judged);
  }

  summary() {
    const counts: Record<Grade, number> = { perfect: 0, great: 0, good: 0, miss: 0 };
    const errs: number[] = [];
    let score = 0;
    let judged = 0;
    for (const n of this.notes) {
      if (!n.judged) continue;
      judged++;
      counts[n.judged]++;
      score += GRADE_SCORE[n.judged];
      if (n.judged !== 'miss') errs.push(n.errMs);
    }
    const mean = errs.length ? errs.reduce((a, b) => a + b, 0) / errs.length : 0;
    const std = errs.length ? Math.sqrt(errs.reduce((a, b) => a + (b - mean) ** 2, 0) / errs.length) : 0;
    const sorted = [...errs].sort((a, b) => a - b);
    const median = sorted.length ? sorted[Math.floor(sorted.length / 2)] : 0;
    // Accuracy over the notes that were reached (the run may be stopped early with Esc).
    return { counts, errs, mean, std, median, accuracy: judged ? score / judged : 0, judged, maxCombo: this.maxCombo, total: this.notes.length };
  }
}
