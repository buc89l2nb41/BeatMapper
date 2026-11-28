import type { Note } from '../analysis/chart';

export type Mode = 'orbit3' | 'orbit1' | 'line4v' | 'drum2' | 'path1' | 'slash2' | 'deck6';
export const MODES: Mode[] = ['orbit3', 'orbit1', 'line4v', 'drum2', 'path1', 'slash2', 'deck6'];
/** Judged lanes per mode (the 6-lane mode has a 7th lane: Space for flick notes). */
export const MODE_LANES: Record<Mode, number> = { orbit3: 3, orbit1: 1, line4v: 4, drum2: 2, path1: 1, slash2: 1, deck6: 7 };
export const MODE_LABEL: Record<Mode, string> = {
  orbit3: '원형 궤도 3키',
  orbit1: '원형 궤도 1키',
  line4v: '세로 낙하 4키',
  drum2: '두 음 드럼',
  path1: '박자 징검다리',
  slash2: '리듬 닌자',
  deck6: '원근 6레인',
};
/**
 * 리듬 닌자: notes fly toward the player in perspective, each with an arrow, and are cut with the mouse
 * as they arrive: hold the button and swipe through the note along its arrow. A wrong direction is a
 * miss; dot notes take any direction. No keys.
 */
export const isSlash = (m: Mode): boolean => m === 'slash2';
/**
 * 원근 6레인: a 6-lane track running into the distance. Notes can be 1-3 lanes wide: a wide note needs
 * every key under it pressed together. Holds stay held while any key under them is down, and flick
 * notes are hit with Space.
 */
