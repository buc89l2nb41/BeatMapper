import type { Note } from '../analysis/chart';

export type Mode = 'orbit3' | 'orbit1' | 'line4v' | 'drum2' | 'path1';
export const MODES: Mode[] = ['orbit3', 'orbit1', 'line4v', 'drum2', 'path1'];
/** Judged lanes per mode. */
export const MODE_LANES: Record<Mode, number> = { orbit3: 3, orbit1: 1, line4v: 4, drum2: 2, path1: 1 };
export const MODE_LABEL: Record<Mode, string> = {
  orbit3: '원형 궤도 3키',
  orbit1: '원형 궤도 1키',
  line4v: '세로 낙하 4키',
  drum2: '두 음 드럼',
  path1: '궤도 잇기',
};
/** One-key modes: they use the rhythm-first 1-key chart. */
export const isOneKey = (m: Mode): boolean => m === 'orbit1' || m === 'path1';
/** Modes whose notes travel along a straight track (vertical 4-key, horizontal drum). */
export const isLineMode = (m: Mode): boolean => m === 'line4v' || m === 'drum2';
/**
 * Two-tone drum: one horizontal track, low ("둥") and high ("탁") notes, each played with either hand.
 * Strong accents become big notes; sustained passages become rolls (hit as often as you like).
 */
export const isDrum = (m: Mode): boolean => m === 'drum2';
/**
 * Key slots per mode, mapped to the lane each one plays. The key settings list one row per slot.
 * In the drum mode two slots (left and right hand) share a lane: D/K high, F/J low by default.
 */
export const SLOT_LANE: Record<Mode, number[]> = {
  orbit3: [0, 1, 2],
  orbit1: [0],
  line4v: [0, 1, 2, 3],
  drum2: [1, 0, 0, 1],
  path1: [0],
};
/** Default key bindings per slot (KeyboardEvent.code); users can change them in the key settings panel. */
export const DEFAULT_KEYS: Record<Mode, string[][]> = {
  orbit3: [['KeyD', 'ArrowLeft'], ['KeyF', 'KeyJ', 'ArrowUp'], ['KeyK', 'ArrowRight']],
  orbit1: [['Space', 'KeyF', 'KeyJ']],
  line4v: [['KeyD'], ['KeyF'], ['KeyJ'], ['KeyK']],
  drum2: [['KeyD'], ['KeyF'], ['KeyJ'], ['KeyK']],
  path1: [['Space', 'KeyF', 'KeyJ']],
};

export type Grade = 'perfect' | 'great' | 'good' | 'miss';
export const WINDOWS_MS = { perfect: 35, great: 70, good: 110 };
export const GRADE_LABEL: Record<Grade, string> = { perfect: 'PERFECT', great: 'GREAT', good: 'GOOD', miss: 'MISS' };
const GRADE_SCORE: Record<Grade, number> = { perfect: 1, great: 0.7, good: 0.4, miss: 0 };
/** A hold released this close to its end still counts as held to the end. */
const HOLD_RELEASE_GRACE = 0.12;

export type NoteKind = 'tap' | 'hold' | 'roll';

export interface PlayNote {
  t: number;
  /** End time; equals t for taps. */
  end: number;
  lane: number;
  kind: NoteKind;
  /** Strongest frequency band at the note (0 low .. 3 high), used for the hit sound. */
  band: number;
  /** Drum mode: an accent (a chord in the other modes). */
  big: boolean;
  judged: Grade | null;
  errMs: number;
  judgedAt: number;
  /** Holds: the tail state after the head was hit (or missed). */
  tail: null | 'holding' | 'ok' | 'broken';
  /** Holds: grade of the tail (release-judged holds get a timing grade, others PERFECT or MISS). */
  tailGrade: Grade | null;
  /** Hold whose release is timed against its end (the sound stops sharply there). */
  rel: boolean;
  /** Second hit of a quick double. */
  dbl: boolean;
  /** 1-key mode: angle (radians) on the ring where the note lands, and the spiral direction (+1/-1). */
  ang?: number;
  twist?: number;
  /** Rolls: hits so far. */
  rollHits: number;
  /** Estimated pitch (MIDI) and section index, carried over from the chart. */
  pitch?: number;
  sec: number;
}

export interface HitEvent {
  note: PlayNote;
  grade: Grade;
  errMs: number;
  at: number;
  /** 'tail' = end of a hold, 'roll' = one hit inside a roll, 'rollEnd' = roll finished. */
  kind?: 'tail' | 'roll' | 'rollEnd';
}

/** Lane of a chart note in a mode. */
function laneOf(n: Note, mode: Mode): number {
  if (mode === 'orbit3') return n.lane3;
  if (mode === 'line4v') return n.lane4;
  if (mode === 'drum2') return n.band <= 1 ? 0 : 1;
  return 0;
}

