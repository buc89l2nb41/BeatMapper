import type { PlayNote } from './judge';

/**
 * Path for the "궤도 잇기" mode.
 *
 * Two markers take turns: one rests on a tile (the pivot) while the other circles it. A press on the
 * beat moves the pivot onto the tile under the circling marker, and the markers swap. The circling
 * marker turns half a circle per beat, so the bend between tiles shows the rhythm:
 * 1 beat = straight on, 1/2 beat = 90 degrees, 1/4 = 45, 1/3 = 60, 2/3 = 120 (gaps snap to the nearest 16th or triplet).
 *
 * - Twirl: at any tile the circling direction may reverse. The builder uses this to steer the path so
 *   that no tile and no stretch of path overlaps an earlier one: it prefers open space and only keeps a
 *   choice if the next few tiles can still be placed.
 * - Speed: a section whose notes are mostly very close spins twice as fast, a sparse one half as fast,
 *   so angles stay readable. The first tile at a new speed carries a badge.
 * - Spin marks: notes too close to the previous one for a readable bend (and quick doubles) do not get
 *   a tile; they are hit while the marker keeps circling, shown as a mark on the orbit.
 * - Long rests that would bring the marker almost all the way round become a slow straight segment.
 */
export interface PathTile {
  x: number;
  y: number;
  /** Index of the note that lands here (-1 for the start tile). */
  note: number;
  twirl: boolean;
  badge: string;
  sec: number;
  /** Circling speed on the way to this tile (2 = twice as fast, 0.5 = half), and a slow rest segment. */
  speed: number;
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
}

export interface PathData {
  tiles: PathTile[];
  steps: PathStep[];
  /** Seconds per beat near the start (for circling before the first note). */
  beat: number;
  /** Notes turned into spin marks because both ways were blocked. */
  forced: number;
}

const MIN_DIST = 0.8; // tiles closer than this overlap
const MID_SWEEP = 0.3 * Math.PI; // a bend sharper than this becomes a spin mark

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

