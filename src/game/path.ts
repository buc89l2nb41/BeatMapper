import type { PlayNote } from './judge';

/**
 * Path for the "박자 징검다리" mode.
 *
 * Two markers take turns: one rests on a tile (the pivot) while the other circles it. A press on the
 * beat moves the pivot onto the tile under the circling marker, and the markers swap. At normal speed
 * the circling marker turns half a circle per beat, so the bend between tiles shows the rhythm:
 * 1 beat = straight on, 1/2 beat = 90 degrees, 1/4 = 45, 1/3 = 60, 2/3 = 120 (gaps snap to the nearest
 * 16th or triplet).
 *
 * - Speed marks: a tile with a rabbit makes the marker turn faster from there on, a turtle slower (from
 *   half to four times normal speed). The builder picks a speed for each stretch of the song so that its
 *   most common gap is drawn as a straight line: a run of 8ths after a rabbit is a straight line, not a
 *   zigzag. Speed changes only where that clearly pays off, so the marks stay rare.
 * - Reversals: a tile with a reversal mark makes the marker circle the other way from there on. They are
 *   used only where the path would otherwise run into itself (the builder looks ahead, backs up and
 *   prefers open space to need as few as possible).
 * - Spin marks: quick doubles (and notes too close for a readable bend) do not get a tile; they are hit
 *   while the marker keeps circling, shown as a mark on the orbit.
 * - Long rests: each full extra turn of the marker is shown as a ring on the tile it circles, and the
 *   bend shows the remainder. A rest that cannot be shown that way is drawn straight and the marker
 *   turns more slowly to it.
 * - Only tiles that can be on screen together must not overlap; the path may cross its own stretch
 *   from long ago, which has already disappeared.
 */
export interface PathTile {
  x: number;
  y: number;
  /** Index of the note that lands here (-1 for the start tile). */
  note: number;
  sec: number;
  /** Full extra turns of the marker on the way to this tile (a long rest). */
  loops: number;
  /** A rest drawn straight; the marker turns more slowly to it. */
  slow: boolean;
}

export interface PathStep {
  t0: number;
  t1: number;
  /** Tile circled during this step. */
  pivot: number;
  /** Marker angle at t0, and the signed angle swept until t1. */
  m0: number;
  sweep: number;
  /** Spin mark (no tile) or the tile index the step lands on. */
  mid: boolean;
  tile: number;
  slow: boolean;
  /** The circling direction reverses at this step's pivot (reversal mark there). */
  reverse: boolean;
  /** Speed change at this step's pivot: 2 = faster (rabbit), 0.5 = slower (turtle), 1 = none. */
  speedMark: number;
}

export interface PathData {
  tiles: PathTile[];
  steps: PathStep[];
  /** Seconds per beat near the start (for circling before the first note). */
  beat: number;
  /** Turning speed before the first note (1 = half a turn per beat). */
  speed0: number;
  /** Notes turned into spin marks because no tile could be placed. */
  forced: number;
  reversals: number;
  speedChanges: number;
}

const MIN_DIST = 0.7; // tiles closer than this overlap (a 45-degree bend puts tiles 0.77 apart)
/** Tiles that can be on screen at once (4 behind the marker + 60 ahead, with a margin). */
export const VISIBLE_SPAN = 72;
const MID_SWEEP = 0.2 * Math.PI; // a bend sharper than this (gaps under a 16th) becomes a spin mark
const SPEEDS = [0.5, 1, 2, 3, 4];
/** How much more open space a reversal must reach to be chosen when keeping the direction also works; tried from the top down. */
const REVERSE_LADDER = [14, 10, 7, 5, 3, 1];
/** A speed mark is worth it when it saves about this many awkward bends in the next 8 notes. */
const SPEED_MARK_COST = 4;

/** Beat position (fractional beat index) of a time, from the tracked beats. */
function beatPosFn(beats: number[], bpm: number): (t: number) => number {
  if (beats.length < 2) {
    const b = 60 / Math.max(40, bpm || 120);
    return (t) => t / b;
  }
  return (t) => {
    let lo = 0;
    let hi = beats.length - 2;
    if (t <= beats[0]) return (t - beats[0]) / (beats[1] - beats[0]);
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (beats[mid] <= t) lo = mid; else hi = mid - 1;
    }
    return lo + (t - beats[lo]) / (beats[lo + 1] - beats[lo]);
  };
}