export const isDeck = (m: Mode): boolean => m === 'deck6';
/** Directions for the cut mode: 0 up, 1 right, 2 down, 3 left; 4 = dot (any direction). */
export const DIR_ANY = 4;
/** Lane of the flick key in the 6-lane mode. */
export const FLICK_LANE = 6;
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
  deck6: [0, 1, 2, 3, 4, 5, 6],
  slash2: [], // mouse only
};
/** Direction of each key slot, for modes whose keys cut in a direction (none at the moment). */
export const SLOT_DIR: Partial<Record<Mode, number[]>> = {};
/** Default key bindings per slot (KeyboardEvent.code); users can change them in the key settings panel. */
export const DEFAULT_KEYS: Record<Mode, string[][]> = {
  orbit3: [['KeyD', 'ArrowLeft'], ['KeyF', 'KeyJ', 'ArrowUp'], ['KeyK', 'ArrowRight']],
  orbit1: [['Space', 'KeyF', 'KeyJ']],
  line4v: [['KeyD'], ['KeyF'], ['KeyJ'], ['KeyK']],
  drum2: [['KeyD'], ['KeyF'], ['KeyJ'], ['KeyK']],
  path1: [['Space', 'KeyF', 'KeyJ']],
  deck6: [['KeyS'], ['KeyD'], ['KeyF'], ['KeyJ'], ['KeyK'], ['KeyL'], ['Space']],
  slash2: [],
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
  /** Lanes the note covers for judging: lane .. lane + w - 1. */
  w: number;
  /** Where the note is drawn: first column and width (6-lane mode), or column 0..3 (cut mode). */
  col: number;
  cw: number;
  /** Cut mode: row 0 (top) .. 2 (bottom) and direction (see DIR_ANY); -1 elsewhere. */
  row: number;
  dir: number;
  /** 6-lane mode: a flick note (hit with Space). */
  flick: boolean;
  /** Cut mode: the note was hit in the wrong direction. */
  wrongDir?: boolean;
  /** Wide notes: lanes pressed so far (every lane under the note must be pressed). */
  pressed?: number[];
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
function basePlayNote(n: Note, lane: number): PlayNote {
  return {
    t: n.t, end: n.t, lane, kind: 'tap', band: n.band, big: false, judged: null, errMs: 0, judgedAt: 0,
    tail: null, tailGrade: null, rel: false, dbl: false, rollHits: 0, pitch: n.pitch, sec: n.sec ?? 0,
    w: 1, col: lane, cw: 1, row: -1, dir: -1, flick: false,
  };
}

/**
 * Cut mode notes (one blade, the mouse). Column from the lane, row from the band (low bottom, high
 * top). The swings alternate (down, up, down...) so the cuts flow; after a pause a new swing starts from
 * the row (top row up, bottom row down, middle row away from the centre); very quick repeats (under
 * 160 ms) are dots, any direction. Two notes at once stay side by side and take one swing.
 */
/** Cut mode: smallest time between swipes per difficulty (a mouse swipe needs room). */
const SLASH_GAP: Record<string, number> = { easy: 0.9, normal: 0.45, hard: 0.3 };

function slashNotes(notes: Note[], difficulty = 'normal'): PlayNote[] {
  // keep the strongest onsets first, at least SLASH_GAP apart; two at once only on hard
  const minGap = SLASH_GAP[difficulty] ?? 0.5;
  const byStrength = [...notes].sort((a, b) => b.strength - a.strength);
  const kept: Note[] = [];
  const times: number[] = [];
  for (const n of byStrength) {
    const same = times.findIndex((t) => Math.abs(t - n.t) < 0.005);
    if (same >= 0) {
      if (difficulty === 'hard' && kept.filter((k) => Math.abs(k.t - n.t) < 0.005).length < 2) kept.push(n);
      continue;
    }
    if (times.some((t) => Math.abs(t - n.t) < minGap)) continue;
    times.push(n.t);
    kept.push(n);
  }
  const sorted = kept.sort((a, b) => a.t - b.t);
  const out: PlayNote[] = [];
  let last = { t: -9, dir: 0 };
  const opposite = [2, 3, 0, 1, 2];
  for (let i = 0; i < sorted.length; ) {
    let j = i;
    while (j < sorted.length && sorted[j].t - sorted[i].t < 0.005) j++;
    const group = sorted.slice(i, j).slice(0, 2);
    i = j;
    const gap = group[0].t - last.t;
    const rowOf = (n: Note) => (n.band === 0 ? 2 : n.band === 3 ? 0 : 1);
    const first = group[0];
    let dir: number;
    if (gap < 0.16) dir = DIR_ANY;
    else if (gap > 1.2) dir = rowOf(first) === 0 ? 0 : rowOf(first) === 2 ? 2 : first.lane4 <= 1 ? 3 : 1;
    else dir = opposite[last.dir];
    const usedCol = new Set<number>();
    for (const n of group) {
      const p = basePlayNote(n, 0);
      p.col = n.lane4;
      if (usedCol.has(p.col)) p.col = p.col < 2 ? p.col + 1 : p.col - 1;
      usedCol.add(p.col);
      p.row = rowOf(n);
      p.dir = dir;
      out.push(p);
    }
    last = { t: first.t, dir };
  }
  return out;
}

/**
 * 6-lane notes. The four bands spread over six lanes; the strongest notes are 2-3 lanes wide; chords
 * stay side by side; long notes are holds over their width; strong notes before a pause become flicks.
 */
function deckNotes(notes: Note[]): PlayNote[] {
  const sorted = [...notes].sort((a, b) => a.t - b.t);
  const str = sorted.map((n) => n.strength).sort((a, b) => a - b);
  const q = (f: number) => str[Math.min(str.length - 1, Math.floor(str.length * f))] ?? 1;
  const wide2 = q(0.85);
  const wide3 = q(0.96);
  const flickMin = q(0.6);
  const out: PlayNote[] = [];
  const flickCands: PlayNote[] = [];
  const strengthOf = new Map<PlayNote, number>();
  for (let i = 0; i < sorted.length; ) {
    let j = i;
    while (j < sorted.length && sorted[j].t - sorted[i].t < 0.005) j++;
    const group = sorted.slice(i, j);
    i = j;
    const taken: boolean[] = [false, false, false, false, false, false];
    const nextT = sorted[j]?.t ?? Infinity;
    for (const n of group) {
      let w = n.strength >= wide3 ? 3 : n.strength >= wide2 ? 2 : 1;
      if (group.length > 1) w = Math.min(w, 2);
      let col = Math.min(6 - w, [0, 2, 3, 5][n.lane4] ?? 0);
      // chords: slide to the nearest free span
      const free = (c: number) => { for (let k = c; k < c + w; k++) if (taken[k]) return false; return true; };
      if (!free(col)) {
        let found = -1;
        for (let d = 1; d < 6 && found < 0; d++) for (const c of [col - d, col + d]) if (c >= 0 && c + w <= 6 && free(c)) { found = c; break; }
        if (found < 0) continue;
        col = found;
      }
      for (let k = col; k < col + w; k++) taken[k] = true;
      const p = basePlayNote(n, col);
      strengthOf.set(p, n.strength);
      p.w = w;
      p.col = col;
      p.cw = w;
      if (n.dur > 0) {
        p.kind = 'hold';
        p.end = n.t + n.dur;
        p.rel = !!n.rel;
      } else if (group.length === 1 && n.strength >= flickMin && nextT - n.t >= 0.3) {
        flickCands.push(p);
      }
      out.push(p);
    }
  }
  // flicks: the strongest candidates, at least 1.5 s apart, up to 8% of the notes
  const picked: number[] = [];
  for (const p of flickCands.sort((x, y) => (strengthOf.get(y) ?? 0) - (strengthOf.get(x) ?? 0))) {
    if (picked.length >= Math.round(out.length * 0.08)) break;
    if (picked.some((t) => Math.abs(t - p.t) < 1.5)) continue;
    picked.push(p.t);
    p.flick = true;
    p.lane = FLICK_LANE;
    p.w = 1;
  }
  // holds need their lanes free until they end
  for (let a = 0; a < out.length; a++) {
    const n = out[a];
    if (n.kind !== 'hold') continue;
    for (let k = a + 1; k < out.length && out[k].t <= n.end + 0.15; k++) {
      const o = out[k];
      if (o.flick || (o.col < n.col + n.cw && n.col < o.col + o.cw)) { n.kind = 'tap'; n.end = n.t; n.rel = false; break; }
    }
  }
  return out;
}

/** Path mode: shortest gap kept between notes, in beats (strongest notes are kept first). */
const PATH_GAP: Record<string, number> = { easy: 1, normal: 0.5, hard: 0.25 };
/**
 * Path mode: most short gaps (under 3/4 beat) in a row. A run of right-angle bends curls into a square
 * and needs a reversal, so runs stay short below hard.
 */
const PATH_RUN: Record<string, number> = { easy: 0, normal: 2, hard: 4 };

/** Path mode: thins the chart so every step is a turn the player can read in time. */
function pathThin(notes: Note[], difficulty: string, beat: number): Note[] {
  const minGap = (PATH_GAP[difficulty] ?? 0.5) * beat * 0.9;
  const maxRun = PATH_RUN[difficulty] ?? 2;
  const short = beat * 0.75;
  const kept: Note[] = []; // sorted by time
  for (const n of [...notes].sort((a, b) => b.strength - a.strength)) {
    let at = 0;
    while (at < kept.length && kept[at].t < n.t) at++;
    const prev = kept[at - 1];
    const next = kept[at];
    if ((prev && n.t - prev.t < minGap) || (next && next.t - n.t < minGap)) continue;
    // length of the run of short gaps this note would sit in
    let run = 0;
    if (prev && n.t - prev.t < short) {
      run++;
      for (let k = at - 1; k > 0 && kept[k].t - kept[k - 1].t < short; k--) run++;
    }
    if (next && next.t - n.t < short) {
      run++;
      for (let k = at; k + 1 < kept.length && kept[k + 1].t - kept[k].t < short; k++) run++;
    }
    if (run > maxRun) continue;
    kept.splice(at, 0, n);
  }
  return kept;
}

/** `beat` (seconds per beat) is used by the path mode to thin the chart by difficulty. */
export function playNotes(notes: Note[], mode: Mode, difficulty?: string, beat = 0.5): PlayNote[] {
  if (mode === 'slash2') return slashNotes(notes, difficulty);
  if (mode === 'path1') notes = pathThin(notes, difficulty ?? 'normal', beat);
  if (mode === 'deck6') return deckNotes(notes);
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
      w: 1, col: lane, cw: 1, row: -1, dir: -1, flick: false,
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

  /** Timing windows are multiplied by this (wider for mouse cuts). */
  readonly scale: number;

  constructor(notes: PlayNote[], scale = 1) {
    this.notes = notes;
    this.scale = scale;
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
    const late = (WINDOWS_MS.good / 1000) * this.scale;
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

  /**
   * A key press in `lane` at song time `t` (already offset-corrected). `dir` is the key's direction in
   * the cut mode (-1 elsewhere): pressing a note's lane in the wrong direction is a miss.
   */
  press(lane: number, t: number, dir = -1): HitEvent | null {
    const win = (WINDOWS_MS.good / 1000) * this.scale;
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
      if (lane < n.lane || lane >= n.lane + n.w) continue;
      if (n.pressed?.includes(lane)) continue; // that key is already down for this wide note
      const d = Math.abs(n.t - t);
      if (d <= win && d < bestD) { best = n; bestD = d; }
    }
    if (!best) {
      if (!roll) return null;
      roll.rollHits++;
      return this.emit({ note: roll, grade: 'perfect', errMs: 0, at: t, kind: 'roll' });
    }
    // a wide note needs every key under it: it is judged when the last one goes down
    if (best.w > 1) {
      best.pressed = [...(best.pressed ?? []), lane];
      if (best.pressed.length < best.w) return null;
    }
    const wrong = best.dir >= 0 && best.dir !== DIR_ANY && dir >= 0 && dir !== best.dir;
    return this.judgeNote(best, t, wrong);
  }

  /** Judges one given note at song time t (the mouse cut finds the note itself); `wrong` = wrong direction. */
  judgeNote(best: PlayNote, t: number, wrong = false): HitEvent {
    const errMs = (t - best.t) * 1000;
    if (wrong) best.wrongDir = true;
    const grade = wrong ? 'miss' : gradeOf(Math.abs(errMs) / this.scale);
    best.judged = grade;
    best.errMs = errMs;
    best.judgedAt = t;
    if (best.kind === 'hold') {
      best.tail = 'holding';
      this.active.push(best);
    }
    return this.emit({ note: best, grade, errMs, at: t });
  }

  /**
   * A key of `lane` was released at song time `t`; `down` holds the lanes still pressed. A hold ends
   * when no key under it is down any more.
   */
  release(lane: number, t: number, down: Set<number> = new Set()): HitEvent | null {
    const under = (x: PlayNote, l: number) => l >= x.lane && l < x.lane + x.w;
    const n = this.active.find((x) => under(x, lane) && ![...down].some((l) => under(x, l)));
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
    for (const n of [...this.active]) {
      let held = false;
      for (let l = n.lane; l < n.lane + n.w; l++) if (lanesDown.has(l)) held = true;
      if (!held) this.finishHold(n, 'miss', t, out, -1);
    }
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