export function buildPath(notes: PlayNote[], beats: number[], bpm: number): PathData {
  const beatPos = beatPosFn(beats, bpm);
  const beat = beats.length >= 2 ? beats[1] - beats[0] : 60 / Math.max(40, bpm || 120);

  // gaps in beats
  const n = notes.length;
  const gap: number[] = [];
  for (let i = 0; i < n; i++) {
    const prev = i ? beatPos(notes[i - 1].t) : beatPos(notes[0].t) - 1;
    // nearest 16th or triplet: bends are then multiples of 45 or 60 degrees
    const raw = beatPos(notes[i].t) - prev;
    const q4 = Math.max(0.25, Math.round(raw * 4) / 4);
    const q3 = Math.max(1 / 3, Math.round(raw * 3) / 3);
    gap.push(Math.abs(q3 - raw) + 0.02 < Math.abs(q4 - raw) ? q3 : q4);
  }
  // speed per section from the median gap
  const speedOf = new Map<number, number>();
  const bySec = new Map<number, number[]>();
  notes.forEach((nt, i) => { const a = bySec.get(nt.sec) ?? []; a.push(gap[i]); bySec.set(nt.sec, a); });
  for (const [sec, g] of bySec) {
    const s = [...g].sort((a, b) => a - b);
    const med = s[Math.floor(s.length / 2)];
    speedOf.set(sec, med <= 0.3 ? 2 : med >= 1.4 ? 0.5 : 1);
  }
  // planned sweep and kind for every note (before steering)
  const plan = notes.map((nt, i) => {
    let sweep = Math.PI * gap[i] * (speedOf.get(nt.sec) ?? 1);
    let slow = false;
    if (sweep > 1.6 * Math.PI) { sweep = Math.PI; slow = true; }
    const mid = i > 0 && (nt.dbl || sweep < MID_SWEEP);
    return { sweep, slow, mid };
  });

  // steering search: per tile note, keep the direction or twirl; backtrack on overlap
  const tiles: PathTile[] = [{ x: 0, y: 0, note: -1, twirl: false, badge: '', sec: notes[0]?.sec ?? 0, speed: 1, slow: false }];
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
  /** Calls fn for every tile within the cells around (x, y); stops when fn returns true. */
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
  /** Would a new tile at (x, y), reached from tile `from`, overlap the path? */
  const blocked = (x: number, y: number, from: number): boolean => {
    if (anyNear(x, y, 1, (j) => j !== from && Math.hypot(tiles[j].x - x, tiles[j].y - y) < MIN_DIST)) return true;
    const f = tiles[from];
    return anyNear((x + f.x) / 2, (y + f.y) / 2, 1.5, (j) => {
      if (j === 0 || j === from || j - 1 === from) return false;
      const a = tiles[j - 1];
      const b = tiles[j];
      return segCross(f.x, f.y, x, y, a.x, a.y, b.x, b.y);
    });
  };

  interface State { dir: number; m: number; pivot: number }
  const LOOK = 6; // tile notes checked ahead before a choice is kept
  let work = 0;

  /** Landing spot of tile note i from state s when circling with direction d. */
  const land = (s: State, i: number, d: number) => {
    const mm = s.m + d * plan[i].sweep;
    const piv = tiles[s.pivot];
    return { mm, x: piv.x + Math.cos(mm), y: piv.y + Math.sin(mm) };
  };
  /** Advance over spin marks starting at note i (they only turn the marker). */
  const skipMids = (s: State, i: number): [State, number] => {
    let m = s.m;
    while (i < n && plan[i].mid) { m += s.dir * plan[i].sweep; i++; }
    return [{ ...s, m }, i];
  };
  const place = (x: number, y: number) => { tiles.push({ x, y, note: -1, twirl: false, badge: '', sec: 0, speed: 1, slow: false }); addTile(tiles.length - 1); };
  const unplace = () => { removeTile(tiles.length - 1); tiles.pop(); };
  /** Is there a way to place the next `depth` tile notes from note i without overlap? */
  const canContinue = (s0: State, i0: number, depth: number): boolean => {
    const [s, i] = skipMids(s0, i0);
    if (depth === 0 || i >= n || work > 3000) return true; // per-check work cap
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
  /** Open space: fewer tiles nearby and further from the recent path's centre is better. */
  const openness = (x: number, y: number): number => {
    const from = Math.max(0, tiles.length - 60);
    let cx = 0;
    let cy = 0;
    for (let j = from; j < tiles.length; j++) { cx += tiles[j].x; cy += tiles[j].y; }
    const c = tiles.length - from;
    let gx = 0;
    let gy = 0;
    for (const t of tiles) { gx += t.x; gy += t.y; }
    // away from the recent stretch, and outward from the whole path so it never boxes itself in
    return 0.6 * Math.hypot(x - cx / c, y - cy / c) + 0.8 * Math.hypot(x - gx / tiles.length, y - gy / tiles.length) - countNear(x, y, 3);
  };

  const steps: PathStep[] = [];
  let state: State = { dir: 1, m: Math.PI, pivot: 0 };
  let prevSpeed = speedOf.get(notes[0]?.sec ?? 0) ?? 1;
  let forced = 0;
  const midPlanned = plan.map((p) => p.mid);
  /** Each tile choice, so a dead end can go back and take the other way at an earlier tile. */
  interface Choice { i: number; state: State; prevSpeed: number; tiles: number; steps: number; other: { d: number; mm: number; x: number; y: number } | null }
  const choices: Choice[] = [];
  /** Backtrack budget per dead end and overall. */
  let backBudget = n;

  const putTile = (i: number, o: { d: number; mm: number; x: number; y: number }, t0: number) => {
    const sec = notes[i].sec;
    const speed = speedOf.get(sec) ?? 1;
    const badge = speed !== prevSpeed ? (speed === 2 ? '빠르게 ×2' : speed === 0.5 ? '느리게 ×½' : '보통 ×1') : '';
    tiles.push({ x: o.x, y: o.y, note: i, twirl: o.d !== state.dir, badge, sec, speed, slow: plan[i].slow });
    addTile(tiles.length - 1);
    steps.push({ t0, t1: notes[i].t, pivot: state.pivot, m0: state.m, sweep: o.d * plan[i].sweep, mid: false, tile: tiles.length - 1, slow: plan[i].slow });
    prevSpeed = speed;
    // markers swap: the circling one now rests on the new tile, the other sits on the old pivot
    state = { dir: o.d, m: o.mm + Math.PI, pivot: tiles.length - 1 };
  };
  const putMid = (i: number, t0: number) => {
    steps.push({ t0, t1: notes[i].t, pivot: state.pivot, m0: state.m, sweep: state.dir * plan[i].sweep, mid: true, tile: -1, slow: plan[i].slow });
    state = { ...state, m: state.m + state.dir * plan[i].sweep };
  };
  /** Undo everything from choice c on (tiles, steps, spin marks made at dead ends). */
  const undoTo = (c: Choice) => {
    while (tiles.length > c.tiles) { removeTile(tiles.length - 1); tiles.pop(); }
    steps.length = c.steps;
    for (let k = c.i; k < n; k++) plan[k].mid = midPlanned[k];
    state = c.state;
    prevSpeed = c.prevSpeed;
  };

  for (let i = 0; i < n; i++) {
    const p = plan[i];
    const t0 = i ? notes[i - 1].t : notes[0].t - beat;
    if (p.mid) { putMid(i, t0); continue; }
    const opts = [state.dir, -state.dir].map((d) => {
      const o = land(state, i, d);
      const free = !blocked(o.x, o.y, state.pivot);
      // keeping the direction is preferred unless twirling reaches clearly more open space
      const score = openness(o.x, o.y) - (d === state.dir ? 0 : 1.2);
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
    // keep a choice only if the next 6 tiles can follow it
    let pick = opts.find((o) => passes(o, LOOK));
    if (!pick) {
      // dead end ahead: go back through earlier choices and take the other way there
      const snap = { tiles: tiles.slice(), steps: steps.slice(), mids: plan.map((q) => q.mid), state, prevSpeed, choices: choices.slice() };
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
      prevSpeed = snap.prevSpeed;
      choices.length = 0;
      choices.push(...snap.choices);
      pick = opts.find((o) => o.free);
    }
    if (!pick) {
      // both ways blocked even after backtracking: this note becomes a spin mark (counted)
      forced++;
      plan[i].mid = true;
      putMid(i, t0);
      continue;
    }
    const other = opts.find((o) => o !== pick && o.free) ?? null;
    choices.push({ i, state, prevSpeed, tiles: tiles.length, steps: steps.length, other: other && { d: other.d, mm: other.mm, x: other.x, y: other.y } });
    putTile(i, pick, t0);
  }
  return { tiles, steps, beat, forced };
}