function segCross(ax: number, ay: number, bx: number, by: number, cx: number, cy: number, dx: number, dy: number): boolean {
  const d1 = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
  const d2 = (bx - ax) * (dy - ay) - (by - ay) * (dx - ax);
  const d3 = (dx - cx) * (ay - cy) - (dy - cy) * (ax - cx);
  const d4 = (dx - cx) * (by - cy) - (dy - cy) * (bx - cx);
  return d1 * d2 < -1e-9 && d3 * d4 < -1e-9;
}

/** How awkward a gap of x half turns is: straight is best, folds that cannot be drawn are worst. */
function bendCost(x: number): number {
  const near = (v: number) => Math.abs(x - v) < 0.02;
  if (near(1)) return 0;
  if (near(0.5) || near(1.5)) return 1; // right angles: also the ones that need reversals in runs
  if (near(2 / 3) || near(4 / 3)) return 1.2;
  if (x < 0.24) return 6; // too sharp: would need a spin mark
  if (x > 1.6) {
    const k = Math.round((x - 1) / 2);
    const rem = x - 2 * k;
    return rem >= 0.5 && rem <= 1.55 ? 2 : 5; // whole turns plus a bend, or a misleading straight
  }
  return 1.5; // 45/135 and 60 degrees
}

/** Speed (x normal) for every note: the stretch's common gap straight, changing only for a clear gain. */
function speedPlan(gap: number[]): number[] {
  const windowCost = (i: number, sp: number) => {
    let c = 0;
    for (let k = i; k < Math.min(gap.length, i + 8); k++) c += bendCost(gap[k] * sp);
    return c;
  };
  const out: number[] = [];
  let v = gap.length ? SPEEDS.reduce((a, b) => (windowCost(1, b) < windowCost(1, a) ? b : a), 1) : 1;
  for (let i = 0; i < gap.length; i++) {
    let best = v;
    let bestC = windowCost(i, v);
    for (const sp of SPEEDS) {
      if (sp === v) continue;
      const c = windowCost(i, sp) + SPEED_MARK_COST;
      if (c < bestC) { best = sp; bestC = c; }
    }
    v = best;
    out.push(v);
  }
  return out;
}

export function buildPath(notes: PlayNote[], beats: number[], bpm: number): PathData {
  let best: PathData | null = null;
  for (const cost of REVERSE_LADDER) {
    const d = buildOnce(notes, beats, bpm, cost);
    if (!best || d.forced < best.forced) best = d;
    if (d.forced === 0) break;
  }
  return best!;
}

