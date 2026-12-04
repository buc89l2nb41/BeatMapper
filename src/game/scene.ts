import type { AnalysisResult } from '../analysis/index';
import type { Difficulty } from '../analysis/chart';
import { laneLabels } from './keys';
import { buildPath, TILES_AHEAD, TILES_BEHIND, type PathData } from './path';
import { DIR_ANY, GRADE_LABEL, isDeck, isDrum, isLineMode, isSlash, MODE_LABEL, MODE_LANES, WINDOWS_MS, type Grade, type HitEvent, type Judge, type Mode, type PlayNote } from './judge';

export const COLORS = {
  bg: '#06070d',
  wave: '#56648f',
  waveHi: '#8fa2d8',
  novelty: '#6ff0c4',
  beat: '#ffffff',
  text: '#e8ecf8',
  dim: '#8189a6',
  /** Secondary text that has to be read while playing. */
  soft: '#c6cde6',
  ring: '#dfe6ff',
  grade: { perfect: '#7ff7d4', great: '#7fc8ff', good: '#ffd27f', miss: '#ff6b7d' } as Record<Grade, string>,
};
const LANE4 = ['#ff5d78', '#ffb54d', '#4dd5ff', '#b48cff'];
const LANE3 = ['#ff5d78', '#ffb54d', '#4dd5ff'];
const LANE1 = ['#9ff0ff'];

/** Note shapes. Each is drawn around (0,0) with the note moving toward +x after rotation. */
export type NoteShape = 'orb' | 'bar' | 'diamond' | 'ring' | 'arrow' | 'star';
export const NOTE_SHAPES: Record<NoteShape, string> = {
  orb: '구슬', bar: '막대', diamond: '다이아', ring: '고리', arrow: '화살표', star: '별',
};
/** Lane color sets. The arrays above are updated in place so every drawing path follows the palette. */
export type Palette = 'neon' | 'pastel' | 'mono' | 'sunset';
export const PALETTES: Record<Palette, { label: string; c4: string[]; c3: string[]; c1: string }> = {
  neon: { label: '네온', c4: ['#ff5d78', '#ffb54d', '#4dd5ff', '#b48cff'], c3: ['#ff5d78', '#ffb54d', '#4dd5ff'], c1: '#9ff0ff' },
  pastel: { label: '파스텔', c4: ['#ffb3c1', '#ffe0a3', '#a8e6ff', '#d4c2ff'], c3: ['#ffb3c1', '#ffe0a3', '#a8e6ff'], c1: '#c9f7ff' },
  mono: { label: '흑백', c4: ['#f2f4fa', '#b9c0d6', '#b9c0d6', '#f2f4fa'], c3: ['#f2f4fa', '#b9c0d6', '#f2f4fa'], c1: '#f2f4fa' },
  sunset: { label: '노을', c4: ['#ff7a45', '#ff4d6d', '#c04dff', '#ffd166'], c3: ['#ff7a45', '#ff4d6d', '#ffd166'], c1: '#ffb37a' },
};
let currentPalette: Palette = 'neon';
export function applyPalette(p: Palette): void {
  const pal = PALETTES[p] ?? PALETTES.neon;
  currentPalette = PALETTES[p] ? p : 'neon';
  LANE4.splice(0, 4, ...pal.c4);
  LANE3.splice(0, 3, ...pal.c3);
  LANE1.splice(0, 1, pal.c1);
}

export function laneColors(mode: Mode): string[] {
  if (mode === 'drum2') return [LANE4[0], LANE4[2]];
  if (mode === 'slash2') return [LANE4[2]];
  if (mode === 'deck6') return [LANE4[2], LANE4[2], LANE4[2], LANE4[2], LANE4[2], LANE4[2], LANE4[3]];
  return isLineMode(mode) ? LANE4 : mode === 'orbit3' ? LANE3 : LANE1;
}
/** Roll color in the drum mode. */
const rollColor = () => LANE4[1];

export const DIFF_LABEL: Record<Difficulty, string> = { easy: '쉬움', normal: '보통', hard: '어려움' };

/** Reveal timeline (seconds after analysis finished). */
export const REVEAL = { wave: [0, 1.1], novelty: [0.9, 2.1], beats: [1.9, 2.9], notes: [2.8, 3.7], morph: [3.8, 5.2] } as const;
export const REVEAL_END = REVEAL.morph[1];
/** Time between the end of the morph and song time 0 (count-in). */
export const LEAD_IN = 2.0;
/** Seconds a note is visible before it is hit, at speed 1. */
export const BASE_APPROACH: Record<Mode, number> = { orbit3: 1.35, orbit1: 1.35, line4v: 1.5, drum2: 1.9, path1: 1, slash2: 2.0, deck6: 1.6 };
/** Current approach times: BASE_APPROACH divided by the scroll speed. */
export const APPROACH: Record<Mode, number> = { ...BASE_APPROACH };
/** Scroll speed range, adjustable in 0.1 steps. */
export const SPEED = { min: 0.5, max: 8, step: 0.1 };
/** Higher speed = notes move faster and stand further apart (the timing does not change). */
export function setScrollSpeed(speed: number): void {
  for (const k of Object.keys(BASE_APPROACH) as Mode[]) APPROACH[k] = BASE_APPROACH[k] / speed;
}

export interface SongInfo {
  an: AnalysisResult;
  fileName: string;
  decodeMs: number;
  difficulty: Difficulty;
  mode: Mode;
  notes: PlayNote[];
}

export interface Popup {
  text: string;
  sub: string;
  color: string;
  x: number;
  y: number;
  born: number;
}

const clamp01 = (x: number) => Math.max(0, Math.min(1, x));
const ease = (x: number) => (x < 0.5 ? 4 * x * x * x : 1 - (-2 * x + 2) ** 3 / 2);
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const prog = (tau: number, r: readonly [number, number]) => clamp01((tau - r[0]) / (r[1] - r[0]));
const MONO = '"Cascadia Mono", Consolas, ui-monospace, monospace';
const SANS = '"Pretendard", "Segoe UI", "Malgun Gothic", system-ui, sans-serif';

type PadIcon = 'none' | 'note' | 'left' | 'up' | 'right' | 'skin' | 'rim' | 'tap';

/** A touch pad: tapping its column plays `lane` (the key slot `slot`, for two-hand drum hits). */
export interface TouchPad {
  slot: number;
  lane: number;
  x0: number;
  x1: number;
  y0: number;
  y1: number;
  color: string;
  /** What is drawn on the key. */
  icon: PadIcon;
  /** The drawn key (same width for every pad); x0..x1 is the wider column that takes taps. */
  kx: number;
  kw: number;
}

export class Scene {
  readonly canvas: HTMLCanvasElement;
  readonly g: CanvasRenderingContext2D;
  w = 0;
  h = 0;
  private freq = new Uint8Array(256);
  shape: NoteShape = 'orb';
  /** Key press state per lane for the lane glow: held now, and when it was last released (s). */
  private held = [false, false, false, false, false, false, false, false];
  private releasedAt = [-1e9, -1e9, -1e9, -1e9, -1e9, -1e9, -1e9, -1e9];

  /** Show the touch pads (set once a touch is seen or the device has a coarse pointer). */
  touchUI = false;

  press(lane: number): void {
    if (lane >= 0 && lane < 8) this.held[lane] = true;
  }

  release(lane: number): void {
    if (lane >= 0 && lane < 8 && this.held[lane]) {
      this.held[lane] = false;
      this.releasedAt[lane] = performance.now() / 1000;
    }
  }

  releaseAll(): void {
    for (let l = 0; l < 8; l++) this.release(l);
  }

  /** 1 while the lane's key is held, fading to 0 over 0.15 s after release. */
  private glow(lane: number): number {
    if (this.held[lane]) return 1;
    return Math.max(0, 1 - (performance.now() / 1000 - this.releasedAt[lane]) / 0.15);
  }

  /** A mode-picker miniature: no song info, score or count-in, just the play field playing itself. */
  readonly mini: boolean;

  constructor(canvas: HTMLCanvasElement, mini = false) {
    this.canvas = canvas;
    this.g = canvas.getContext('2d')!;
    this.mini = mini;
    if (mini) return;
    this.resize();
    window.addEventListener('resize', () => this.resize());
    window.visualViewport?.addEventListener('resize', () => this.resize());
    window.addEventListener('orientationchange', () => setTimeout(() => this.resize(), 200));
  }