/**
 * Turns the chart into notes for one mode. Notes at the same time (chords) stay separate notes in
 * different lanes; in the drum mode they merge into one big note, and in the 1-key mode into one note.
 * A hold stays a hold only if its lane is free until it ends (in the drum mode holds become rolls,
 * which need the whole track free).
 */
export function playNotes(notes: Note[], mode: Mode): PlayNote[] {
  const sorted = [...notes].sort((a, b) => a.t - b.t);
  const out: PlayNote[] = [];
  for (let i = 0; i < sorted.length; ) {
    let j = i;
    while (j < sorted.length && sorted[j].t - sorted[i].t < 0.005) j++;
    const group = sorted.slice(i, j);
    i = j;
    const make = (n: Note, lane: number, big: boolean): PlayNote => ({
      t: n.t,
      end: n.t + (n.dur || 0),
      lane,
      // the path mode has taps only: every note is one step along the path
      kind: n.dur > 0 && mode !== 'path1' ? (mode === 'drum2' || n.roll ? 'roll' : 'hold') : 'tap',
      band: n.band,
      big,
      judged: null,
      errMs: 0,
      judgedAt: 0,
      tail: null,
      tailGrade: null,
      rel: !!n.rel && n.dur > 0 && !n.roll && mode !== 'drum2',
      dbl: !!n.dbl,
      rollHits: 0,
      pitch: n.pitch,
      sec: n.sec ?? 0,
    });
    if (mode === 'drum2' || isOneKey(mode)) {
      const main = group.reduce((a, b) => (b.dur > a.dur ? b : a));
      out.push(make(main, laneOf(main, mode), mode === 'drum2' && group.length > 1));
    } else {
      const used = new Set<number>();
      for (const n of group) {
        const lane = laneOf(n, mode);
        if (used.has(lane)) continue;
        used.add(lane);
        out.push(make(n, lane, false));
      }
    }
  }
  // holds/rolls need their lane (rolls: the whole track) free until they end
  for (let i = 0; i < out.length; i++) {
    const n = out[i];
    if (n.kind === 'tap') continue;
    for (let k = i + 1; k < out.length && out[k].t <= n.end + 0.15; k++) {
      if (k !== i && (n.kind === 'roll' || isOneKey(mode) || out[k].lane === n.lane)) {
        n.kind = 'tap';
        n.end = n.t;
        n.rel = false;
        break;
      }
    }
  }
  for (const n of out) if (n.kind === 'tap') { n.end = n.t; n.rel = false; }
  if (mode === 'orbit1') placeByMelody(out);
  return out;
}

/**
 * 1-key orbit mode: where a note lands follows the melody. Higher than the song's median pitch lands
 * higher on the ring, lower lands lower (up to 12 semitones = about 70 degrees). Sections take turns:
 * notes come from the right side, then the left side, then alternate sides; the spiral turns the other
 * way in every other section.
 */