function buildOnce(notes: PlayNote[], beats: number[], bpm: number, reverseCost: number): PathData {
  const beatPos = beatPosFn(beats, bpm);
  const beat = beats.length >= 2 ? beats[1] - beats[0] : 60 / Math.max(40, bpm || 120);
  const n = notes.length;

  // gaps in beats, snapped to the nearest 16th or triplet
  const gap: number[] = [];
  for (let i = 0; i < n; i++) {
    const prev = i ? beatPos(notes[i - 1].t) : beatPos(notes[0].t) - 1;
    const raw = beatPos(notes[i].t) - prev;
    const q4 = Math.max(0.25, Math.round(raw * 4) / 4);
    const q3 = Math.max(1 / 3, Math.round(raw * 3) / 3);
    gap.push(Math.abs(q3 - raw) + 0.02 < Math.abs(q4 - raw) ? q3 : q4);
  }
  const speed = speedPlan(gap);
  const speed0 = speed[0] ?? 1;

  const plan = notes.map((nt, i) => {
    // the first step is a made-up lead-in: one beat at the opening speed, drawn straight
    const g = i === 0 ? 1 : gap[i] * speed[i]; // in half turns
    let sweep = Math.PI * g;
    let slow = false;
    let loops = 0;
    if (g > 1.6) {
      const k = Math.round((sweep - Math.PI) / (2 * Math.PI));
      const rem = sweep - 2 * Math.PI * k;
      if (rem >= 0.5 * Math.PI && rem <= 1.55 * Math.PI) loops = k;
      else { sweep = Math.PI; slow = true; } // drawn straight; the marker turns slower to it
    }
    const mid = i > 0 && (nt.dbl || sweep < MID_SWEEP);
    const speedMark = i > 0 && speed[i] !== speed[i - 1] ? speed[i] / speed[i - 1] : 1;
    return { sweep, slow, mid, loops, speedMark };
  });

  const tiles: PathTile[] = [{ x: 0, y: 0, note: -1, sec: notes[0]?.sec ?? 0, loops: 0, slow: false }];
  // spatial hash of tiles (cells of 1x1 tile units)
  const grid = new Map<number, number[]>();
  const cell = (gx: number, gy: number) => gx * 100003 + gy;
  const addTile = (i: number) => {
    const k = cell(Math.floor(tiles[i].x), Math.floor(tiles[i].y));
    let a = grid.get(k);
    if (!a) { a = []; grid.set(k, a); }
    a.push(i);
  };
  const removeTile = (i: number) => {
    const a = grid.get(cell(Math.floor(tiles[i].x), Math.floor(tiles[i].y)));
    if (a) { const k = a.lastIndexOf(i); if (k >= 0) a.splice(k, 1); }
  };
  addTile(0);
  const anyNear = (x: number, y: number, r: number, fn: (j: number) => boolean): boolean => {
    for (let gx = Math.floor(x - r); gx <= Math.floor(x + r); gx++)
      for (let gy = Math.floor(y - r); gy <= Math.floor(y + r); gy++) {
        const a = grid.get(cell(gx, gy));
        if (a) for (const j of a) if (fn(j)) return true;
      }
    return false;
  };
  const countNear = (x: number, y: number, r: number): number => {
    let c = 0;
    anyNear(x, y, r, () => { c++; return false; });
    return c;
  };
  /** Would a new tile at (x, y), reached from tile `from`, overlap the part of the path on screen with it? */
  const blocked = (x: number, y: number, from: number): boolean => {
    const oldest = tiles.length - VISIBLE_SPAN;
    if (anyNear(x, y, 1, (j) => j >= oldest && j !== from && Math.hypot(tiles[j].x - x, tiles[j].y - y) < MIN_DIST)) return true;
    const f = tiles[from];
    return anyNear((x + f.x) / 2, (y + f.y) / 2, 1.5, (j) => {
      if (j - 1 < oldest || j === 0 || j === from || j - 1 === from) return false;
      return segCross(f.x, f.y, x, y, tiles[j - 1].x, tiles[j - 1].y, tiles[j].x, tiles[j].y);
    });
  };
  /** Open space: fewer tiles nearby, away from the recent stretch and outward from the whole path. */
  const openness = (x: number, y: number): number => {
    const from = Math.max(0, tiles.length - 60);
    let cx = 0;
    let cy = 0;
    for (let j = from; j < tiles.length; j++) { cx += tiles[j].x; cy += tiles[j].y; }
    const c = tiles.length - from;
    let gx = 0;
    let gy = 0;
    for (const t of tiles) { gx += t.x; gy += t.y; }
    return 0.6 * Math.hypot(x - cx / c, y - cy / c) + 0.8 * Math.hypot(x - gx / tiles.length, y - gy / tiles.length) - countNear(x, y, 3);
  };

  interface State { dir: number; m: number; pivot: number }
  const LOOK = 6;
  let work = 0;
  const land = (s: State, i: number, d: number) => {
    const mm = s.m + d * plan[i].sweep;
    const piv = tiles[s.pivot];
    return { mm, x: piv.x + Math.cos(mm), y: piv.y + Math.sin(mm) };
  };
  const skipMids = (s: State, i: number): [State, number] => {
    let m = s.m;
    while (i < n && plan[i].mid) { m += s.dir * plan[i].sweep; i++; }
    return [{ ...s, m }, i];
  };
  const place = (x: number, y: number) => { tiles.push({ x, y, note: -1, sec: 0, loops: 0, slow: false }); addTile(tiles.length - 1); };
  const unplace = () => { removeTile(tiles.length - 1); tiles.pop(); };
  /** Is there a way to place the next `depth` tile notes from note i without overlap? */
  const canContinue = (s0: State, i0: number, depth: number): boolean => {
    const [s, i] = skipMids(s0, i0);
    if (depth === 0 || i >= n || work > 3000) return true;
    for (const d of [s.dir, -s.dir]) {
      work++;
      const o = land(s, i, d);
      if (blocked(o.x, o.y, s.pivot)) continue;
      place(o.x, o.y);
      const ok = canContinue({ dir: d, m: o.mm + Math.PI, pivot: tiles.length - 1 }, i + 1, depth - 1);
      unplace();
      if (ok) return true;
    }
    return false;
  };

  const steps: PathStep[] = [];
  let state: State = { dir: 1, m: Math.PI, pivot: 0 };
  let forced = 0;
  const midPlanned = plan.map((p) => p.mid);
  /** Each tile choice, so a dead end can go back and take the other way at an earlier tile. */
  interface Choice { i: number; state: State; tiles: number; steps: number; other: { d: number; mm: number; x: number; y: number } | null }
  const choices: Choice[] = [];
  let backBudget = n;

  const putTile = (i: number, o: { d: number; mm: number; x: number; y: number }, t0: number) => {
    tiles.push({ x: o.x, y: o.y, note: i, sec: notes[i].sec, loops: plan[i].loops, slow: plan[i].slow });
    addTile(tiles.length - 1);
    steps.push({ t0, t1: notes[i].t, pivot: state.pivot, m0: state.m, sweep: o.d * plan[i].sweep, mid: false, tile: tiles.length - 1, slow: plan[i].slow, reverse: o.d !== state.dir, speedMark: plan[i].speedMark });
    // markers swap: the circling one now rests on the new tile, the other sits on the old pivot
    state = { dir: o.d, m: o.mm + Math.PI, pivot: tiles.length - 1 };
  };
  const putMid = (i: number, t0: number) => {
    steps.push({ t0, t1: notes[i].t, pivot: state.pivot, m0: state.m, sweep: state.dir * plan[i].sweep, mid: true, tile: -1, slow: plan[i].slow, reverse: false, speedMark: plan[i].speedMark });
    state = { ...state, m: state.m + state.dir * plan[i].sweep };
  };
  const undoTo = (c: Choice) => {
    while (tiles.length > c.tiles) { removeTile(tiles.length - 1); tiles.pop(); }
    steps.length = c.steps;
    for (let k = c.i; k < n; k++) plan[k].mid = midPlanned[k];
    state = c.state;
  };

  for (let i = 0; i < n; i++) {
    const p = plan[i];
    const t0 = i ? notes[i - 1].t : notes[0].t - beat;
    if (p.mid) { putMid(i, t0); continue; }
    const opts = [state.dir, -state.dir].map((d) => {
      const o = land(state, i, d);
      const free = !blocked(o.x, o.y, state.pivot);
      // keeping the direction is strongly preferred: a reversal only to avoid running into the path
      const score = openness(o.x, o.y) - (d === state.dir ? 0 : reverseCost);
      return { d, ...o, free, score };
    }).sort((a, b) => b.score - a.score);
    const passes = (o: typeof opts[number], depth: number) => {
      if (!o.free) return false;
      place(o.x, o.y);
      const ok = canContinue({ dir: o.d, m: o.mm + Math.PI, pivot: tiles.length - 1 }, i + 1, depth);
      unplace();
      return ok;
    };
    work = 0;
    let pick = opts.find((o) => passes(o, LOOK));
    if (!pick) {
      // dead end ahead: go back through earlier choices and take the other way there
      const snap = { tiles: tiles.slice(), steps: steps.slice(), mids: plan.map((q) => q.mid), state, choices: choices.slice() };
      let resumed = false;
      for (let b = choices.length - 1; b >= Math.max(0, choices.length - 40) && backBudget > 0; b--) {
        const c = choices[b];
        if (!c.other) continue;
        backBudget--;
        undoTo(c);
        const alt = c.other;
        if (blocked(alt.x, alt.y, state.pivot)) continue;
        place(alt.x, alt.y);
        work = 0;
        const ok = canContinue({ dir: alt.d, m: alt.mm + Math.PI, pivot: tiles.length - 1 }, c.i + 1, Math.min(14, i - c.i + LOOK));
        unplace();
        if (!ok) continue;
        choices.length = b;
        choices.push({ ...c, other: null });
        putTile(c.i, alt, c.i ? notes[c.i - 1].t : notes[0].t - beat);
        i = c.i; // the for loop continues with the note after it
        resumed = true;
        break;
      }
      if (resumed) continue;
      // nothing better: put everything back as it was at this note
      tiles.length = 0;
      tiles.push(...snap.tiles);
      grid.clear();
      tiles.forEach((_, k) => addTile(k));
      steps.length = 0;
      steps.push(...snap.steps);
      snap.mids.forEach((v, k) => { plan[k].mid = v; });
      state = snap.state;
      choices.length = 0;
      choices.push(...snap.choices);
      pick = opts.find((o) => o.free);
    }
    if (!pick) {
      // both ways blocked even after backing up: this note becomes a spin mark (counted)
      forced++;
      plan[i].mid = true;
      putMid(i, t0);
      continue;
    }
    const other = opts.find((o) => o !== pick && o.free) ?? null;
    choices.push({ i, state, tiles: tiles.length, steps: steps.length, other: other && { d: other.d, mm: other.mm, x: other.x, y: other.y } });
    putTile(i, pick, t0);
  }
  return {
    tiles, steps, beat, speed0, forced,
    reversals: steps.filter((s) => s.reverse).length,
    speedChanges: steps.filter((s) => s.speedMark !== 1).length,
  };
}