  resize(): void {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    this.w = window.innerWidth;
    this.h = window.innerHeight;
    this.canvas.width = Math.round(this.w * dpr);
    this.canvas.height = Math.round(this.h * dpr);
    // CSS size = drawing size; on phones 100vh is taller than the visible area and would stretch the picture
    this.canvas.style.width = `${this.w}px`;
    this.canvas.style.height = `${this.h}px`;
    this.g.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  /**
   * Preview size: lays out the field for a w x h screen (the real one, so the miniature matches the game)
   * and scales it down into a canvas of cssW x cssH.
   */
  setView(w: number, h: number, cssW: number, cssH: number): void {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    this.w = w;
    this.h = h;
    const pw = Math.round(cssW * dpr);
    const ph = Math.round(cssH * dpr);
    if (this.canvas.width !== pw || this.canvas.height !== ph) {
      this.canvas.width = pw;
      this.canvas.height = ph;
    }
    this.g.setTransform(pw / w, 0, 0, ph / h, 0, 0);
  }

  /** Phone held upright: the corner texts need their own places. */
  private get narrow(): boolean {
    return this.w < 700;
  }

  /** Phone on its side: little height left above the touch pads. */
  private get flat(): boolean {
    return this.touchUI && this.h < 500;
  }

  /** Text with a dark outline, readable over notes, tiles and waveforms. */
  private outlined(text: string, x: number, y: number): void {
    const g = this.g;
    g.save();
    g.strokeStyle = 'rgba(6,7,13,0.9)';
    g.lineWidth = 5;
    g.lineJoin = 'round';
    g.strokeText(text, x, y);
    g.restore();
    g.fillText(text, x, y);
  }

  clear(): void {
    const g = this.g;
    g.fillStyle = COLORS.bg;
    g.fillRect(0, 0, this.w, this.h);
    const grd = g.createRadialGradient(this.w / 2, this.h * 0.55, 0, this.w / 2, this.h * 0.55, Math.max(this.w, this.h) * 0.7);
    grd.addColorStop(0, 'rgba(40,52,100,0.35)');
    grd.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = grd;
    g.fillRect(0, 0, this.w, this.h);
  }

  // ---------- geometry ----------

  private strip() {
    const x0 = this.w * 0.07;
    const x1 = this.w * 0.93;
    const cy = this.h * 0.5;
    const halfH = this.h * 0.1;
    return { x0, x1, cy, halfH, novBase: cy + halfH * 2.5, novH: halfH * 1.1 };
  }

  private orbitGeom() {
    const cx = this.w / 2;
    const R = Math.min(this.w, this.h) * (this.flat ? 0.2 : 0.24);
    const cy = this.flat ? this.padTop() - R - 10 : this.h * 0.54;
    return { cx, cy, R, Rc: R * 0.56 };
  }

  /**
   * Track geometry in "field" coordinates: x is time (notes move toward hitX), y spans the 4 lanes.
   * The horizontal mode draws the field as is. The vertical mode draws the same field rotated
   * by -90 degrees (see fieldXf), so field x runs up the screen and notes fall onto a hit line near the bottom.
   */
  private lineGeom(mode: Mode = 'drum2') {
    if (mode === 'drum2') {
      // one horizontal track, hit circle on the left
      const hitX = this.w * 0.16;
      const laneH = Math.min(this.h * 0.2, 150);
      const c = this.h * 0.56;
      return { hitX, top: c - laneH / 2, bottom: c + laneH / 2, laneH, pps: (this.w - hitX) / APPROACH.drum2 };
    }
    if (mode === 'line4v') {
      // touch: four finger-wide lanes, and the hit line sits just above the touch pads
      const hitX = this.touchUI ? this.h - this.padTop() + 20 : this.h * 0.17;
      const laneH = this.touchUI
        ? Math.min(this.w * 0.235, 120)
        : Math.min(Math.max(this.w * 0.085, this.w < 700 ? this.w * 0.2 : 0), this.h * 0.12, 100);
      const c = this.h / 2;
      return { hitX, top: c - 2 * laneH, bottom: c + 2 * laneH, laneH, pps: (this.h - hitX) / APPROACH.line4v };
    }
    throw new Error(`no line geometry for ${mode}`);
  }

  /** How far the field reaches in x: the vertical lanes run up the screen, which is longer than wide on a phone. */
  private fieldLen(mode: Mode): number {
    return mode === 'line4v' ? Math.max(this.w, this.h) : this.w;
  }

  /** Field y of a lane's center (the drum mode has one track for both lanes). */
  private laneY(mode: Mode, L: { top: number; laneH: number }, lane: number): number {
    return isDrum(mode) ? L.top + L.laneH / 2 : L.top + (lane + 0.5) * L.laneH;
  }

  /** Track backgrounds and hit marks for the straight modes (alpha a). */
  private drawTrack(mode: Mode, L: { hitX: number; top: number; laneH: number }, a: number): void {
    const g = this.g;
    const len = this.fieldLen(mode);
    const colors = laneColors(mode);
    if (isDrum(mode)) {
      g.globalAlpha = 0.6 * a;
      g.fillStyle = 'rgba(255,255,255,0.05)';
      g.fillRect(0, L.top, this.w, L.laneH);
      g.globalAlpha = a;
      g.strokeStyle = 'rgba(255,255,255,0.18)';
      g.lineWidth = 1;
      g.strokeRect(-1, L.top, this.w + 2, L.laneH);
      // hit circle: outer ring in the high color, inner disc in the low color
      const cy = L.top + L.laneH / 2;
      const R = L.laneH * 0.36;
      g.lineWidth = 4;
      g.strokeStyle = colors[1];
      g.beginPath();
      g.arc(L.hitX, cy, R, 0, Math.PI * 2);
      g.stroke();
      g.fillStyle = colors[0];
      g.globalAlpha = 0.35 * a;
      g.beginPath();
      g.arc(L.hitX, cy, R * 0.62, 0, Math.PI * 2);
      g.fill();
      g.globalAlpha = 1;
      return;
    }
    for (let l = 0; l < 4; l++) {
      const y = L.top + l * L.laneH;
      g.globalAlpha = 0.6 * a;
      g.fillStyle = l % 2 ? 'rgba(255,255,255,0.025)' : 'rgba(255,255,255,0.05)';
      g.fillRect(0, y, len, L.laneH);
      g.fillStyle = colors[l];
      g.globalAlpha = a;
      g.fillRect(L.hitX - 3, y + 4, 6, L.laneH - 8);
    }
    g.globalAlpha = 1;
  }

  /**
   * Field -> screen transform for the vertical mode at morph progress m:
   * screen = sc + R(-90deg * m) * (field - fc). At m = 0 it is the identity (the analysis strip is drawn
   * flat), at m = 1 field x maps to screen height - x and lanes are centered horizontally.
   */
  private fieldXf(m: number): [number, number, number, number, number, number] {
    const fcx = this.h / 2;
    const fcy = this.h / 2;
    const scx = lerp(fcx, this.w / 2, m);
    const scy = this.h / 2;
    const th = (-Math.PI / 2) * m;
    const c = Math.cos(th);
    const sn = Math.sin(th);
    return [c, sn, -sn, c, scx - (c * fcx - sn * fcy), scy - (sn * fcx + c * fcy)];
  }

  private fieldToScreen(mode: Mode, m: number, fx: number, fy: number): [number, number] {
    if (mode !== 'line4v') return [fx, fy];
    const [a, b, c, d, e, f] = this.fieldXf(m);
    return [a * fx + c * fy + e, b * fx + d * fy + f];
  }

  /** Direction (radians) a note travels along in orbit modes. */
  private noteAngle(mode: Mode, n: PlayNote, now: number, bpm: number): number {
    if (mode === 'orbit3') return [Math.PI, -Math.PI / 2, 0][n.lane];
    // 1-key: lands where the melody puts it, spiralling in (direction alternates by section)
    if (n.ang !== undefined) return n.ang + (n.twist ?? 1) * (n.t - now) * 0.9;
    const beatPhase = (n.t * bpm) / 60;
    return -Math.PI / 2 + beatPhase * (Math.PI / 2) + (n.t - now) * 1.1;
  }

  private orbitSpawn(angle: number): number {
    const { cx, cy, R } = this.orbitGeom();
    const ax = Math.abs(Math.cos(angle)) > 1e-3 ? (Math.cos(angle) > 0 ? this.w - cx : cx) / Math.abs(Math.cos(angle)) : Infinity;
    const ay = Math.abs(Math.sin(angle)) > 1e-3 ? (Math.sin(angle) > 0 ? this.h - cy : cy) / Math.abs(Math.sin(angle)) : Infinity;
    return Math.max(R * 1.6, Math.min(ax, ay, R * 3.2) - 10);
  }

  // ---------- idle / decoding ----------

  drawIdle(time: number, dragging: boolean, message: string, mode: Mode = 'orbit3'): void {
    this.clear();
    const g = this.g;
    const { cx, R } = this.orbitGeom();
    // the drum track sits where the text would be, so the text moves above it
    const persp = isSlash(mode) || isDeck(mode);
    const cy = isDrum(mode) || mode === 'path1' ? this.h * 0.3 : persp ? this.h * 0.22 : this.orbitGeom().cy;
    const line = isLineMode(mode) || mode === 'path1' || persp;
    // a live preview of the selected mode, note shape and lane colors
    this.drawModePreview(time, mode);
    if (!line) {
      const pulse = 1 + 0.03 * Math.sin(time * 2.2);
      g.save();
      g.strokeStyle = dragging ? COLORS.novelty : 'rgba(223,230,255,0.55)';
      g.lineWidth = dragging ? 4 : 2;
      g.setLineDash([10, 12]);
      g.lineDashOffset = -time * 30;
      g.beginPath();
      g.arc(cx, cy, R * pulse, 0, Math.PI * 2);
      g.stroke();
      g.restore();
    } else {
      // text panel over the track
      const pw = Math.min(this.w - 32, R * 2.5);
      const ph = R * 0.62;
      g.fillStyle = 'rgba(6,7,13,0.82)';
      g.strokeStyle = dragging ? COLORS.novelty : 'rgba(223,230,255,0.35)';
      g.lineWidth = dragging ? 3 : 1.5;
      g.save();
      if (!dragging) g.setLineDash([10, 12]);
      g.lineDashOffset = -time * 30;
      this.roundRect(cx - pw / 2, cy - ph * 0.5, pw, ph, 14);
      g.fill();
      g.stroke();
      g.restore();
    }
    g.fillStyle = COLORS.text;
    g.textAlign = 'center';
    g.font = `600 ${Math.round(R * 0.13)}px ${SANS}`;
    g.fillText(dragging ? '놓으면 분석을 시작합니다' : (this.touchUI ? '음악 파일을 여세요' : '음악 파일을 끌어다 놓으세요'), cx, cy - 4);
    g.fillStyle = COLORS.dim;
    g.font = `${Math.round(R * 0.075)}px ${SANS}`;
    g.fillText(message || 'WAV · MP3 · OGG · FLAC — 분석은 브라우저 안에서만 합니다', cx, cy + R * 0.16);
    g.font = `${Math.round(R * 0.07)}px ${SANS}`;
    g.fillText(`${MODE_LABEL[mode]} · 노트 ${NOTE_SHAPES[this.shape]} · 색 ${PALETTES[currentPalette].label}`, cx, cy + R * 0.28);
  }

  /**
   * Idle-screen preview of the selected mode with the chosen note shape and lane colors.
   * Notes follow a fixed pseudo-random pattern (one every 0.42 s) and pop where they would be hit.
   */
  private drawModePreview(time: number, mode: Mode): void {
    const g = this.g;
    const EVERY = 0.42;
    const lanesN = MODE_LANES[mode];
    const colors = laneColors(mode);
    const laneOf = (k: number) => (((k * 2654435761) >>> 0) % 97) % lanesN;
    const last = Math.floor(time / EVERY) + 1;

    if (mode === 'path1') {
      this.drawPathField(this.previewPath(), time % 120, 1);
      return;
    }
    if (isSlash(mode) || isDeck(mode)) {
      this.drawPerspectivePreview(time, mode);
      return;
    }

    if (isLineMode(mode)) {
      const L = this.lineGeom(mode);
      const A = APPROACH[mode];
      g.save();
      if (mode === 'line4v') g.transform(...this.fieldXf(1));
      this.drawTrack(mode, L, 1);
      const r = Math.min(L.laneH * 0.27, 30);
      for (let k = last - Math.ceil(A / EVERY) - 2; k <= last + Math.ceil(A / EVERY); k++) {
        const dt = k * EVERY - time; // time until this note reaches the hit line
        const lane = laneOf(k);
        const y = this.laneY(mode, L, lane);
        if (dt > A) continue;
        if (dt >= 0) {
          g.globalAlpha = Math.min(1, (1 - dt / A) * 4);
          this.noteGlyph(L.hitX + dt * L.pps, y, r, colors[lane], 1, Math.PI, L.laneH);
        } else if (dt > -0.3) {
          const q = -dt / 0.3;
          g.globalAlpha = 1 - q;
          g.fillStyle = colors[lane];
          if (isDrum(mode)) {
            g.strokeStyle = colors[lane];
            g.lineWidth = 4;
            g.beginPath();
            g.arc(L.hitX, y, L.laneH * 0.36 * (1 + q * 0.5), 0, Math.PI * 2);
            g.stroke();
          } else g.fillRect(L.hitX - 5, y - L.laneH / 2 + 3, 10 + q * 30, L.laneH - 6);
        }
      }
      g.globalAlpha = 1;
      g.restore();
      this.drawLaneLabels(mode, 1);
      return;
    }

    const { cx, cy, R } = this.orbitGeom();
    const FLY = APPROACH[mode];
    const r = Math.min(this.w, this.h) * 0.017;
    if (mode === 'orbit3') {
      for (let l = 0; l < 3; l++) {
        const a = [Math.PI, -Math.PI / 2, 0][l];
        g.strokeStyle = colors[l];
        g.lineWidth = 7;
        g.globalAlpha = 0.8;
        g.beginPath();
        g.arc(cx, cy, R, a - 0.22, a + 0.22);
        g.stroke();
      }
      g.globalAlpha = 1;
    }
    for (let k = last - Math.ceil(FLY / EVERY) - 2; k <= last; k++) {
      const age = time - (k * EVERY - FLY);
      if (age < 0) continue;
      const lane = laneOf(k);
      const a = mode === 'orbit3' ? [Math.PI, -Math.PI / 2, 0][lane] : -Math.PI / 2 + k * 0.55;
      const spawn = this.orbitSpawn(a);
      const color = colors[lane];
      if (age < FLY) {
        const p = age / FLY;
        const d = spawn + (R - spawn) * p;
        g.globalAlpha = Math.min(1, p * 4);
        this.noteGlyph(cx + Math.cos(a) * d, cy + Math.sin(a) * d, r, color, 1, a + Math.PI);
      } else if (age < FLY + 0.3) {
        const q = (age - FLY) / 0.3;
        g.globalAlpha = 1 - q;
        g.strokeStyle = color;
        g.lineWidth = 3;
        g.beginPath();
        g.arc(cx + Math.cos(a) * R, cy + Math.sin(a) * R, r * (0.8 + q * 1.6), 0, Math.PI * 2);
        g.stroke();
      }
    }
    g.globalAlpha = 1;
  }

  drawDecoding(time: number, fileName: string, stage: string): void {
    this.clear();
    const g = this.g;
    const { cx, cy, R } = this.orbitGeom();
    g.strokeStyle = COLORS.novelty;
    g.lineWidth = 3;
    g.beginPath();
    g.arc(cx, cy, R * 0.5, time * 4, time * 4 + Math.PI * 1.2);
    g.stroke();
    g.fillStyle = COLORS.text;
    g.textAlign = 'center';
    g.font = `600 ${Math.round(R * 0.1)}px ${SANS}`;
    g.fillText(stage, cx, cy + R * 0.85);
    g.fillStyle = COLORS.dim;
    g.font = `${Math.round(R * 0.07)}px ${MONO}`;
    g.fillText(fileName, cx, cy + R * 1.0);
  }

  // ---------- HUD ----------

  drawStats(info: SongInfo, tau: number): void {
    const g = this.g;
    const an = info.an;
    const lines: [string, string, number][] = [
      ['파일', `${info.fileName}`, 0],
      ['길이', `${an.duration.toFixed(1)} s · ${an.sampleRate} Hz`, 0],
      ['디코드', `${info.decodeMs.toFixed(0)} ms`, 0],
      ['분석', `${an.timings.total.toFixed(0)} ms (곡 길이의 ${((an.timings.total / (an.duration * 1000)) * 100).toFixed(2)}%)`, 0],
      ['온셋', `${an.onsets.length}`, REVEAL.novelty[0]],
      ['템포', `${an.bpm.toFixed(1)} BPM · 비트 ${an.beats.length}`, REVEAL.beats[0]],
      ['노트', `${info.notes.length} (${DIFF_LABEL[info.difficulty]})`, REVEAL.notes[0]],
    ];
    const x = 22;
    let y = 74;
    g.textAlign = 'left';
    for (const [k, v, at] of lines) {
      // on a phone the play field needs this corner, so the info fades once the field is ready
      const a = clamp01((tau - at) / 0.3) * (this.narrow || this.flat ? 1 - clamp01((tau - REVEAL_END) / 0.6) : 1);
      if (a <= 0) continue;
      g.globalAlpha = a;
      g.fillStyle = COLORS.soft;
      g.font = `12px ${SANS}`;
      g.fillText(k, x, y);
      g.fillStyle = COLORS.text;
      g.font = `13px ${MONO}`;
      g.fillText(v, x + 46, y);
      y += 19;
    }
    g.globalAlpha = 1;
  }

  private caption(text: string, sub: string, alpha: number): void {
    const g = this.g;
    g.globalAlpha = alpha;
    g.textAlign = 'center';
    g.fillStyle = COLORS.text;
    if (this.narrow) {
      // the song info fills the top of a phone screen: caption between the analysis strip and the touch pads
      g.font = `700 20px ${SANS}`;
      this.outlined(text, this.w / 2, this.h * 0.75 + 26);
      g.fillStyle = COLORS.soft;
      g.font = `600 15px ${MONO}`;
      this.outlined(sub, this.w / 2, this.h * 0.75 + 48);
      g.globalAlpha = 1;
      return;
    }
    g.font = `600 ${Math.round(Math.min(this.w, this.h) * 0.032)}px ${SANS}`;
    g.fillText(text, this.w / 2, this.h * 0.16);
    g.fillStyle = COLORS.dim;
    g.font = `${Math.round(Math.min(this.w, this.h) * 0.019)}px ${MONO}`;
    g.fillText(sub, this.w / 2, this.h * 0.16 + Math.min(this.w, this.h) * 0.04);
    g.globalAlpha = 1;
  }

  // ---------- reveal + play (one continuous scene) ----------

  // ---------- touch pads ----------

  /**
   * Touch pads for a mode, in a row near the bottom of the screen. Each pad stands for a column: a tap
   * anywhere in the column plays its lane (one-key modes: anywhere at all). Pads line up with the lanes
   * where the lanes run down to the bottom (vertical 4 lanes, 6 lanes). Empty for the swipe mode.
   */
  touchPads(mode: Mode): TouchPad[] {
    const colors = laneColors(mode);
    const y1 = this.h - 58; // above the timing meter
    let y0 = this.padTop();
    let keyW = 0; // drawn key width; 0 = the whole column
    /** Pads split at the midpoints between lane centres; the outer ones reach the screen edges. */
    const columns = (centers: number[]) => centers.map((c, k) => ({
      x0: k === 0 ? 0 : (centers[k - 1] + c) / 2,
      x1: k === centers.length - 1 ? this.w : (c + centers[k + 1]) / 2,
    }));
    const even = (n: number) => Array.from({ length: n }, (_, k) => ({ x0: (this.w * k) / n, x1: (this.w * (k + 1)) / n }));
    let cols: { x0: number; x1: number }[];
    let lanes: number[];
    let icons: PadIcon[];
    let mids: number[] | null = null;
    switch (mode) {
      case 'orbit1':
      case 'path1':
        {
        // a slim bar: the whole screen is the pad, and notes pass behind this spot
        const kw = 220;
        y0 = y1 - 46;
        return [{ slot: 0, lane: 0, x0: 0, x1: this.w, kx: (this.w - kw) / 2, kw, y0, y1, color: colors[0], icon: 'tap' }];
      }
      case 'slash2':
        return [];
      case 'orbit3':
        cols = even(3); lanes = [0, 1, 2]; icons = ['left', 'up', 'right'];
        break;
      case 'drum2':
        cols = even(4); lanes = [1, 0, 0, 1]; icons = ['rim', 'skin', 'skin', 'rim'];
        break;
      case 'line4v': {
        const L = this.lineGeom(mode);
        const centers = [0, 1, 2, 3].map((l) => this.fieldToScreen(mode, 1, L.hitX, L.top + (l + 0.5) * L.laneH)[0]);
        cols = columns(centers); lanes = [0, 1, 2, 3]; icons = ['note', 'note', 'note', 'note'];
        mids = centers; keyW = L.laneH;
        break;
      }
      case 'deck6': {
        const D = this.deckGeom();
        const centers = [0, 1, 2, 3, 4, 5].map((l) => D.cx + ((l + 0.5) / 6 - 0.5) * D.Wn);
        cols = columns(centers); lanes = [0, 1, 2, 3, 4, 5]; icons = lanes.map(() => 'none' as const);
        mids = centers; keyW = D.Wn / 6;
        y0 = D.hy + Math.max(18, this.h * 0.055) / 2 + 10;
        break;
      }
    }
    return cols.map((c, k) => {
      const w = keyW || c.x1 - c.x0;
      const mid = mids ? mids[k] : (c.x0 + c.x1) / 2;
      return { slot: k, lane: lanes[k], ...c, kx: mid - w / 2 + 3, kw: w - 6, y0, y1, color: colors[lanes[k]], icon: icons[k] };
    });
  }

  /** Top edge of the touch pads: about a thumb tall on any screen. */
  private padTop(): number {
    const y1 = this.h - 58;
    return Math.max(y1 - 116, Math.min(this.h * 0.8, y1 - 50));
  }

  /** The pad (column) under a touch at x, or null. */
  padAt(mode: Mode, x: number): TouchPad | null {
    return this.touchPads(mode).find((p) => x >= p.x0 && x < p.x1) ?? null;
  }

  /** One touch key: a thick cap with a lit front edge. Pressing (k = 0..1) pushes it down onto its base. */
  private drawKey(p: TouchPad, a: number, k: number): void {
    const g = this.g;
    const x = p.kx;
    const w = p.kw;
    const lip = Math.min(9, (p.y1 - p.y0) * 0.12);
    const H = p.y1 - p.y0 - lip;
    const y = p.y0 + lip * 0.8 * k;
    const r = Math.min(14, H * 0.28, w * 0.22);
    const cap = (top: number) => this.roundRect(x, top, w, H, r);
    const shade = (top: number, bottom: number) => {
      const gr = g.createLinearGradient(0, y, 0, y + H);
      gr.addColorStop(0, `rgba(8,10,22,${top})`);
      gr.addColorStop(1, `rgba(8,10,22,${bottom})`);
      return gr;
    };
    g.save();
    g.globalAlpha = a;
    // base
    g.fillStyle = p.color;
    cap(p.y0 + lip);
    g.fill();
    g.fillStyle = 'rgba(8,10,22,0.62)';
    g.fill();
    // cap
    g.fillStyle = p.color;
    cap(y);
    g.fill();
    g.fillStyle = shade(lerp(0.55, 0.05, k), lerp(0.84, 0.4, k));
    g.fill();
    // lit front edge, where the notes land
    g.clip();
    g.fillStyle = p.color;
    g.fillRect(x, y, w, 5);
    g.fillStyle = `rgba(255,255,255,${0.25 + 0.6 * k})`;
    g.fillRect(x, y, w, 2);
    g.restore();
    g.globalAlpha = a;
    this.padIcon(p, x + w / 2, y + H / 2 + 2, Math.min(H * 0.26, w * 0.24, 26), k);
    g.globalAlpha = 1;
  }

  private padIcon(p: TouchPad, cx: number, cy: number, r: number, k: number): void {
    const g = this.g;
    const ink = k > 0.3 || p.icon === 'tap' ? '#ffffff' : p.color;
    g.strokeStyle = ink;
    g.fillStyle = ink;
    g.lineCap = 'round';
    g.lineJoin = 'round';
    g.lineWidth = Math.max(3, r * 0.2);
    const ring = (rad: number) => { g.beginPath(); g.arc(cx, cy, rad, 0, Math.PI * 2); };
    switch (p.icon) {
      case 'note':
        ring(r); g.stroke();
        ring(r * 0.36); g.fill();
        break;
      case 'left':
      case 'up':
      case 'right': {
        const [dx, dy] = p.icon === 'left' ? [-1, 0] : p.icon === 'right' ? [1, 0] : [0, -1];
        g.lineWidth = Math.max(4, r * 0.32);
        g.beginPath();
        g.moveTo(cx - dx * r * 0.45 - dy * r * 0.9, cy - dy * r * 0.45 + dx * r * 0.9);
        g.lineTo(cx + dx * r * 0.45, cy + dy * r * 0.45);
        g.lineTo(cx - dx * r * 0.45 + dy * r * 0.9, cy - dy * r * 0.45 - dx * r * 0.9);
        g.stroke();
        break;
      }
      case 'skin': // low drum sound: a filled drum head
      case 'rim': { // high drum sound: only the rim
        const R = r * 1.25;
        ring(R);
        if (p.icon === 'skin') g.fill(); else g.stroke();
        g.fillStyle = p.icon === 'skin' && k <= 0.3 ? '#0a0c18' : p.icon === 'skin' ? p.color : '#ffffff';
        g.font = `800 ${Math.round(R * 1.05)}px ${SANS}`;
        g.textAlign = 'center';
        g.textBaseline = 'middle';
        g.fillText(p.icon === 'skin' ? '둥' : '탁', cx, cy + 1);
        g.textBaseline = 'alphabetic';
        break;
      }
      case 'tap': {
        g.font = `700 16px ${SANS}`;
        const text = '화면 어디든 탭';
        const tw = g.measureText(text).width;
        const left = cx - (r * 2 + 10 + tw) / 2;
        cx = left + r;
        ring(r); g.stroke();
        ring(r * 0.42); g.fill();
        g.fillStyle = '#ffffff';
        g.textAlign = 'left';
        g.textBaseline = 'middle';
        g.fillText(text, left + r * 2 + 10, cy + 1);
        g.textBaseline = 'alphabetic';
        break;
      }
    }
    g.lineCap = 'butt';
    g.lineJoin = 'miter';
  }

  /** Touch pads: keys in the lane colours that sink and light up while touched. */
  private drawTouchPads(mode: Mode, a: number, flickSoon: boolean): void {
    const g = this.g;
    const pads = this.touchPads(mode);
    if (isSlash(mode)) {
      g.globalAlpha = a;
      g.fillStyle = COLORS.text;
      g.font = `700 18px ${SANS}`;
      g.textAlign = 'center';
      this.outlined('손가락으로 화살표 방향대로 그어 베기', this.w / 2, this.h - 70);
      g.globalAlpha = 1;
      return;
    }
    if (mode === 'line4v' || isDeck(mode)) {
      // a solid floor under the lanes, so the track ends at the keys instead of running through them
      g.globalAlpha = a;
      g.fillStyle = '#080a14';
      g.fillRect(0, pads[0].y0 - 5, this.w, this.h - pads[0].y0 + 5);
    }
    if (mode === 'line4v' && this.narrow) {
      // the lanes reach the top corners here: notes come out of the dark below the pause button and combo
      const top = g.createLinearGradient(0, 70, 0, 150);
      top.addColorStop(0, 'rgba(6,8,16,0.94)');
      top.addColorStop(1, 'rgba(6,8,16,0)');
      g.globalAlpha = a;
      g.fillStyle = top;
      g.fillRect(0, 0, this.w, 150);
    }
    for (const p of pads) this.drawKey(p, a, this.glow(p.lane) * (p.icon === 'tap' ? 0.45 : 1));
    if (flickSoon) {
      // an arrow note is on its way: swipe up on the pads
      const colors = laneColors(mode);
      const cy = this.narrow ? 108 : 32; // above the far end of the lanes, so the keys stay visible
      g.globalAlpha = a;
      g.fillStyle = 'rgba(10,12,22,0.95)';
      this.roundRect(this.w / 2 - 150, cy - 20, 300, 40, 20);
      g.fill();
      g.strokeStyle = colors[6];
      g.lineWidth = 2;
      this.roundRect(this.w / 2 - 150, cy - 20, 300, 40, 20);
      g.stroke();
      g.fillStyle = '#ffffff';
      g.font = `700 17px ${SANS}`;
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.fillText('▲ 화살표 노트는 위로 쓸어올리기', this.w / 2, cy);
      g.textBaseline = 'alphabetic';
    }
    g.globalAlpha = 1;
  }

  /**
   * tau: seconds since analysis finished. now: heard song time (negative during count-in).
   * Before REVEAL_END the analysis is drawn on a strip, then the strip morphs into the play field.
   */
  drawStage(info: SongInfo, tau: number, now: number, judge: Judge | null, popups: Popup[], analyser: AnalyserNode | null): void {
    this.clear();
    const an = info.an;
    const m = ease(prog(tau, REVEAL.morph));
    const mode = info.mode;

    const pW = prog(tau, REVEAL.wave);
    const pN = prog(tau, REVEAL.novelty);
    const pB = prog(tau, REVEAL.beats);
    const pT = prog(tau, REVEAL.notes);

    if (mode === 'path1') {
      // the analysis strip is shown until halfway through the morph, then the path fades in
      if (m < 0.5) this.drawOrbitField(info, 0, now, pW, pN, pB, pT);
      else this.drawPathField(info, now, (m - 0.5) * 2, judge);
    } else if (isSlash(mode) || isDeck(mode)) {
      if (m < 0.5) this.drawOrbitField(info, 0, now, pW, pN, pB, pT);
      else if (isSlash(mode)) this.drawSlashField(info, now, (m - 0.5) * 2);
      else this.drawDeckField(info, now, (m - 0.5) * 2);
    } else if (isLineMode(mode)) {
      const g = this.g;
      g.save();
      if (mode === 'line4v') g.transform(...this.fieldXf(m));
      if (analyser && m > 0 && !(mode === 'line4v' && this.touchUI)) this.drawSpectrum(analyser, m, mode);
      this.drawLineField(info, m, now, pW, pN, pB, pT);
      g.restore();
      if (m > 0) this.drawLaneLabels(mode, m);
    } else {
      if (analyser && m > 0) this.drawSpectrum(analyser, m, mode);
      this.drawOrbitField(info, m, now, pW, pN, pB, pT);
    }

    if (this.touchUI && m > 0) this.drawTouchPads(mode, m, mode === 'deck6' && info.notes.some((n) => n.flick && !n.judged && n.t > now && n.t < now + 3));
    if (this.mini) { this.drawPopups(popups, now, mode); return; }
    if (m >= 1 && judge) this.drawPlayHud(info, now, judge, now >= 0);
    this.drawPopups(popups, now, mode);

    // captions
    if (tau < REVEAL.morph[1] + 0.6) {
      const fade = 1 - clamp01((tau - REVEAL.morph[1]) / 0.6);
      if (tau < REVEAL.novelty[0]) this.caption('① 디코드 → 파형', `${an.duration.toFixed(1)}초 · ${an.sampleRate} Hz`, fade);
      else if (tau < REVEAL.beats[0]) this.caption('② 온셋 감지 (spectral flux)', `온셋 ${Math.round(an.onsets.length * pN)}개`, fade);
      else if (tau < REVEAL.notes[0]) this.caption('③ 템포 · 비트 그리드', `${(an.bpm * clamp01(pB * 1.4)).toFixed(1)} BPM · 비트 ${Math.round(an.beats.length * pB)}개`, fade);
      else if (tau < REVEAL.morph[0]) this.caption('④ 노트 배치', `${DIFF_LABEL[info.difficulty]} · ${Math.round(info.notes.length * pT)}개`, fade);
      else this.caption('⑤ 레벨로 변환', this.touchUI ? '' : laneLabels(mode).join('   '), fade);
    }
    this.drawStats(info, tau);

    // count-in
    if (m >= 1 && now < 0) {
      const g = this.g;
      const n = Math.ceil(-now);
      const frac = -now - Math.floor(-now);
      g.globalAlpha = 0.25 + 0.75 * frac;
      g.fillStyle = COLORS.text;
      g.textAlign = 'center';
      g.font = `700 ${Math.round(Math.min(this.w, this.h) * 0.09)}px ${SANS}`;
      const y = mode === 'drum2' || mode === 'path1' || isSlash(mode) || isDeck(mode) ? this.h * 0.2 : mode === 'line4v' ? this.h * 0.4 : this.orbitGeom().cy + Math.min(this.w, this.h) * 0.03;
      g.fillText(String(n), this.w / 2, y);
      g.globalAlpha = 1;
    }
  }

  private drawSpectrum(analyser: AnalyserNode, m: number, mode: Mode): void {
    const g = this.g;
    if (this.freq.length !== analyser.frequencyBinCount) this.freq = new Uint8Array(analyser.frequencyBinCount);
    analyser.getByteFrequencyData(this.freq);
    const bins = 72;
    g.globalAlpha = 0.5 * m;
    if (isLineMode(mode)) {
      const L0 = this.lineGeom(mode);
      const top = L0.top;
      // drum mode: start right of the hit circle, clear of the key labels above it
      const hitX = isDrum(mode) ? L0.hitX + L0.laneH * 0.9 : L0.hitX;
      const bw = ((mode === 'line4v' ? this.h : this.w) - hitX) / bins;
      for (let i = 0; i < bins; i++) {
        const v = this.freq[Math.floor((i / bins) ** 1.6 * this.freq.length * 0.8)] / 255;
        g.fillStyle = LANE4[Math.min(3, Math.floor((i / bins) * 4))];
        g.fillRect(hitX + i * bw, top - 8 - v * this.h * 0.09, bw - 2, v * this.h * 0.09);
      }
    } else {
      const { cx, cy, R } = this.orbitGeom();
      for (let i = 0; i < bins; i++) {
        const v = this.freq[Math.floor((i / bins) ** 1.6 * this.freq.length * 0.8)] / 255;
        for (const side of [1, -1]) {
          const a = -Math.PI / 2 + side * (i / bins) * Math.PI;
          g.strokeStyle = LANE3[Math.min(2, Math.floor((i / bins) * 3))];
          g.lineWidth = 3;
          g.beginPath();
          g.moveTo(cx + Math.cos(a) * R * 1.08, cy + Math.sin(a) * R * 1.08);
          g.lineTo(cx + Math.cos(a) * (R * 1.08 + v * R * 0.45), cy + Math.sin(a) * (R * 1.08 + v * R * 0.45));
          g.stroke();
        }
      }
    }
    g.globalAlpha = 1;
  }

  /** Iterate waveform columns in [t0, t1] with roughly `cols` samples. */
  private waveCols(an: AnalysisResult, t0: number, t1: number, cols: number, fn: (t: number, mn: number, mx: number) => void): void {
    const pts = an.wave.length / 2;
    const perSec = pts / an.duration;
    for (let c = 0; c < cols; c++) {
      const ta = t0 + ((t1 - t0) * c) / cols;
      const tb = t0 + ((t1 - t0) * (c + 1)) / cols;
      const a = Math.max(0, Math.floor(ta * perSec));
      const b = Math.min(pts, Math.max(a + 1, Math.floor(tb * perSec)));
      if (a >= pts || b <= 0) continue;
      let mn = 0;
      let mx = 0;
      for (let i = a; i < b; i++) {
        mn = Math.min(mn, an.wave[2 * i]);
        mx = Math.max(mx, an.wave[2 * i + 1]);
      }
      fn((ta + tb) / 2, mn, mx);
    }
  }

  private noveltyAt(an: AnalysisResult, t: number): number {
    const i = Math.round(t * an.frameRate);
    return i >= 0 && i < an.novelty.length ? an.novelty[i] : 0;
  }

  // --- horizontal timeline (line4) ---

  private drawLineField(info: SongInfo, m: number, now: number, pW: number, pN: number, pB: number, pT: number): void {
    const g = this.g;
    const an = info.an;
    const s = this.strip();
    const L = this.lineGeom(info.mode);
    const len = this.fieldLen(info.mode);
    // the lanes fill a phone screen, so the analysis drawn behind the notes has to step back
    const behind = info.mode === 'line4v' && this.touchUI ? 0.4 : 1;
    const songNow = m < 1 ? -LEAD_IN : now;
    // x(t): strip mapping -> play mapping, interpolated in log scale of px/sec.
    const ppsA = (s.x1 - s.x0) / an.duration;
    const pps = Math.exp(lerp(Math.log(ppsA), Math.log(L.pps), m));
    const originT = lerp(0, songNow, m);
    const originX = lerp(s.x0, L.hitX, m);
    const X = (t: number) => originX + (t - originT) * pps;
    const cy = lerp(s.cy, (L.top + L.bottom) / 2, m);
    const amp = lerp(s.halfH, (L.bottom - L.top) / 2, m);
    const tVis0 = Math.max(0, originT - (originX + 20) / pps);
    const tVis1 = Math.min(an.duration * pW, originT + (len - originX + 20) / pps);

    // lanes
    const colors = laneColors(info.mode);
    const drum = isDrum(info.mode);
    if (m > 0) {
      this.drawTrack(info.mode, L, m);
      for (let l = 0; l < colors.length; l++) {
        // key beam: the pressed lane lights up from the hit line toward incoming notes
        const k = this.glow(l) * m;
        if (k <= 0) continue;
        const y = drum ? L.top : L.top + l * L.laneH;
        const beam = L.pps * APPROACH[info.mode] * 0.55;
        const grd = g.createLinearGradient(L.hitX, 0, L.hitX + beam, 0);
        grd.addColorStop(0, colors[l]);
        grd.addColorStop(1, 'rgba(0,0,0,0)');
        g.fillStyle = grd;
        g.globalAlpha = 0.38 * k;
        g.fillRect(L.hitX - 12, y + 2, beam + 12, L.laneH - 4);
        g.globalAlpha = k;
        if (drum) {
          // low = filled disc, high = ring, like the hit circle
          const cy = L.top + L.laneH / 2;
          const R = L.laneH * 0.36;
          g.fillStyle = '#ffffff';
          g.strokeStyle = '#ffffff';
          g.lineWidth = 6;
          g.beginPath();
          if (l === 0) { g.arc(L.hitX, cy, R * 0.62, 0, Math.PI * 2); g.fill(); }
          else { g.arc(L.hitX, cy, R, 0, Math.PI * 2); g.stroke(); }
        } else {
          g.fillStyle = '#ffffff';
          g.fillRect(L.hitX - 5, y + 3, 10, L.laneH - 6);
        }
      }
      g.globalAlpha = 1;
    }

    // waveform
    if (tVis1 > tVis0) {
      const cols = Math.max(2, Math.floor((X(tVis1) - X(tVis0)) / 2));
      g.fillStyle = COLORS.wave;
      g.globalAlpha = lerp(0.9, 0.35 * behind, m);
      this.waveCols(an, tVis0, tVis1, cols, (t, mn, mx) => {
        const x = X(t);
        g.fillRect(x, cy - mx * amp, 1.6, (mx - mn) * amp + 1);
      });
      g.globalAlpha = 1;
    }

    // novelty curve (fades into the lanes as the morph progresses)
    if (pN > 0) {
      const t1 = Math.min(an.duration * pN, tVis1 / Math.max(pW, 1e-6));
      const base = lerp(s.novBase, L.bottom, m);
      const hN = lerp(s.novH, L.laneH * 0.8, m);
      g.globalAlpha = lerp(1, behind < 1 ? 0 : 0.25, m);
      g.strokeStyle = COLORS.novelty;
      g.lineWidth = 1.4;
      g.beginPath();
      const step = Math.max(1 / an.frameRate, 1 / pps);
      let first = true;
      for (let t = tVis0; t <= Math.min(t1, an.duration); t += step) {
        const x = X(t);
        const y = base - Math.min(1.2, this.noveltyAt(an, t)) * hN;
        if (first) { g.moveTo(x, y); first = false; } else g.lineTo(x, y);
      }
      g.stroke();
      // onset dots
      if (m < 1) {
        g.fillStyle = COLORS.novelty;
        for (const o of an.onsets) {
          if (o.t > an.duration * pN) break;
          g.globalAlpha = (1 - m) * 0.9;
          g.beginPath();
          g.arc(X(o.t), base - Math.min(1.2, o.strength) * hN, 2.2, 0, Math.PI * 2);
          g.fill();
        }
      }
      g.globalAlpha = 1;
    }

    // beat lines
    if (pB > 0) {
      const y0 = lerp(s.cy - s.halfH * 1.3, L.top, m);
      const y1 = lerp(s.novBase, L.bottom, m);
      g.strokeStyle = COLORS.beat;
      for (let i = 0; i < an.beats.length; i++) {
        const b = an.beats[i];
        if (b > an.duration * pB) break;
        const x = X(b);
        if (x < -2 || x > len + 2) continue;
        g.globalAlpha = (i % 4 === 0 ? 0.35 : 0.15) * (m > 0 ? 1 : 1);
        g.lineWidth = i % 4 === 0 ? 1.5 : 1;
        g.beginPath();
        g.moveTo(x, y0);
        g.lineTo(x, y1);
        g.stroke();
      }
      g.globalAlpha = 1;
    }

    // notes
    if (pT > 0) {
      const rowTop = s.cy - s.halfH * 1.5;
      const baseR = lerp(3, Math.min(L.laneH * (drum ? 0.24 : 0.27), 30), m);
      // later notes first, so the next note to hit is drawn on top
      for (let i = info.notes.length - 1; i >= 0; i--) {
        const n = info.notes[i];
        if (n.t > an.duration * pT && m === 0) continue;
        if (noteGone(n)) continue; // hit notes vanish at once
        const x = X(n.t);
        const xe = X(n.end);
        if (xe < -30 || x > len + 30) continue;
        const y = lerp(rowTop - n.lane * 9, this.laneY(info.mode, L, n.lane), m);
        const r = baseR * (n.big ? 1.45 : 1);
        const color = n.kind === 'roll' ? rollColor() : colors[n.lane];
        const dim = n.judged === 'miss' || n.tail === 'broken';
        const held = n.tail === 'holding' || (n.kind === 'roll' && !n.judged && songNow >= n.t);
        // while held the head stays on the hit line and the body shrinks into it
        const hx = held ? Math.max(x, L.hitX) : x;
        if (n.kind !== 'tap' && m > 0) {
          const bh = drum ? r * 1.4 : L.laneH * 0.42;
          g.fillStyle = color;
          g.globalAlpha = (dim ? 0.18 : held ? 0.8 : 0.5) * m;
          this.roundRect(hx, y - bh / 2, Math.max(bh, xe - hx), bh, bh / 2);
          g.fill();
          if (n.kind === 'roll' && held) {
            g.globalAlpha = 1;
            g.fillStyle = COLORS.text;
            g.font = `700 20px ${MONO}`;
            g.textAlign = 'center';
            g.fillText(`연타 ${n.rollHits}`, L.hitX, L.top - 14);
          }
        }
        g.globalAlpha = dim ? 0.25 : 1;
        this.noteGlyph(hx, y, r, color, m, Math.PI, drum ? 0 : L.laneH);
        if (n.big && m > 0) {
          g.strokeStyle = '#ffffff';
          g.lineWidth = 2;
          g.globalAlpha = (dim ? 0.2 : 0.8) * m;
          g.beginPath();
          g.arc(hx, y, r * 1.28, 0, Math.PI * 2);
          g.stroke();
        }
      }
      g.globalAlpha = 1;
    }
  }

  /** Key labels next to the hit line, drawn upright in screen space for both track directions. */
  private drawLaneLabels(mode: Mode, m: number): void {
    if (this.touchUI) return; // the touch pads show the lanes instead
    const g = this.g;
    const L = this.lineGeom(mode);
    const labels = laneLabels(mode);
    g.globalAlpha = m;
    g.fillStyle = COLORS.text;
    g.font = `600 16px ${MONO}`;
    g.textAlign = 'center';
    if (isDrum(mode)) {
      const colors = laneColors(mode);
      g.fillStyle = colors[1];
      g.fillText(`탁 (높은 음) ${labels[1]}`, L.hitX, L.top - 40);
      g.fillStyle = colors[0];
      g.fillText(`둥 (낮은 음) ${labels[0]}`, L.hitX, L.bottom + 28);
      g.globalAlpha = 1;
      return;
    }
    for (let l = 0; l < 4; l++) {
      const [x, y] = this.fieldToScreen(mode, m, L.hitX - (mode === 'line4v' ? 40 : 36), L.top + (l + 0.5) * L.laneH);
      g.fillText(labels[l], x, y + 6);
    }
    g.globalAlpha = 1;
  }

  /**
   * Draws one note in the current skin. `dir` is the direction the note travels (radians),
   * `laneW` the lane width when the note sits in a straight lane (bars span it).
   * Small notes (the analysis strip) are always plain dots.
   */
  private noteGlyph(x: number, y: number, r: number, color: string, glow: number, dir = 0, laneW = 0): void {
    const g = this.g;
    if (glow > 0.2) {
      g.shadowColor = color;
      g.shadowBlur = 14 * glow;
    }
    g.fillStyle = color;
    if (r <= 6 || this.shape === 'orb') {
      g.beginPath();
      g.arc(x, y, r, 0, Math.PI * 2);
      g.fill();
      g.shadowBlur = 0;
      if (r > 6) {
        g.fillStyle = 'rgba(255,255,255,0.85)';
        g.beginPath();
        g.arc(x, y, r * 0.38, 0, Math.PI * 2);
        g.fill();
      }
      return;
    }
    g.save();
    g.translate(x, y);
    g.rotate(dir);
    const white = 'rgba(255,255,255,0.85)';
    switch (this.shape) {
      case 'bar': {
        const len = laneW ? laneW * 0.84 : r * 3.2;
        const th = r * 0.8;
        this.roundRect(-th / 2, -len / 2, th, len, th * 0.35);
        g.fill();
        g.shadowBlur = 0;
        g.fillStyle = white;
        g.fillRect(-th * 0.12, -len / 2 + th * 0.4, th * 0.24, len - th * 0.8);
        break;
      }
      case 'diamond': {
        const R = r * 1.3;
        this.poly([[R, 0], [0, R * 0.8], [-R, 0], [0, -R * 0.8]]);
        g.fill();
        g.shadowBlur = 0;
        g.fillStyle = white;
        this.poly([[R * 0.4, 0], [0, R * 0.32], [-R * 0.4, 0], [0, -R * 0.32]]);
        g.fill();
        break;
      }
      case 'ring': {
        g.strokeStyle = color;
        g.lineWidth = r * 0.36;
        g.beginPath();
        g.arc(0, 0, r * 0.85, 0, Math.PI * 2);
        g.stroke();
        g.shadowBlur = 0;
        g.strokeStyle = white;
        g.lineWidth = Math.max(1, r * 0.08);
        g.beginPath();
        g.arc(0, 0, r * 0.85, 0, Math.PI * 2);
        g.stroke();
        break;
      }
      case 'arrow': {
        // chevron pointing along the direction of travel
        const R = r * 1.25;
        this.poly([[R, 0], [-R * 0.55, R * 0.95], [-R * 0.15, 0], [-R * 0.55, -R * 0.95]]);
        g.fill();
        g.shadowBlur = 0;
        g.fillStyle = white;
        this.poly([[R * 0.55, 0], [-R * 0.05, R * 0.3], [-R * 0.05, -R * 0.3]]);
        g.fill();
        break;
      }
      case 'star': {
        const R = r * 1.35;
        const pts: [number, number][] = [];
        for (let i = 0; i < 10; i++) {
          const a = -Math.PI / 2 + (i * Math.PI) / 5;
          const rr = i % 2 ? R * 0.45 : R;
          pts.push([Math.cos(a) * rr, Math.sin(a) * rr]);
        }
        g.rotate(-dir); // stars stay upright
        this.poly(pts);
        g.fill();
        g.shadowBlur = 0;
        g.fillStyle = white;
        g.beginPath();
        g.arc(0, 0, R * 0.2, 0, Math.PI * 2);
        g.fill();
        break;
      }
    }
    g.restore();
    g.shadowBlur = 0;
  }

  private poly(pts: [number, number][]): void {
    const g = this.g;
    g.beginPath();
    g.moveTo(pts[0][0], pts[0][1]);
    for (let i = 1; i < pts.length; i++) g.lineTo(pts[i][0], pts[i][1]);
    g.closePath();
  }

  private roundRect(x: number, y: number, w: number, h: number, rad: number): void {
    const g = this.g;
    if (w < 0) { x += w; w = -w; }
    if (h < 0) { y += h; h = -h; }
    rad = Math.max(0, Math.min(rad, w / 2, h / 2));
    g.beginPath();
    g.moveTo(x + rad, y);
    g.arcTo(x + w, y, x + w, y + h, rad);
    g.arcTo(x + w, y + h, x, y + h, rad);
    g.arcTo(x, y + h, x, y, rad);
    g.arcTo(x, y, x + w, y, rad);
    g.closePath();
  }

  // --- orbit modes ---

  private drawOrbitField(info: SongInfo, m: number, now: number, pW: number, pN: number, pB: number, pT: number): void {
    const g = this.g;
    const an = info.an;
    const s = this.strip();
    const O = this.orbitGeom();
    const songNow = m < 1 ? -LEAD_IN : now;
    const dur = an.duration;
    const stripX = (t: number) => s.x0 + (t / dur) * (s.x1 - s.x0);
    const ang = (t: number) => -Math.PI / 2 + (t / dur) * Math.PI * 2;
    /** Point for song time t at signed offset d from the base line (strip: vertical, circle: radial). */
    const P = (t: number, d: number, baseStrip: number, baseR: number): [number, number] => {
      const sx = stripX(t);
      const sy = baseStrip - d;
      const a = ang(t);
      const r = baseR + d;
      const ox = O.cx + Math.cos(a) * r;
      const oy = O.cy + Math.sin(a) * r;
      return [lerp(sx, ox, m), lerp(sy, oy, m)];
    };

    // hit ring + lane markers
    if (m > 0) {
      const beatPulse = this.beatPulse(an.beats, now);
      g.globalAlpha = m;
      g.strokeStyle = COLORS.ring;
      g.lineWidth = 2.5 + beatPulse * 3;
      g.beginPath();
      g.arc(O.cx, O.cy, O.R * (1 + beatPulse * 0.015), 0, Math.PI * 2);
      g.stroke();
      // key glow: a sector (3-key) or the whole ring (1-key) lights up while its key is held
      const lanesN = info.mode === 'orbit3' ? 3 : 1;
      for (let l = 0; l < lanesN; l++) {
        const k = this.glow(l) * m;
        if (k <= 0) continue;
        const color = info.mode === 'orbit3' ? LANE3[l] : LANE1[0];
        const a = [Math.PI, -Math.PI / 2, 0][l];
        const grd = g.createRadialGradient(O.cx, O.cy, O.R * 0.98, O.cx, O.cy, O.R * 1.55);
        grd.addColorStop(0, color);
        grd.addColorStop(1, 'rgba(0,0,0,0)');
        g.fillStyle = grd;
        g.globalAlpha = 0.32 * k;
        g.beginPath();
        if (info.mode === 'orbit3') {
          g.arc(O.cx, O.cy, O.R * 1.55, a - 0.3, a + 0.3);
          g.arc(O.cx, O.cy, O.R * 0.98, a + 0.3, a - 0.3, true);
        } else {
          g.arc(O.cx, O.cy, O.R * 1.55, 0, Math.PI * 2);
          g.arc(O.cx, O.cy, O.R * 0.98, 0, Math.PI * 2, true);
        }
        g.fill();
        g.globalAlpha = k;
        g.strokeStyle = '#ffffff';
        g.lineWidth = 4;
        g.beginPath();
        if (info.mode === 'orbit3') g.arc(O.cx, O.cy, O.R, a - 0.24, a + 0.24);
        else g.arc(O.cx, O.cy, O.R, 0, Math.PI * 2);
        g.stroke();
      }
      g.globalAlpha = m;
      if (info.mode === 'orbit3') {
        for (let l = 0; l < 3; l++) {
          const a = [Math.PI, -Math.PI / 2, 0][l];
          g.strokeStyle = LANE3[l];
          g.lineWidth = 7;
          g.beginPath();
          g.arc(O.cx, O.cy, O.R, a - 0.22, a + 0.22);
          g.stroke();
          // guide ray
          g.globalAlpha = 0.12 * m;
          g.lineWidth = 1;
          g.beginPath();
          g.moveTo(O.cx + Math.cos(a) * O.R, O.cy + Math.sin(a) * O.R);
          const sp = this.orbitSpawn(a);
          g.lineTo(O.cx + Math.cos(a) * sp, O.cy + Math.sin(a) * sp);
          g.stroke();
          g.globalAlpha = m;
          g.fillStyle = COLORS.text;
          g.font = `600 14px ${MONO}`;
          g.textAlign = 'center';
          const lx = O.cx + Math.cos(a) * (O.R - 26);
          const ly = O.cy + Math.sin(a) * (O.R - 26) + 5;
          if (!this.touchUI) g.fillText(laneLabels('orbit3')[l], lx, ly);
        }
      }
      g.globalAlpha = 1;
    }

    // waveform: strip -> core circle
    const pts = Math.min(900, Math.floor(this.w * 0.8));
    if (pW > 0) {
      const amp = lerp(s.halfH, O.Rc * 0.28, m);
      g.strokeStyle = COLORS.wave;
      g.lineWidth = lerp(1.6, 1.4, m);
      g.beginPath();
      this.waveCols(an, 0, dur * pW, Math.floor(pts * pW), (t, mn, mx) => {
        const [x1, y1] = P(t, mx * amp, s.cy, O.Rc);
        const [x2, y2] = P(t, mn * amp, s.cy, O.Rc);
        g.moveTo(x1, y1);
        g.lineTo(x2, y2 + 0.5);
      });
      g.stroke();
      // played portion highlight
      if (m >= 1 && now > 0) {
        g.strokeStyle = COLORS.waveHi;
        g.beginPath();
        this.waveCols(an, 0, Math.min(dur, now), Math.max(1, Math.floor(pts * Math.min(1, now / dur))), (t, mn, mx) => {
          const [x1, y1] = P(t, mx * amp, s.cy, O.Rc);
          const [x2, y2] = P(t, mn * amp, s.cy, O.Rc);
          g.moveTo(x1, y1);
          g.lineTo(x2, y2 + 0.5);
        });
        g.stroke();
        const a = ang(Math.min(dur, now));
        g.strokeStyle = COLORS.text;
        g.lineWidth = 2;
        g.beginPath();
        g.moveTo(O.cx + Math.cos(a) * O.Rc * 0.7, O.cy + Math.sin(a) * O.Rc * 0.7);
        g.lineTo(O.cx + Math.cos(a) * O.Rc * 1.3, O.cy + Math.sin(a) * O.Rc * 1.3);
        g.stroke();
      }
    }

    // novelty curve (strip only, fades out while curling)
    if (pN > 0 && m < 1) {
      g.globalAlpha = 1 - m;
      g.strokeStyle = COLORS.novelty;
      g.lineWidth = 1.3;
      g.beginPath();
      const n = Math.floor(an.novelty.length * pN);
      const stepF = Math.max(1, Math.floor(an.novelty.length / (pts * 2)));
      for (let i = 0; i < n; i += stepF) {
        let v = 0;
        for (let k = i; k < Math.min(n, i + stepF); k++) v = Math.max(v, an.novelty[k]);
        const t = i / an.frameRate;
        const [x, y] = P(t, Math.min(1.2, v) * s.novH, s.novBase, O.Rc * 0.62);
        if (i === 0) g.moveTo(x, y); else g.lineTo(x, y);
      }
      g.stroke();
      g.fillStyle = COLORS.novelty;
      for (const o of an.onsets) {
        if (o.t > dur * pN) break;
        const [x, y] = P(o.t, Math.min(1.2, o.strength) * s.novH, s.novBase, O.Rc * 0.62);
        g.beginPath();
        g.arc(x, y, 2, 0, Math.PI * 2);
        g.fill();
      }
      g.globalAlpha = 1;
    }

    // beats: vertical lines on the strip -> ticks around the core
    if (pB > 0) {
      g.strokeStyle = COLORS.beat;
      for (let i = 0; i < an.beats.length; i++) {
        const b = an.beats[i];
        if (b > dur * pB) break;
        const len = lerp(s.novBase - (s.cy - s.halfH * 1.3), O.Rc * (i % 4 === 0 ? 0.16 : 0.08), m);
        const [x1, y1] = P(b, lerp(s.halfH * 1.3, O.Rc * 0.42, m), s.cy, O.Rc);
        const [x2, y2] = P(b, lerp(s.halfH * 1.3, O.Rc * 0.42, m) - len, s.cy, O.Rc);
        g.globalAlpha = i % 4 === 0 ? 0.4 : 0.18;
        g.lineWidth = i % 4 === 0 ? 1.5 : 1;
        g.beginPath();
        g.moveTo(x1, y1);
        g.lineTo(x2, y2);
        g.stroke();
      }
      g.globalAlpha = 1;
    }

    // notes: strip row -> rays converging on the hit ring
    if (pT > 0) {
      const colors = laneColors(info.mode);
      const A = APPROACH[info.mode];
      // During the morph the visible time window shrinks from the whole song to the approach time.
      const win = Math.exp(lerp(Math.log(dur), Math.log(A), m));
      const rowTop = s.cy - s.halfH * 1.5;
      for (const n of info.notes) {
        if (m === 0 && n.t > dur * pT) break;
        if (noteGone(n)) continue; // hit notes vanish at once
        const dt = n.t - songNow;
        if (m > 0 && dt > win * 1.05) continue;
        const holding = n.tail === 'holding' || (n.kind === 'roll' && !n.judged && songNow >= n.t);
        if (dt < -0.25 && !holding) continue;
        if (n.kind !== 'tap' && m >= 1) {
          // body along the note's path from the head (or the ring while held) to the tail
          const t0 = holding ? Math.max(n.t, songNow) : n.t;
          const t1 = Math.min(n.end, songNow + win);
          const size = Math.min(this.w, this.h) * 0.017;
          const color = n.kind === 'roll' ? rollColor() : colors[n.lane];
          if (t1 > t0) {
            g.strokeStyle = color;
            g.lineWidth = size * (n.kind === 'roll' ? 1.8 : 1.3);
            g.lineCap = 'round';
            g.globalAlpha = n.tail === 'broken' || n.judged === 'miss' ? 0.18 : holding ? 0.85 : 0.5;
            if (n.kind === 'roll') g.setLineDash([size * 0.6, size * 0.9]);
            g.beginPath();
            for (let k = 0; k <= 16; k++) {
              const [px, py, out] = this.orbitPoint(info, n, t0 + ((t1 - t0) * k) / 16, songNow, win);
              if (k) g.lineTo(px, py); else g.moveTo(px, py);
              if (out) break; // the rest of the body has not entered the screen yet
            }
            g.stroke();
            g.setLineDash([]);
            g.lineCap = 'butt';
            // release-judged hold: a ring marks the end, where the key must be let go
            if (n.rel && n.end <= songNow + win) {
              const [ex, ey] = this.orbitPoint(info, n, n.end, songNow, win);
              g.globalAlpha = n.tail === 'broken' ? 0.25 : 1;
              g.strokeStyle = '#ffffff';
              g.lineWidth = 2.5;
              g.beginPath();
              g.arc(ex, ey, size * 1.15, 0, Math.PI * 2);
              g.stroke();
            }
          }
          if (holding) {
            const [hx, hy] = this.orbitPoint(info, n, t0, songNow, win);
            g.globalAlpha = 1;
            this.noteGlyph(hx, hy, size, color, 1, 0);
            if (n.kind === 'roll') {
              g.fillStyle = COLORS.text;
              g.font = `700 20px ${MONO}`;
              g.textAlign = 'center';
              g.fillText(`연타 ${n.rollHits}`, O.cx, O.cy - O.R * 1.25);
            }
            continue;
          }
        }
        const a = this.noteAngle(info.mode, n, songNow, an.bpm);
        const spawn = this.orbitSpawn(a);
        const r = O.R + (dt / win) * (spawn - O.R);
        const ox = O.cx + Math.cos(a) * r;
        const oy = O.cy + Math.sin(a) * r;
        const sx = stripX(n.t);
        const sy = rowTop - n.lane * 9;
        const x = lerp(sx, ox, m);
        const y = lerp(sy, oy, m);
        const size = lerp(3, Math.min(this.w, this.h) * 0.017 * (0.75 + 0.25 * Math.min(1, n.t > 0 ? 1 : 1)), m);
        g.globalAlpha = n.judged === 'miss' ? 0.25 : m > 0 ? Math.min(1, (1 - dt / win) * 3) : 1;
        const noteColor = n.kind === 'roll' ? rollColor() : colors[n.lane];
        this.noteGlyph(x, y, size, noteColor, m, a + Math.PI);
        if (n.dbl && m >= 1) {
          // quick double: a small second mark linked to the note
          g.strokeStyle = noteColor;
          g.lineWidth = 2;
          g.beginPath();
          g.arc(x, y, size * 1.6, 0, Math.PI * 2);
          g.stroke();
        }
      }
      g.globalAlpha = 1;
    }
  }

  // --- 리듬 닌자 (cut mode) and 원근 6레인 (6-lane mode): perspective fields ---

  private previews = new Map<Mode, PlayNote[]>();

  /** Made-up notes for the idle preview of the two perspective modes. */
  private previewNotes(mode: Mode): PlayNote[] {
    const hit = this.previews.get(mode);
    if (hit) return hit;
    const notes: PlayNote[] = [];
    const base = (t: number, lane: number): PlayNote => ({
      t, end: t, lane, kind: 'tap', band: 1, big: false, judged: null, errMs: 0, judgedAt: 0, tail: null,
      tailGrade: null, rel: false, dbl: false, rollHits: 0, sec: 0, w: 1, col: lane, cw: 1, row: -1, dir: -1, flick: false,
    });
    let seed = 5;
    const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const dirs = [2, 2];
    for (let t = 1; t < 200; t += 0.45) {
      if (mode === 'slash2') {
        const n = base(t, 0);
        n.col = Math.floor(rnd() * 4);
        n.row = Math.floor(rnd() * 3);
        dirs[0] = [2, 3, 0, 1][dirs[0]];
        n.dir = dirs[0];
        notes.push(n);
      } else {
        const r = rnd();
        const w = r < 0.15 ? 3 : r < 0.35 ? 2 : 1;
        const col = Math.floor(rnd() * (7 - w));
        const n = base(t, col);
        n.w = w;
        n.cw = w;
        if (rnd() < 0.12) { n.kind = 'hold'; n.end = t + 0.9; t += 0.9; }
        else if (rnd() < 0.12) { n.flick = true; n.lane = 6; n.w = 1; }
        notes.push(n);
      }
    }
    this.previews.set(mode, notes);
    return notes;
  }

  /** Idle preview: notes count as hit when they arrive. */
  private drawPerspectivePreview(time: number, mode: Mode): void {
    const notes = this.previewNotes(mode);
    const now = time % 180;
    for (const n of notes) {
      const done = n.t <= now;
      n.judged = done ? 'perfect' : null;
      n.judgedAt = n.t;
      n.tail = n.kind === 'hold' ? (now < n.end && done ? 'holding' : done ? 'ok' : null) : null;
    }
    const src = { notes, mode };
    if (mode === 'slash2') this.drawSlashField(src, now, 1);
    else this.drawDeckField(src, now, 1);
  }

  /** Cut mode geometry: vanishing point, hit grid centre and cell size. */
  private slashGeom() {
    const C = Math.min(this.w * 0.11, this.h * 0.15, 130);
    return { vx: this.w / 2, vy: this.h * 0.36, cx: this.w / 2, cy: this.h * 0.6, C };
  }

  /** Screen spot and size of a cut-mode note when it arrives (for the mouse cut). */
  slashCell(col: number, row: number): { x: number; y: number; size: number } {
    const G = this.slashGeom();
    return { x: G.cx + (col - 1.5) * G.C, y: G.cy + (row - 1) * G.C, size: G.C * 0.78 };
  }

  /** Mouse blade trail (screen points with performance.now() times), drawn in the cut mode. */
  blade: { x: number; y: number; at: number }[] = [];

  private drawBlade(a: number): void {
    const g = this.g;
    const now = performance.now();
    const pts = this.blade.filter((p) => now - p.at < 180);
    if (pts.length < 2) return;
    g.save();
    g.lineCap = 'round';
    g.shadowColor = '#ffffff';
    g.shadowBlur = 12;
    for (let i = 1; i < pts.length; i++) {
      const age = (now - pts[i].at) / 180;
      g.globalAlpha = a * (1 - age);
      g.strokeStyle = '#ffffff';
      g.lineWidth = 2 + 7 * (1 - age) * (i / pts.length);
      g.beginPath();
      g.moveTo(pts[i - 1].x, pts[i - 1].y);
      g.lineTo(pts[i].x, pts[i].y);
      g.stroke();
    }
    g.restore();
  }

  private drawSlashField(src: { notes: PlayNote[]; mode: Mode }, now: number, a: number): void {
    const g = this.g;
    const G = this.slashGeom();
    const A = APPROACH.slash2;
    const K = 7; // how much smaller notes are at the far end
    // colour by direction, so the arrows read at a glance
    const dirColor = (d: number) => (d === DIR_ANY || d < 0 ? LANE4[1] : [LANE4[2], LANE4[3], LANE4[0], LANE4[3]][d]);
    const cell = (col: number, row: number) => ({ x: G.cx + (col - 1.5) * G.C, y: G.cy + (row - 1) * G.C });
    const proj = (p: { x: number; y: number }, s: number) => ({ x: G.vx + (p.x - G.vx) * s, y: G.vy + (p.y - G.vy) * s });

    // tunnel lines toward the vanishing point and the hit grid
    g.globalAlpha = 0.25 * a;
    g.strokeStyle = COLORS.ring;
    g.lineWidth = 1;
    const corners = [cell(-0.5, -0.5), cell(3.5, -0.5)]; // upper corners only, so no line crosses the grid
    for (const c of corners) {
      g.beginPath();
      g.moveTo(c.x, c.y);
      g.lineTo(G.vx + (c.x - G.vx) * 0.12, G.vy + (c.y - G.vy) * 0.12);
      g.stroke();
    }
    g.globalAlpha = 0.4 * a;
    g.strokeStyle = COLORS.ring;
    g.lineWidth = 2;
    const tl = cell(-0.5, -0.5);
    this.roundRect(tl.x + 3, tl.y + 3, G.C * 4 - 6, G.C * 3 - 6, 14);
    g.stroke();

    // targets: where each coming note will arrive. An outline shrinks onto the cell as the note comes
    // in and meets it exactly on time; while a cut counts, the cell lights up.
    const list = src.notes;
    const cutWin = 0.15; // the mouse-cut window (110 ms x 1.35)
    for (const n of list) {
      const dt = n.t - now;
      if (dt > A * 0.75 || dt < -cutWin || n.judged) continue;
      const c = cell(n.col, n.row);
      const base = G.C * 0.78;
      const col = dirColor(n.dir);
      if (Math.abs(dt) <= cutWin) {
        const k = 1 - Math.abs(dt) / cutWin;
        g.globalAlpha = a * (0.25 + 0.45 * k);
        g.fillStyle = col;
        this.roundRect(c.x - base / 2 - 6, c.y - base / 2 - 6, base + 12, base + 12, 14);
        g.fill();
      }
      if (dt >= 0) {
        const q = dt / (A * 0.75); // 1 = far away, 0 = now
        const size = base * (1 + 1.4 * q);
        g.globalAlpha = a * (1 - q) * 0.9;
        g.strokeStyle = col;
        g.lineWidth = 2 + 2 * (1 - q);
        this.roundRect(c.x - size / 2, c.y - size / 2, size, size, 12);
        g.stroke();
      }
    }

    // notes, far to near: dim while far, full brightness when they arrive
    for (let i = list.length - 1; i >= 0; i--) {
      const n = list[i];
      const dt = n.t - now;
      if (dt > A || dt < -0.15) continue; // gone once its cut window has closed
      if (n.judged) continue; // cut (or missed): only the effect is drawn
      const u = Math.max(-0.08, dt / A); // passed notes grow a little more, never past the camera
      const s = 1 / (1 + u * K);
      const p = proj(cell(n.col, n.row), s);
      const size = G.C * 0.78 * s;
      g.globalAlpha = a * Math.min(1, (1 - u) * 3) * (n.judged === 'miss' || dt < -0.15 ? 0.35 : 0.45 + 0.55 * (1 - Math.max(0, u)));
      g.save();
      g.translate(p.x, p.y);
      g.fillStyle = dirColor(n.dir);
      g.shadowColor = dirColor(n.dir);
      g.shadowBlur = 12 * s;
      this.roundRect(-size / 2, -size / 2, size, size, size * 0.18);
      g.fill();
      g.shadowBlur = 0;
      g.fillStyle = 'rgba(6,7,13,0.88)';
      if (n.dir === DIR_ANY || n.dir < 0) {
        g.beginPath();
        g.arc(0, 0, size * 0.16, 0, Math.PI * 2);
        g.fill();
      } else {
        // chevron pointing the way to cut
        g.rotate([-Math.PI / 2, 0, Math.PI / 2, Math.PI][n.dir]);
        g.beginPath();
        g.moveTo(size * 0.32, 0);
        g.lineTo(-size * 0.12, -size * 0.32);
        g.lineTo(-size * 0.12, size * 0.32);
        g.closePath();
        g.fill();
      }
      g.restore();
    }

    // hit effects: a cut line through the note and a ring; a red cross for misses
    for (const n of list) {
      if (!n.judged) continue;
      const age = now - n.judgedAt;
      if (age < 0 || age > 0.4) continue;
      const q = age / 0.4;
      const p = cell(n.col, n.row);
      g.globalAlpha = a * (1 - q);
      if (n.judged === 'miss') {
        g.strokeStyle = COLORS.grade.miss;
        g.lineWidth = 3;
        const r = G.C * 0.25;
        g.beginPath();
        g.moveTo(p.x - r, p.y - r); g.lineTo(p.x + r, p.y + r);
        g.moveTo(p.x + r, p.y - r); g.lineTo(p.x - r, p.y + r);
        g.stroke();
        continue;
      }
      const ang = n.dir >= 0 && n.dir !== DIR_ANY ? [-Math.PI / 2, 0, Math.PI / 2, Math.PI][n.dir] : -Math.PI / 4;
      const L = G.C * (0.5 + 0.4 * q);
      g.strokeStyle = '#ffffff';
      g.lineWidth = 4 * (1 - q) + 1;
      g.lineCap = 'round';
      g.beginPath();
      g.moveTo(p.x - Math.cos(ang) * L, p.y - Math.sin(ang) * L);
      g.lineTo(p.x + Math.cos(ang) * L, p.y + Math.sin(ang) * L);
      g.stroke();
      g.lineCap = 'butt';
      // the two halves fly apart, across the cut
      const nx = -Math.sin(ang);
      const ny = Math.cos(ang);
      const off = G.C * 0.35 * q;
      g.fillStyle = dirColor(n.dir);
      for (const side of [-1, 1]) {
        g.save();
        g.translate(p.x + nx * off * side, p.y + ny * off * side);
        g.rotate(ang);
        g.fillRect(-G.C * 0.3, side < 0 ? -G.C * 0.3 : 0, G.C * 0.6, G.C * 0.3);
        g.restore();
      }
      g.strokeStyle = COLORS.grade[n.judged];
      g.lineWidth = 2;
      g.beginPath();
      g.arc(p.x, p.y, G.C * (0.4 + 0.5 * q), 0, Math.PI * 2);
      g.stroke();
    }
    g.globalAlpha = 1;

    this.drawBlade(a);

    // hint under the grid
    g.fillStyle = COLORS.soft;
    g.font = `600 16px ${SANS}`;
    g.textAlign = 'center';
    g.globalAlpha = a;
    if (!this.touchUI) this.outlined('마우스 버튼을 누른 채, 노트가 도착할 때 화살표 방향으로 그어 베세요', G.cx, cell(0, 2.5).y + 24);
    g.globalAlpha = 1;
  }

  /**
   * 6-lane geometry: a tall track that is widest at the hit bar near the bottom and runs to a point
   * near the top of the screen.
   */
  private deckGeom() {
    const Wn = Math.min(this.w * 0.86, 1200);
    // touch: always leave room for the pads under the hit line (phone on its side)
    const hy = this.touchUI ? Math.min(this.h * 0.8, this.h - 116 - Math.max(18, this.h * 0.055) / 2) : this.h * 0.8;
    return { cx: this.w / 2, hy, vy: this.h * 0.02, Wn };
  }

  private drawDeckField(src: { notes: PlayNote[]; mode: Mode }, now: number, a: number): void {
    const g = this.g;
    const D = this.deckGeom();
    const A = APPROACH.deck6;
    const K = 3.2;
    const sOf = (u: number) => 1 / (1 + Math.max(-0.12, u) * K);
    const yOf = (s: number) => D.vy + (D.hy - D.vy) * s;
    const xOf = (f: number, s: number) => D.cx + (f / 6 - 0.5) * D.Wn * s;
    const quad = (f0: number, f1: number, s0: number, s1: number) => {
      g.beginPath();
      g.moveTo(xOf(f0, s0), yOf(s0));
      g.lineTo(xOf(f1, s0), yOf(s0));
      g.lineTo(xOf(f1, s1), yOf(s1));
      g.lineTo(xOf(f0, s1), yOf(s1));
      g.closePath();
    };
    const sFar = sOf(1);
    const sBelow = 1.12; // the track runs a little past the hit bar
    const accent = LANE4[3];
    const accent2 = LANE4[2];

    // track: dark glass with a soft glow toward the bottom
    g.globalAlpha = a;
    const bg = g.createLinearGradient(0, yOf(sFar), 0, yOf(sBelow));
    bg.addColorStop(0, 'rgba(255,255,255,0.01)');
    bg.addColorStop(1, 'rgba(255,255,255,0.07)');
    g.fillStyle = bg;
    quad(0, 6, sBelow, sFar);
    g.fill();
    // lane lines (thin) and the two outer edges (bright)
    for (let l = 0; l <= 6; l++) {
      const edge = l === 0 || l === 6;
      g.strokeStyle = edge ? 'rgba(255,255,255,0.75)' : 'rgba(223,230,255,0.16)';
      g.lineWidth = edge ? 2 : 1;
      g.beginPath();
      g.moveTo(xOf(l, sBelow), yOf(sBelow));
      g.lineTo(xOf(l, sFar), yOf(sFar));
      g.stroke();
    }
    // pressed lanes: a column of light from the hit bar up the lane
    for (let l = 0; l < 6; l++) {
      const k = this.glow(l);
      if (k <= 0) continue;
      const grd = g.createLinearGradient(0, yOf(1), 0, yOf(0.45));
      grd.addColorStop(0, accent2);
      grd.addColorStop(1, 'rgba(0,0,0,0)');
      g.fillStyle = grd;
      g.globalAlpha = 0.4 * k * a;
      quad(l, l + 1, 1, 0.45);
      g.fill();
    }
    // hit bar: a rounded frame across the track, glowing; brighter while the flick key is held
    const kf = this.glow(6);
    const barH = Math.max(18, this.h * 0.055);
    const x0 = xOf(0, 1) - 8;
    const x1 = xOf(6, 1) + 8;
    const yb = yOf(1);
    g.globalAlpha = a;
    g.fillStyle = 'rgba(6,7,13,0.72)';
    this.roundRect(x0, yb - barH / 2, x1 - x0, barH, 10);
    g.fill();
    const edge = g.createLinearGradient(x0, 0, x1, 0);
    edge.addColorStop(0, accent);
    edge.addColorStop(0.5, '#ffffff');
    edge.addColorStop(1, accent2);
    g.strokeStyle = edge;
    g.lineWidth = 3 + kf * 3;
    g.shadowColor = kf > 0 ? accent : accent2;
    g.shadowBlur = 16 + kf * 14;
    this.roundRect(x0, yb - barH / 2, x1 - x0, barH, 10);
    g.stroke();
    g.shadowBlur = 0;
    g.strokeStyle = 'rgba(223,230,255,0.25)';
    g.lineWidth = 1;
    for (let l = 1; l < 6; l++) {
      g.beginPath();
      g.moveTo(xOf(l, 1), yb - barH / 2 + 3);
      g.lineTo(xOf(l, 1), yb + barH / 2 - 3);
      g.stroke();
    }

    // notes, far to near: light bars with bright ends
    const tint = (n: PlayNote) => (n.flick ? accent : n.kind === 'hold' ? LANE4[0] : n.cw >= 2 ? LANE4[1] : accent2);
    const list = src.notes;
    for (let i = list.length - 1; i >= 0; i--) {
      const n = list[i];
      const dt = n.t - now;
      if (dt > A) continue;
      const holding = n.tail === 'holding';
      const gone = n.kind === 'hold' ? n.tail === 'ok' : n.judged !== null && n.judged !== 'miss';
      if (gone) continue;
      if (dt < -0.25 && !holding) continue;
      const u0 = Math.max(holding ? 0 : -0.12, dt / A);
      const s0 = sOf(u0);
      const f0 = n.col + 0.08;
      const f1 = n.col + n.cw - 0.08;
      const dim = n.judged === 'miss' || n.tail === 'broken';
      const col = tint(n);
      if (n.kind === 'hold') {
        const s1 = sOf(Math.min(1, (n.end - now) / A));
        if (s1 < s0) {
          const body = g.createLinearGradient(0, yOf(s0), 0, yOf(s1));
          body.addColorStop(0, col);
          body.addColorStop(1, 'rgba(0,0,0,0)');
          g.globalAlpha = a * (dim ? 0.2 : holding ? 0.65 : 0.42);
          g.fillStyle = body;
          quad(f0 + 0.15, f1 - 0.15, s0, s1);
          g.fill();
        }
      }
      const th = Math.max(4, barH * 0.42 * s0); // bar thickness on screen
      const y = yOf(s0);
      const xa = xOf(f0, s0);
      const xb = xOf(f1, s0);
      g.globalAlpha = a * Math.min(1, (1 - u0) * 3) * (dim ? 0.3 : 1);
      g.shadowColor = col;
      g.shadowBlur = 14 * s0;
      g.fillStyle = '#f4f6ff';
      this.roundRect(xa, y - th / 2, xb - xa, th, th / 2);
      g.fill();
      g.shadowBlur = 0;
      g.fillStyle = col;
      this.roundRect(xa + th * 0.4, y - th * 0.22, xb - xa - th * 0.8, th * 0.44, th * 0.22);
      g.fill();
      // wide notes: one segment per key; segments already pressed light up
      if (n.w > 1 && !n.flick) {
        for (let l = 1; l < n.cw; l++) {
          const xs = xOf(n.col + l, s0);
          g.fillStyle = 'rgba(6,7,13,0.85)';
          g.fillRect(xs - 2, y - th / 2, 4, th);
        }
        for (const pl of n.pressed ?? []) {
          g.fillStyle = 'rgba(255,255,255,0.9)';
          g.fillRect(xOf(pl + 0.1, s0), y - th * 0.3, xOf(pl + 0.9, s0) - xOf(pl + 0.1, s0), th * 0.6);
        }
      }
      // bright end caps
      g.fillStyle = '#ffffff';
      for (const x of [xa + th * 0.5, xb - th * 0.5]) {
        g.beginPath();
        g.arc(x, y, th * 0.42, 0, Math.PI * 2);
        g.fill();
      }
      if (n.flick) {
        // arrow standing on the note: hit with the flick key
        const mx = (xa + xb) / 2;
        const r = Math.max(6, 30 * s0);
        g.fillStyle = accent;
        g.beginPath();
        g.moveTo(mx, y - th / 2 - r * 1.6);
        g.lineTo(mx - r, y - th / 2 - r * 0.3);
        g.lineTo(mx + r, y - th / 2 - r * 0.3);
        g.closePath();
        g.fill();
      }
    }

    // hit effects: a beam of light up the lane, a flash on the bar and sparkles
    for (const n of list) {
      if (!n.judged) continue;
      const age = now - n.judgedAt;
      if (age < 0 || age > 0.45) continue;
      const q = age / 0.45;
      const mx = xOf(n.col + n.cw / 2, 1);
      const wpx = (D.Wn / 6) * n.cw;
      if (n.judged === 'miss') {
        g.globalAlpha = a * (1 - q) * 0.6;
        g.fillStyle = COLORS.grade.miss;
        g.fillRect(mx - wpx / 2, yb - barH / 2, wpx, barH);
        continue;
      }
      const beam = g.createLinearGradient(0, yb, 0, yb - this.h * 0.45);
      beam.addColorStop(0, COLORS.grade[n.judged]);
      beam.addColorStop(1, 'rgba(0,0,0,0)');
      g.globalAlpha = a * (1 - q) * 0.55;
      g.fillStyle = beam;
      g.fillRect(mx - wpx * (0.5 - 0.15 * q), yb - this.h * 0.45, wpx * (1 - 0.3 * q), this.h * 0.45);
      g.globalAlpha = a * (1 - q);
      g.fillStyle = '#ffffff';
      this.roundRect(mx - wpx / 2, yb - barH / 2, wpx, barH, 8);
      g.globalAlpha = a * (1 - q) * 0.5;
      g.fill();
      // sparkles: small four-point stars flying up and out (fixed per note)
      g.globalAlpha = a * (1 - q);
      g.fillStyle = '#ffffff';
      let seed = Math.floor(n.t * 1000) + 7;
      const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
      for (let p = 0; p < 9; p++) {
        const ang = -Math.PI / 2 + (rnd() - 0.5) * 2.4;
        const dist = (40 + rnd() * 110) * q;
        const sx = mx + (rnd() - 0.5) * wpx + Math.cos(ang) * dist;
        const sy = yb + Math.sin(ang) * dist;
        const r = (3 + rnd() * 5) * (1 - q * 0.6);
        g.beginPath();
        g.moveTo(sx, sy - r); g.lineTo(sx + r * 0.3, sy - r * 0.3); g.lineTo(sx + r, sy);
        g.lineTo(sx + r * 0.3, sy + r * 0.3); g.lineTo(sx, sy + r); g.lineTo(sx - r * 0.3, sy + r * 0.3);
        g.lineTo(sx - r, sy); g.lineTo(sx - r * 0.3, sy - r * 0.3);
        g.closePath();
        g.fill();
      }
    }
    g.globalAlpha = 1;

    // key labels under the bar (the touch pads take their place on a touch screen)
    if (this.touchUI) { g.globalAlpha = 1; return; }
    const labels = laneLabels('deck6');
    g.globalAlpha = a;
    g.fillStyle = COLORS.text;
    g.font = `700 17px ${MONO}`;
    g.textAlign = 'center';
    for (let l = 0; l < 6; l++) g.fillText(labels[l], xOf(l + 0.5, 1), yb + barH / 2 + 20);
    g.fillStyle = accent;
    g.fillText(`▲ ${labels[6]}`, D.cx, yb + barH / 2 + 40);
    g.globalAlpha = 1;
  }

  // --- path mode (박자 징검다리) ---

  private pathCache: { key: PlayNote[]; data: PathData } | null = null;
  private preview: PathSource | null = null;

  private pathOf(src: PathSource): PathData {
    if (this.pathCache?.key === src.notes) return this.pathCache.data;
    const data = buildPath(src.notes, src.an.beats ?? [], src.an.bpm);
    this.pathCache = { key: src.notes, data };
    return data;
  }

  /** Practice pattern for the idle preview (120 BPM): straights, 8ths, 16ths, triplets, a rest. */
  private previewPath(): PathSource {
    if (this.preview) return this.preview;
    // sections take turns: mixed, dense 16ths, sparse
    const pats = [
      [1, 1, 0.5, 0.5, 1, 0.5, 0.5, 0.5, 0.5, 1, 2 / 3, 2 / 3, 2 / 3, 1, 0.5, 1],
      [0.25, 0.25, 0.5, 0.25, 0.25, 0.25, 0.25, 0.5, 0.25, 0.25, 0.5, 0.25, 0.25, 0.25, 0.25, 0.5],
      [2, 1.5, 2, 2, 1.5, 2.5, 2, 2],
    ];
    const notes: PlayNote[] = [];
    let t = 1;
    for (let sec = 0; t < 130; sec++) {
      for (const gp of pats[sec % 3]) {
        t += gp * 0.5;
        notes.push({ t, end: t, lane: 0, kind: 'tap', band: 1, big: false, judged: null, errMs: 0, judgedAt: 0, tail: null, tailGrade: null, rel: false, dbl: false, rollHits: 0, sec, w: 1, col: 0, cw: 1, row: -1, dir: -1, flick: false });
      }
    }
    this.preview = { notes, an: { bpm: 120 } };
    return this.preview;
  }

  private drawPathField(src: PathSource, now: number, a: number, judge: Judge | null = null): void {
    const g = this.g;
    const P = this.pathOf(src);
    if (!P.steps.length || a <= 0) return;
    void judge;
    // current step: the last one that started
    let k = 0;
    let lo = 0;
    let hi = P.steps.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (P.steps[mid].t0 <= now) { k = mid; lo = mid + 1; } else hi = mid - 1;
    }
    const st = P.steps[k];
    const prog = Math.min(1, (now - st.t0) / Math.max(1e-3, st.t1 - st.t0));
    // before the first note the marker keeps circling the start tile at half a turn per beat
    const theta = now < st.t0 ? st.m0 + Math.sign(st.sweep || 1) * Math.PI * P.speed0 * ((now - st.t0) / P.beat) : st.m0 + st.sweep * prog;
    const pivot = P.tiles[st.pivot];
    // camera: glides from the pivot toward the next tile
    const nextTile = P.tiles[Math.min(P.tiles.length - 1, st.pivot + 1)];
    const ease = st.mid ? 0 : prog * prog * (3 - 2 * prog);
    const cam = { x: pivot.x + (nextTile.x - pivot.x) * ease * 0.9, y: pivot.y + (nextTile.y - pivot.y) * ease * 0.9 };
    // tile spacing follows the scroll speed setting
    const D = Math.min(this.w, this.h) * 0.075 * Math.sqrt(Math.max(0.5, Math.min(4, BASE_APPROACH.path1 / APPROACH.path1)));
    const cx = this.w / 2;
    const cy = this.h * 0.58;
    const S = (p: { x: number; y: number }): [number, number] => [cx + (p.x - cam.x) * D, cy + (p.y - cam.y) * D];
    const inView = ([x, y]: [number, number]) => x > -60 && x < this.w + 60 && y > -60 && y < this.h + 60;
    const first = Math.max(0, st.pivot - TILES_BEHIND);
    const last = Math.min(P.tiles.length - 1, st.pivot + TILES_AHEAD);
    /** Tiles far ahead fade in; passed tiles fade out over the next few steps and are then gone. */
    const fade = (i: number) => {
      if (i < st.pivot) return Math.max(0, 1 - (st.pivot - i - 1 + (st.mid ? 0 : prog)) / TILES_BEHIND) * 0.7;
      return Math.max(0.15, Math.min(1, 1 - (i - st.pivot - TILES_AHEAD * 0.55) / (TILES_AHEAD * 0.5)));
    };
    const noteDone = (idx: number) => idx >= 0 && src.notes[idx].judged !== null;

    // tiles: each is a thick bent piece from the midpoint with the previous tile, through its centre, to
    // the midpoint with the next, so neighbours join and the corner shape shows the timing (no lines).
    // One speed everywhere, so the shape alone shows the rhythm. Colour only marks the song's sections.
    const tileW = D * 0.36;
    const tileColor = (t: { sec: number }) => LANE4[t.sec % 4];
    const mid = (u: { x: number; y: number }, v: { x: number; y: number }) => ({ x: (u.x + v.x) / 2, y: (u.y + v.y) / 2 });
    const toward = (u: { x: number; y: number }, v: { x: number; y: number }, d: number) => {
      const l = Math.hypot(v.x - u.x, v.y - u.y) || 1;
      return { x: u.x + ((v.x - u.x) / l) * d, y: u.y + ((v.y - u.y) / l) * d };
    };
    g.lineJoin = 'miter';
    g.miterLimit = 3;
    g.lineCap = 'butt';
    for (let i = last; i >= first; i--) {
      const tile = P.tiles[i];
      const pos = tile;
      const c = S(pos);
      if (!inView(c)) continue;
      const prev = P.tiles[i - 1];
      const next = P.tiles[i + 1];
      // ends: halfway to the neighbours (or half a tile straight on at the start and end), with a thin gap
      let A = prev ? mid(prev, pos) : { x: pos.x - (next ? next.x - pos.x : 1) / 2, y: pos.y - (next ? next.y - pos.y : 0) / 2 };
      let B = next ? mid(pos, next) : { x: pos.x + (pos.x - (prev?.x ?? pos.x - 1)) / 2, y: pos.y + (pos.y - (prev?.y ?? pos.y)) / 2 };
      A = toward(A, pos, 0.05);
      B = toward(B, pos, 0.05);
      const n = tile.note >= 0 ? src.notes[tile.note] : null;
      const isNext = i === st.pivot + 1 && !st.mid;
      const done = n && noteDone(tile.note) && n.judged !== 'miss';
      const al = a * fade(i) * (n?.judged === 'miss' ? 0.3 : done ? 0.3 : 1);
      const [ax, ay] = S(A);
      const [bx, by] = S(B);
      const shape = () => { g.beginPath(); g.moveTo(ax, ay); g.lineTo(c[0], c[1]); g.lineTo(bx, by); };
      // outline, then the fill
      g.globalAlpha = al;
      g.strokeStyle = isNext ? '#ffffff' : 'rgba(6,7,13,0.9)';
      g.lineWidth = tileW + (isNext ? 6 : 3);
      shape();
      g.stroke();
      g.strokeStyle = done ? COLORS.dim : tileColor(tile);
      g.lineWidth = tileW;
      if (isNext) { g.shadowColor = tileColor(tile); g.shadowBlur = 14; }
      shape();
      g.stroke();
      g.shadowBlur = 0;
      // long rest: one ring per extra full turn the marker makes around this tile before moving on
      for (let r = 0; r < (next?.loops ?? 0); r++) {
        g.strokeStyle = tileColor(next!);
        g.lineWidth = 2;
        g.beginPath();
        g.arc(c[0], c[1], tileW * (0.75 + 0.22 * r), 0, Math.PI * 2);
        g.stroke();
      }
    }
    g.lineJoin = 'round';
    g.globalAlpha = 1;
    const tileR = tileW * 0.5;

    // reversal marks, on the tile where the circling direction changes
    for (let j = Math.max(0, k - 4); j < P.steps.length; j++) {
      const s = P.steps[j];
      if (s.pivot > last) break;
      if (s.pivot < first || !s.reverse) continue;
      const [ix, iy] = S(P.tiles[s.pivot]);
      if (!inView([ix, iy])) continue;
      g.globalAlpha = a * fade(s.pivot) * (s.pivot < st.pivot ? 0.35 : 1);
      g.strokeStyle = 'rgba(6,7,13,0.9)';
      g.fillStyle = 'rgba(6,7,13,0.9)';
      this.reverseIcon(ix, iy, tileW * 0.38, Math.sign(s.sweep) || 1);
    }
    g.globalAlpha = 1;

    // hit effects: a burst on the tile (or spin mark) just played, in the judgement's colour
    for (let j = Math.max(0, k - 8); j <= Math.min(P.steps.length - 1, k + 1); j++) {
      const nt = src.notes[j];
      if (!nt?.judged) continue;
      const age = now - nt.judgedAt;
      if (age < 0 || age > 0.45) continue;
      const s = P.steps[j];
      const at = s.mid
        ? { x: P.tiles[s.pivot].x + Math.cos(s.m0 + s.sweep), y: P.tiles[s.pivot].y + Math.sin(s.m0 + s.sweep) }
        : P.tiles[s.tile];
      const [hx, hy] = S(at);
      const q = age / 0.45;
      const col = COLORS.grade[nt.judged];
      g.save();
      if (nt.judged === 'miss') {
        g.globalAlpha = a * (1 - q) * 0.8;
        g.strokeStyle = col;
        g.lineWidth = 3;
        g.beginPath();
        g.arc(hx, hy, tileW * (0.5 + 0.4 * q), 0, Math.PI * 2);
        g.stroke();
      } else {
        // quick flash on the tile
        if (age < 0.12) {
          g.globalAlpha = a * (1 - age / 0.12) * 0.9;
          g.fillStyle = '#ffffff';
          g.beginPath();
          g.arc(hx, hy, tileW * 0.55, 0, Math.PI * 2);
          g.fill();
        }
        // expanding ring
        g.globalAlpha = a * (1 - q);
        g.strokeStyle = col;
        g.lineWidth = 3 * (1 - q) + 1;
        g.beginPath();
        g.arc(hx, hy, tileW * (0.5 + 1.3 * q), 0, Math.PI * 2);
        g.stroke();
        // sparks
        g.lineWidth = 2;
        g.lineCap = 'round';
        const sparks = nt.judged === 'perfect' ? 10 : 6;
        for (let p = 0; p < sparks; p++) {
          const ang = (p / sparks) * Math.PI * 2 + j * 0.7;
          const r0 = tileW * (0.6 + 1.1 * q);
          const r1 = r0 + tileW * 0.35 * (1 - q);
          g.beginPath();
          g.moveTo(hx + Math.cos(ang) * r0, hy + Math.sin(ang) * r0);
          g.lineTo(hx + Math.cos(ang) * r1, hy + Math.sin(ang) * r1);
          g.stroke();
        }
      }
      g.restore();
    }

    // spin marks on the orbit of their tile: hit when the marker passes them
    for (let j = Math.max(0, k - 2); j < Math.min(P.steps.length, k + 24); j++) {
      const s = P.steps[j];
      if (!s.mid || s.pivot < first || s.pivot > last) continue;
      const nIdx = src.notes.length ? j : -1;
      if (nIdx >= 0 && noteDone(nIdx) && src.notes[nIdx].judged !== 'miss') continue;
      const ang = s.m0 + s.sweep;
      const [qx, qy] = S(P.tiles[s.pivot]);
      const mx = qx + Math.cos(ang) * D;
      const my = qy + Math.sin(ang) * D;
      g.globalAlpha = a * fade(s.pivot) * (nIdx >= 0 && src.notes[nIdx].judged === 'miss' ? 0.3 : 1);
      g.fillStyle = LANE4[src.notes[nIdx]?.sec % 4] ?? COLORS.text;
      g.save();
      g.translate(mx, my);
      g.rotate(ang + Math.sign(s.sweep) * Math.PI / 2);
      g.beginPath();
      g.moveTo(tileR * 0.9, 0);
      g.lineTo(-tileR * 0.6, tileR * 0.7);
      g.lineTo(-tileR * 0.6, -tileR * 0.7);
      g.closePath();
      g.fill();
      g.restore();
    }

    // orbit of the marker around the pivot, and a short trail
    const [px, py] = S(pivot);
    g.globalAlpha = 0.18 * a;
    g.strokeStyle = COLORS.ring;
    g.lineWidth = 1.5;
    g.beginPath();
    g.arc(px, py, D, 0, Math.PI * 2);
    g.stroke();
    const markColor = LANE1[0];
    const dirSign = Math.sign(st.sweep || 1);
    g.globalAlpha = 0.6 * a;
    g.strokeStyle = markColor;
    g.lineWidth = tileR * 0.7;
    g.lineCap = 'round';
    g.beginPath();
    if (dirSign > 0) g.arc(px, py, D, theta - 0.7, theta);
    else g.arc(px, py, D, theta, theta + 0.7);
    g.stroke();
    g.lineCap = 'butt';
    // the resting marker on the pivot, and the circling one in the chosen note skin
    g.globalAlpha = a;
    this.noteGlyph(px, py, tileR * 0.8, COLORS.ring, 0.6, 0);
    this.noteGlyph(px + Math.cos(theta) * D, py + Math.sin(theta) * D, tileR * 1.05, markColor, 1, theta + dirSign * Math.PI / 2);
    g.globalAlpha = 1;
  }