function placeByMelody(notes: PlayNote[]): void {
  const ps = notes.map((n) => n.pitch).filter((p): p is number => p !== undefined && Number.isFinite(p)).sort((a, b) => a - b);
  const med = ps.length ? ps[Math.floor(ps.length / 2)] : 60;
  notes.forEach((n, i) => {
    const h = n.pitch === undefined ? 0 : Math.max(-1, Math.min(1, (n.pitch - med) / 12));
    const onRight = -h * 1.2; // screen y grows downward: negative angle = up
    const side = n.sec % 3 === 0 ? 'right' : n.sec % 3 === 1 ? 'left' : i % 2 === 0 ? 'right' : 'left';
    n.ang = side === 'right' ? onRight : Math.PI - onRight;
    n.twist = n.sec % 2 === 0 ? 1 : -1;
  });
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
  /** Holds whose head was hit and whose key is still down. */
  private active: PlayNote[] = [];

  constructor(notes: PlayNote[]) {
    this.notes = notes;
  }

  private emit(ev: HitEvent, out?: HitEvent[]): HitEvent {
    if (ev.grade === 'miss') this.combo = 0;
    else if (ev.kind !== 'roll') {
      this.combo++;
      this.maxCombo = Math.max(this.maxCombo, this.combo);
    }
    if (ev.kind !== 'roll') this.hits.push(ev);
    out?.push(ev);
    return ev;
  }

  /** Misses notes past the late window, finishes rolls and holds that reached their end. */
  update(songTime: number): HitEvent[] {
    const out: HitEvent[] = [];
    const late = WINDOWS_MS.good / 1000;
    while (this.cursor < this.notes.length && this.notes[this.cursor].judged) this.cursor++;
    for (let i = this.cursor; i < this.notes.length; i++) {
      const n = this.notes[i];
      if (n.t > songTime - late) break;
      if (n.judged) continue;
      if (n.kind === 'roll') {
        if (songTime < n.end) continue;
        n.judged = n.rollHits > 0 ? 'perfect' : 'miss';
        n.judgedAt = songTime;
        this.emit({ note: n, grade: n.judged, errMs: 0, at: songTime, kind: 'rollEnd' }, out);
        continue;
      }
      n.judged = 'miss';
      n.judgedAt = songTime;
      if (n.kind === 'hold') { n.tail = 'broken'; n.tailGrade = 'miss'; }
      this.emit({ note: n, grade: 'miss', errMs: 0, at: songTime }, out);
    }
    for (const n of [...this.active]) {
      // release-judged holds must be let go near the end; held past the late window is a miss
      if (n.rel) { if (songTime >= n.end + late) this.finishHold(n, 'miss', songTime, out, (songTime - n.end) * 1000); }
      else if (songTime >= n.end) this.finishHold(n, 'perfect', songTime, out);
    }
    return out;
  }

  private finishHold(n: PlayNote, grade: Grade, t: number, out?: HitEvent[], errMs = 0): HitEvent {
    this.active = this.active.filter((x) => x !== n);
    n.tail = grade === 'miss' ? 'broken' : 'ok';
    n.tailGrade = grade;
    return this.emit({ note: n, grade, errMs, at: t, kind: 'tail' }, out);
  }

  /** A key press in `lane` at song time `t` (already offset-corrected). */
  press(lane: number, t: number): HitEvent | null {
    const win = WINDOWS_MS.good / 1000;
    let best: PlayNote | null = null;
    let bestD = Infinity;
    let roll: PlayNote | null = null;
    for (let i = this.cursor; i < this.notes.length; i++) {
      const n = this.notes[i];
      if (n.t > t + win) break;
      if (n.judged) continue;
      if (n.kind === 'roll') {
        if (t >= n.t - win && t <= n.end) roll = n; // any drum key counts inside a roll
        continue;
      }
      if (n.lane !== lane) continue;
      const d = Math.abs(n.t - t);
      if (d <= win && d < bestD) { best = n; bestD = d; }
    }
    if (!best) {
      if (!roll) return null;
      roll.rollHits++;
      return this.emit({ note: roll, grade: 'perfect', errMs: 0, at: t, kind: 'roll' });
    }
    const errMs = (t - best.t) * 1000;
    const grade = gradeOf(Math.abs(errMs));
    best.judged = grade;
    best.errMs = errMs;
    best.judgedAt = t;
    if (best.kind === 'hold') {
      best.tail = 'holding';
      this.active.push(best);
    }
    return this.emit({ note: best, grade, errMs, at: t });
  }

  /** The last key of `lane` was released at song time `t`. */
  release(lane: number, t: number): HitEvent | null {
    const n = this.active.find((x) => x.lane === lane);
    if (!n) return null;
    if (n.rel) {
      const errMs = (t - n.end) * 1000;
      return this.finishHold(n, errMs < -WINDOWS_MS.good ? 'miss' : gradeOf(Math.abs(errMs)), t, undefined, errMs);
    }
    return this.finishHold(n, t >= n.end - HOLD_RELEASE_GRACE ? 'perfect' : 'miss', t);
  }

  /** After a pause: holds whose key is no longer down are broken. */
  breakUnheld(lanesDown: Set<number>, t: number): HitEvent[] {
    const out: HitEvent[] = [];
    for (const n of [...this.active]) if (!lanesDown.has(n.lane)) this.finishHold(n, 'miss', t, out, -1);
    return out;
  }

  get done(): boolean {
    return this.active.length === 0 && this.notes.every((n) => n.judged);
  }

  summary() {
    const counts: Record<Grade, number> = { perfect: 0, great: 0, good: 0, miss: 0 };
    const errs: number[] = [];
    let score = 0;
    let judged = 0;
    let total = 0;
    const add = (g: Grade) => { judged++; counts[g]++; score += GRADE_SCORE[g]; };
    for (const n of this.notes) {
      total += n.kind === 'hold' ? 2 : 1; // a hold counts its head and its tail
      if (n.kind === 'hold' && n.tailGrade) add(n.tailGrade);
      if (!n.judged) continue;
      add(n.judged);
      if (n.judged !== 'miss' && n.kind !== 'roll') errs.push(n.errMs);
    }
    const mean = errs.length ? errs.reduce((a, b) => a + b, 0) / errs.length : 0;
    const std = errs.length ? Math.sqrt(errs.reduce((a, b) => a + (b - mean) ** 2, 0) / errs.length) : 0;
    const sorted = [...errs].sort((a, b) => a - b);
    const median = sorted.length ? sorted[Math.floor(sorted.length / 2)] : 0;
    const holds = this.notes.filter((n) => n.kind === 'hold').length;
    const rolls = this.notes.filter((n) => n.kind === 'roll').length;
    const rollHits = this.notes.reduce((a, n) => a + n.rollHits, 0);
    // Accuracy over the notes that were reached (the run may be stopped early).
    return { counts, errs, mean, std, median, accuracy: judged ? score / judged : 0, judged, maxCombo: this.maxCombo, total, holds, rolls, rollHits };
  }
}