  /** Circular arrow: from this tile on the marker circles the way the arrow points (dir +1 = clockwise on screen). */
  private reverseIcon(x: number, y: number, r: number, dir: number): void {
    const g = this.g;
    const a0 = -Math.PI / 2;
    const a1 = a0 + dir * Math.PI * 1.45;
    g.lineWidth = Math.max(2, r * 0.22);
    g.lineCap = 'round';
    g.beginPath();
    g.arc(x, y, r * 0.75, a0, a1, dir < 0);
    g.stroke();
    // arrow head at the end, along the direction of travel
    const hx = x + Math.cos(a1) * r * 0.75;
    const hy = y + Math.sin(a1) * r * 0.75;
    const tang = a1 + dir * Math.PI / 2;
    g.beginPath();
    g.moveTo(hx + Math.cos(tang) * r * 0.42, hy + Math.sin(tang) * r * 0.42);
    g.lineTo(hx + Math.cos(tang + 2.4) * r * 0.32, hy + Math.sin(tang + 2.4) * r * 0.32);
    g.lineTo(hx + Math.cos(tang - 2.4) * r * 0.32, hy + Math.sin(tang - 2.4) * r * 0.32);
    g.closePath();
    g.fill();
    g.lineCap = 'butt';
  }

  /** Position of song time tt on the path of a note in `lane` (orbit modes, play layout). */
  private orbitPoint(info: SongInfo, n: PlayNote, tt: number, now: number, win: number): [number, number, boolean] {
    const O = this.orbitGeom();
    const a = this.noteAngle(info.mode, { ...n, t: tt }, now, info.an.bpm);
    const spawn = this.orbitSpawn(a);
    const raw = O.R + ((tt - now) / win) * (spawn - O.R);
    const r = Math.min(spawn, raw);
    return [O.cx + Math.cos(a) * r, O.cy + Math.sin(a) * r, raw > spawn];
  }

  private beatPulse(beats: number[], now: number): number {
    let lo = 0;
    let hi = beats.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (beats[mid] <= now) lo = mid + 1;
      else hi = mid;
    }
    if (lo === 0) return 0;
    return Math.exp(-(now - beats[lo - 1]) * 9);
  }

  // ---------- play HUD ----------

  private drawPlayHud(info: SongInfo, now: number, judge: Judge, showCombo: boolean): void {
    const g = this.g;
    const sum = judge.summary();
    // combo + accuracy
    if (!showCombo) {
      // count-in digit is drawn in this spot
    } else if (isDeck(info.mode) && this.w * 0.1 > Math.min(96, this.h * 0.12) * 0.95) {
      // big combo number at the right of the track, where three digits fit
      const x = this.w * 0.9;
      const y = this.h * 0.42;
      g.textAlign = 'center';
      g.fillStyle = LANE4[2];
      g.font = `700 16px ${SANS}`;
      g.fillText('COMBO', x, y - Math.min(70, this.h * 0.09));
      g.fillStyle = COLORS.text;
      g.shadowColor = LANE4[3];
      g.shadowBlur = 18;
      g.font = `800 ${Math.round(Math.min(96, this.h * 0.12))}px ${SANS}`;
      g.fillText(`${judge.combo}`, x, y);
      g.shadowBlur = 0;
      g.fillStyle = COLORS.soft;
      g.font = `600 17px ${SANS}`;
      this.outlined(`정확도 ${(sum.accuracy * 100).toFixed(1)}%`, x, y + 30);
    } else if (isLineMode(info.mode) || info.mode === 'path1' || isSlash(info.mode) || isDeck(info.mode)) {
      g.textAlign = 'right';
      g.fillStyle = COLORS.text;
      g.font = `800 50px ${MONO}`;
      this.outlined(`${judge.combo}`, this.w - 20, 54);
      const cw = g.measureText(`${judge.combo}`).width;
      g.fillStyle = COLORS.soft;
      g.font = `600 17px ${SANS}`;
      this.outlined('콤보', this.w - 28 - cw, 54);
      this.outlined(`정확도 ${(sum.accuracy * 100).toFixed(1)}%`, this.w - 20, 80);
    } else {
      const O = this.orbitGeom();
      g.textAlign = 'center';
      g.fillStyle = COLORS.text;
      g.font = `800 ${Math.round(Math.max(36, O.Rc * 0.5))}px ${MONO}`;
      this.outlined(`${judge.combo}`, O.cx, O.cy + O.Rc * 0.12);
      g.fillStyle = COLORS.soft;
      g.font = `600 ${Math.round(Math.max(14, O.Rc * 0.16))}px ${SANS}`;
      this.outlined(`${(sum.accuracy * 100).toFixed(1)}%`, O.cx, O.cy + O.Rc * 0.12 + Math.max(20, O.Rc * 0.26));
    }

    // timing meter: last 24 hits on a -good..+good axis
    const mw = Math.min(420, this.w - 32); // wide enough for its three labels on a phone
    const mx = this.w / 2 - mw / 2;
    const my = this.h - 44;
    const W = WINDOWS_MS.good;
    const X = (ms: number) => mx + ((ms + W) / (2 * W)) * mw;
    g.fillStyle = 'rgba(255,255,255,0.12)';
    g.fillRect(mx, my - 8, mw, 16);
    g.fillStyle = 'rgba(127,200,255,0.2)';
    g.fillRect(X(-WINDOWS_MS.great), my - 8, X(WINDOWS_MS.great) - X(-WINDOWS_MS.great), 16);
    g.fillStyle = 'rgba(127,247,212,0.26)';
    g.fillRect(X(-WINDOWS_MS.perfect), my - 8, X(WINDOWS_MS.perfect) - X(-WINDOWS_MS.perfect), 16);
    g.fillStyle = COLORS.text;
    g.fillRect(X(0) - 1, my - 12, 2, 24);
    const recent = judge.hits.filter((h) => h.grade !== 'miss').slice(-24);
    recent.forEach((h, i) => {
      g.globalAlpha = 0.25 + (0.75 * (i + 1)) / recent.length;
      g.fillStyle = COLORS.grade[h.grade];
      g.fillRect(X(Math.max(-W, Math.min(W, h.errMs))) - 1.5, my - 9, 3, 18);
    });
    g.globalAlpha = 1;
    g.font = `600 14px ${SANS}`;
    g.fillStyle = COLORS.soft;
    g.textAlign = 'left';
    this.outlined('빠름', mx, my + 26);
    g.textAlign = 'right';
    this.outlined('늦음', mx + mw, my + 26);
    if (recent.length) {
      const avg = recent.reduce((a, h) => a + h.errMs, 0) / recent.length;
      g.textAlign = 'center';
      g.fillStyle = COLORS.text;
      g.font = `700 14px ${SANS}`;
      this.outlined(`최근 평균 ${avg >= 0 ? '+' : ''}${avg.toFixed(1)}ms`, this.w / 2, my + 26);
    }
    // progress
    const p = Math.max(0, Math.min(1, now / info.an.duration));
    g.fillStyle = 'rgba(255,255,255,0.08)';
    g.fillRect(0, this.h - 3, this.w, 3);
    g.fillStyle = COLORS.novelty;
    g.fillRect(0, this.h - 3, this.w * p, 3);
  }

  popupPos(info: SongInfo, ev: HitEvent): [number, number] {
    if (info.mode === 'path1') return [this.w / 2, this.h * 0.3];
    if (isSlash(info.mode)) {
      // clear of the incoming notes: on a phone there is room under the grid
      const G = this.slashGeom();
      return [this.w / 2, this.narrow ? G.cy + G.C * 1.5 + 60 : G.cy - G.C * 1.9];
    }
    if (isDeck(info.mode)) return [this.w / 2, this.deckGeom().hy - this.h * 0.2];
    if (isLineMode(info.mode)) {
      const L = this.lineGeom(info.mode);
      if (isDrum(info.mode)) return [L.hitX + L.laneH * 0.6, L.top - 96];
      return this.fieldToScreen(info.mode, 1, L.hitX + 60, L.top + (ev.note.lane + 0.5) * L.laneH);
    }
    // under the ring, not on the spot where the next note arrives
    const O = this.orbitGeom();
    if (this.flat) return [O.cx + O.R + 60, O.cy - O.R * 0.8];
    return [O.cx, Math.min(O.cy + O.R + 52, this.touchUI ? this.padTop() - 26 : this.h - 84)];
  }

  makePopup(info: SongInfo, ev: HitEvent): Popup {
    const [x, y] = this.popupPos(info, ev);
    if (ev.note.wrongDir && !ev.kind) return { text: 'MISS', sub: '방향이 달라요', color: COLORS.grade.miss, x, y, born: ev.at };
    if (ev.kind === 'tail') {
      if (ev.note.rel) {
        const sub = ev.grade === 'miss' ? (ev.errMs < 0 ? '일찍 뗌' : '늦게 뗌') : `떼기 ${ev.errMs >= 0 ? '+' : ''}${ev.errMs.toFixed(0)}ms`;
        return { text: GRADE_LABEL[ev.grade], sub, color: COLORS.grade[ev.grade], x, y, born: ev.at };
      }
      return { text: ev.grade === 'miss' ? 'MISS' : 'HOLD', sub: ev.grade === 'miss' ? '일찍 뗌' : '', color: COLORS.grade[ev.grade], x, y, born: ev.at };
    }
    if (ev.kind === 'rollEnd') return { text: ev.grade === 'miss' ? 'MISS' : `연타 ${ev.note.rollHits}`, sub: '', color: COLORS.grade[ev.grade], x, y, born: ev.at };
    const sub = ev.grade === 'miss' ? '' : `${ev.errMs >= 0 ? '+' : ''}${ev.errMs.toFixed(0)}ms`;
    return { text: GRADE_LABEL[ev.grade], sub, color: COLORS.grade[ev.grade], x, y, born: ev.at };
  }

  private drawPopups(popups: Popup[], now: number, mode: Mode): void {
    const g = this.g;
    // smaller where the words lie over the lanes
    const size = mode === 'line4v' ? (this.narrow ? 18 : 20) : isDeck(mode) ? 22 : 26;
    for (let i = 0; i < popups.length; i++) {
      const p = popups[i];
      const age = now - p.born;
      if (age < 0 || age > 0.6) continue;
      // only the newest result of a spot is shown, so words never pile up
      if (popups.some((q, j) => j > i && Math.abs(q.x - p.x) < 50 && Math.abs(q.y - p.y) < 20)) continue;
      g.globalAlpha = Math.min(1, (0.6 - age) / 0.3);
      g.textAlign = 'center';
      g.fillStyle = p.color;
      g.font = `800 ${size}px ${SANS}`;
      this.outlined(p.text, p.x, p.y - age * 30);
      if (p.sub) {
        g.font = `700 ${size > 20 ? 15 : 13}px ${MONO}`;
        this.outlined(p.sub, p.x, p.y - age * 30 + size * 0.8);
      }
    }
    g.globalAlpha = 1;
  }

  // ---------- results ----------

  drawResults(info: SongInfo, judge: Judge, time: number): void {
    this.clear();
    const g = this.g;
    const s = judge.summary();
    const cx = this.w / 2;
    const top = this.h * 0.12;
    g.textAlign = 'center';
    g.fillStyle = COLORS.dim;
    g.font = `14px ${SANS}`;
    const partial = s.judged < s.total ? ` · 중단 (${s.judged}/${s.total} 노트까지)` : '';
    g.fillText(`${info.fileName} · ${MODE_LABEL[info.mode]} · ${DIFF_LABEL[info.difficulty]} · ${info.an.bpm.toFixed(1)} BPM${partial}`, cx, top);
    g.fillStyle = COLORS.text;
    g.font = `700 ${Math.round(Math.min(this.w, this.h) * 0.08)}px ${MONO}`;
    g.fillText(`${(s.accuracy * 100).toFixed(2)}%`, cx, top + Math.min(this.w, this.h) * 0.1);

    // counts
    const grades: Grade[] = ['perfect', 'great', 'good', 'miss'];
    const cw = Math.min(150, this.w * 0.18);
    const cy = top + Math.min(this.w, this.h) * 0.17;
    grades.forEach((gr, i) => {
      const x = cx + (i - 1.5) * cw;
      g.fillStyle = COLORS.grade[gr];
      g.font = `700 13px ${SANS}`;
      g.fillText(GRADE_LABEL[gr], x, cy);
      g.fillStyle = COLORS.text;
      g.font = `600 24px ${MONO}`;
      g.fillText(String(s.counts[gr]), x, cy + 28);
    });

    // histogram of timing errors
    const hw = Math.min(760, this.w * 0.82);
    const hh = this.h * 0.3;
    const hx = cx - hw / 2;
    const hy = cy + 60 + hh;
    const W = WINDOWS_MS.good;
    const binMs = 5;
    const nb = Math.round((2 * W) / binMs);
    const bins = new Array(nb).fill(0);
    for (const e of s.errs) bins[Math.max(0, Math.min(nb - 1, Math.floor((e + W) / binMs)))]++;
    const mx = Math.max(1, ...bins);
    const reveal = clamp01(time / 0.8);
    const X = (ms: number) => hx + ((ms + W) / (2 * W)) * hw;
    g.fillStyle = 'rgba(127,247,212,0.07)';
    g.fillRect(X(-WINDOWS_MS.perfect), hy - hh, X(WINDOWS_MS.perfect) - X(-WINDOWS_MS.perfect), hh);
    g.fillStyle = 'rgba(127,200,255,0.05)';
    g.fillRect(X(-WINDOWS_MS.great), hy - hh, X(-WINDOWS_MS.perfect) - X(-WINDOWS_MS.great), hh);
    g.fillRect(X(WINDOWS_MS.perfect), hy - hh, X(WINDOWS_MS.great) - X(WINDOWS_MS.perfect), hh);
    for (let i = 0; i < nb; i++) {
      const ms = -W + (i + 0.5) * binMs;
      const v = (bins[i] / mx) * hh * reveal;
      g.fillStyle = COLORS.grade[Math.abs(ms) <= WINDOWS_MS.perfect ? 'perfect' : Math.abs(ms) <= WINDOWS_MS.great ? 'great' : 'good'];
      g.fillRect(X(-W + i * binMs) + 1, hy - v, hw / nb - 2, v);
    }
    g.strokeStyle = 'rgba(255,255,255,0.3)';
    g.beginPath();
    g.moveTo(hx, hy + 0.5);
    g.lineTo(hx + hw, hy + 0.5);
    g.stroke();
    g.strokeStyle = COLORS.text;
    g.setLineDash([4, 4]);
    g.beginPath();
    g.moveTo(X(s.mean), hy - hh - 8);
    g.lineTo(X(s.mean), hy);
    g.stroke();
    g.setLineDash([]);
    g.font = `11px ${MONO}`;
    g.fillStyle = COLORS.dim;
    for (const ms of [-W, -WINDOWS_MS.great, -WINDOWS_MS.perfect, 0, WINDOWS_MS.perfect, WINDOWS_MS.great, W]) {
      g.textAlign = 'center';
      g.fillText(`${ms > 0 ? '+' : ''}${ms}`, X(ms), hy + 16);
    }
    g.fillText('타이밍 오차 (ms) · 왼쪽 = 빠름, 오른쪽 = 늦음 · 점선 = 평균', cx, hy + 34);
    g.fillStyle = COLORS.text;
    g.font = `15px ${MONO}`;
    g.fillText(
      `평균 ${s.mean >= 0 ? '+' : ''}${s.mean.toFixed(1)}ms · 중앙값 ${s.median >= 0 ? '+' : ''}${s.median.toFixed(1)}ms · 표준편차 ${s.std.toFixed(1)}ms · 최대 콤보 ${s.maxCombo}/${s.total}`,
      cx,
      hy + 62,
    );
  }

  // ---------- calibration ----------

  drawCalibration(now: number, clicks: number[], taps: (number | null)[], done: boolean, offsetMs: number | null, practice: number): void {
    this.clear();
    const g = this.g;
    const cx = this.w / 2;
    // one falling lane, same look as the vertical 4-key track
    const laneW = Math.min(110, this.w * 0.12);
    const top = this.h * 0.24;
    const hitY = this.h * 0.64;
    const A = BASE_APPROACH.line4v;
    const below = Math.min(90, this.h * 0.11); // missed notes keep falling this far past the line
    g.fillStyle = 'rgba(255,255,255,0.045)';
    g.fillRect(cx - laneW / 2, top, laneW, hitY - top + below);
    const fadeTop = g.createLinearGradient(0, top, 0, top + 60);
    fadeTop.addColorStop(0, COLORS.bg);
    fadeTop.addColorStop(1, 'rgba(6,7,13,0)');
    const k = this.glow(0);
    if (k > 0) {
      const grd = g.createLinearGradient(0, hitY, 0, hitY - (hitY - top) * 0.55);
      grd.addColorStop(0, LANE1[0]);
      grd.addColorStop(1, 'rgba(0,0,0,0)');
      g.fillStyle = grd;
      g.globalAlpha = 0.35 * k;
      g.fillRect(cx - laneW / 2, top, laneW, hitY - top + 10);
      g.globalAlpha = 1;
    }
    // the hit line reacts only to the player's own key presses, never to the clicks
    g.fillStyle = k > 0 ? '#ffffff' : COLORS.ring;
    g.globalAlpha = 0.55 + 0.45 * k;
    g.fillRect(cx - laneW / 2 - 6 - k * 4, hitY - 2, laneW + 12 + k * 8, 4);
    g.globalAlpha = 1;
    const speed = (hitY - top) / A;
    for (let i = 0; i < clicks.length; i++) {
      if (taps[i] !== null) continue; // only a tap removes a note, as in play
      const dt = clicks[i] - now;
      if (dt > A) continue;
      const y = hitY - dt * speed;
      if (y > hitY + below) continue;
      // past the tap window (150 ms) the note is missed: it dims and falls on past the line
      g.globalAlpha = dt < -0.15 ? 0.3 * (1 - (y - hitY) / below) : 1;
      this.noteGlyph(cx, y, laneW * 0.26, i < practice ? '#8189a6' : LANE1[0], 1, Math.PI / 2, laneW);
    }
    g.globalAlpha = 1;
    g.fillStyle = fadeTop;
    g.fillRect(cx - laneW / 2, top, laneW, 60);

    g.textAlign = 'center';
    g.fillStyle = COLORS.text;
    g.font = `600 22px ${SANS}`;
    g.fillText(done ? '보정 완료' : '노트가 선에 닿고 딸깍 소리가 날 때 Space를 누르세요', cx, this.h * 0.12);
    g.fillStyle = COLORS.dim;
    g.font = `14px ${SANS}`;
    g.fillText(`리듬이 일정하지 않으니 노트와 소리를 보고 들으며 누릅니다. 회색 노트 ${practice}개는 연습입니다. 지금 모드의 키도 됩니다.`, cx, this.h * 0.12 + 26);

    // errors axis
    const W = 150;
    const aw = Math.min(600, this.w * 0.7);
    const ax = cx - aw / 2;
    const ay = this.h * 0.78;
    const X = (ms: number) => ax + ((ms + W) / (2 * W)) * aw;
    g.fillStyle = 'rgba(255,255,255,0.08)';
    g.fillRect(ax, ay - 10, aw, 20);
    g.fillStyle = COLORS.text;
    g.fillRect(X(0) - 1, ay - 14, 2, 28);
    taps.forEach((e, i) => {
      if (e === null) return;
      g.fillStyle = i < practice ? COLORS.dim : COLORS.novelty;
      g.fillRect(X(Math.max(-W, Math.min(W, e))) - 1.5, ay - 9, 3, 18);
    });
    g.font = `11px ${MONO}`;
    g.fillStyle = COLORS.dim;
    g.textAlign = 'left';
    g.fillText(`-${W}ms 빠름`, ax, ay + 26);
    g.textAlign = 'right';
    g.fillText(`늦음 +${W}ms`, ax + aw, ay + 26);
    g.textAlign = 'center';
    g.fillStyle = COLORS.text;
    g.font = `600 18px ${MONO}`;
    const counted = taps.slice(practice).filter((x) => x !== null).length;
    g.fillText(
      offsetMs === null ? (done ? '누른 횟수가 모자라 측정하지 못했습니다' : `${counted} / ${clicks.length - practice}`) : `측정 오프셋 ${offsetMs >= 0 ? '+' : ''}${offsetMs.toFixed(0)}ms`,
      cx, ay + 56,
    );
  }
}

export { MODE_LANES };

/** What the path mode needs from a song (the idle preview passes a made-up one). */
interface PathSource { notes: PlayNote[]; an: { bpm: number; beats?: number[] } }

/** Hit notes disappear; holds stay while held, rolls until they end. */
function noteGone(n: PlayNote): boolean {
  if (n.kind === 'hold') return n.tail === 'ok';
  if (n.kind === 'roll') return n.judged !== null;
  return n.judged !== null && n.judged !== 'miss';
}
