import type { AnalysisResult } from '../analysis/index';
import type { Difficulty } from '../analysis/chart';
import { laneLabels } from './keys';
import { GRADE_LABEL, isLineMode, MODE_LABEL, MODE_LANES, WINDOWS_MS, type Grade, type HitEvent, type Judge, type Mode, type PlayNote } from './judge';

export const COLORS = {
  bg: '#06070d',
  wave: '#56648f',
  waveHi: '#8fa2d8',
  novelty: '#6ff0c4',
  beat: '#ffffff',
  text: '#e8ecf8',
  dim: '#8189a6',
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
  return isLineMode(mode) ? LANE4 : mode === 'orbit3' ? LANE3 : LANE1;
}

export const DIFF_LABEL: Record<Difficulty, string> = { easy: '쉬움', normal: '보통', hard: '어려움' };

/** Reveal timeline (seconds after analysis finished). */
export const REVEAL = { wave: [0, 1.1], novelty: [0.9, 2.1], beats: [1.9, 2.9], notes: [2.8, 3.7], morph: [3.8, 5.2] } as const;
export const REVEAL_END = REVEAL.morph[1];
/** Time between the end of the morph and song time 0 (count-in). */
export const LEAD_IN = 2.0;
export const APPROACH = { orbit3: 1.35, orbit1: 1.35, line4: 1.7, line4v: 1.5 } as Record<Mode, number>;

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

export class Scene {
  readonly canvas: HTMLCanvasElement;
  readonly g: CanvasRenderingContext2D;
  w = 0;
  h = 0;
  private freq = new Uint8Array(256);
  shape: NoteShape = 'orb';
  /** Key press state per lane for the lane glow: held now, and when it was last released (s). */
  private held = [false, false, false, false];
  private releasedAt = [-1e9, -1e9, -1e9, -1e9];

  press(lane: number): void {
    if (lane >= 0 && lane < 4) this.held[lane] = true;
  }

  release(lane: number): void {
    if (lane >= 0 && lane < 4 && this.held[lane]) {
      this.held[lane] = false;
      this.releasedAt[lane] = performance.now() / 1000;
    }
  }

  releaseAll(): void {
    for (let l = 0; l < 4; l++) this.release(l);
  }

  /** 1 while the lane's key is held, fading to 0 over 0.15 s after release. */
  private glow(lane: number): number {
    if (this.held[lane]) return 1;
    return Math.max(0, 1 - (performance.now() / 1000 - this.releasedAt[lane]) / 0.15);
  }

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.g = canvas.getContext('2d')!;
    this.resize();
    window.addEventListener('resize', () => this.resize());
  }

  resize(): void {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    this.w = window.innerWidth;
    this.h = window.innerHeight;
    this.canvas.width = Math.round(this.w * dpr);
    this.canvas.height = Math.round(this.h * dpr);
    this.g.setTransform(dpr, 0, 0, dpr, 0, 0);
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
    const cy = this.h * 0.54;
    const R = Math.min(this.w, this.h) * 0.24;
    return { cx, cy, R, Rc: R * 0.56 };
  }

  /**
   * Track geometry in "field" coordinates: x is time (notes move toward hitX), y spans the 4 lanes.
   * The horizontal mode draws the field as is. The vertical mode draws the same field rotated
   * by -90 degrees (see fieldXf), so field x runs up the screen and notes fall onto a hit line near the bottom.
   */
  private lineGeom(mode: Mode = 'line4') {
    if (mode === 'line4v') {
      const hitX = this.h * 0.17;
      const laneH = Math.min(this.w * 0.085, this.h * 0.12, 100);
      const c = this.h / 2;
      return { hitX, top: c - 2 * laneH, bottom: c + 2 * laneH, laneH, pps: (this.h - hitX) / APPROACH.line4v };
    }
    const hitX = this.w * 0.16;
    const top = this.h * 0.3;
    const bottom = this.h * 0.8;
    const laneH = (bottom - top) / 4;
    return { hitX, top, bottom, laneH, pps: (this.w - hitX) / APPROACH.line4 };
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
    const { cx, cy, R } = this.orbitGeom();
    const line = isLineMode(mode);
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
    g.fillText(dragging ? '놓으면 분석을 시작합니다' : '음악 파일을 끌어다 놓으세요', cx, cy - 4);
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

    if (isLineMode(mode)) {
      const L = this.lineGeom(mode);
      const A = APPROACH[mode];
      g.save();
      if (mode === 'line4v') g.transform(...this.fieldXf(1));
      for (let l = 0; l < 4; l++) {
        const y = L.top + l * L.laneH;
        g.fillStyle = l % 2 ? 'rgba(255,255,255,0.025)' : 'rgba(255,255,255,0.05)';
        g.fillRect(0, y, this.w, L.laneH);
        g.fillStyle = colors[l];
        g.fillRect(L.hitX - 3, y + 4, 6, L.laneH - 8);
      }
      const r = Math.min(L.laneH * 0.27, 30);
      for (let k = last - Math.ceil(A / EVERY) - 2; k <= last + Math.ceil(A / EVERY); k++) {
        const dt = k * EVERY - time; // time until this note reaches the hit line
        const lane = laneOf(k);
        const y = L.top + (lane + 0.5) * L.laneH;
        if (dt > A) continue;
        if (dt >= 0) {
          g.globalAlpha = Math.min(1, (1 - dt / A) * 4);
          this.noteGlyph(L.hitX + dt * L.pps, y, r, colors[lane], 1, Math.PI, L.laneH);
        } else if (dt > -0.3) {
          const q = -dt / 0.3;
          g.globalAlpha = 1 - q;
          g.fillStyle = colors[lane];
          g.fillRect(L.hitX - 5, y - L.laneH / 2 + 3, 10 + q * 30, L.laneH - 6);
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
      const a = clamp01((tau - at) / 0.3);
      if (a <= 0) continue;
      g.globalAlpha = a;
      g.fillStyle = COLORS.dim;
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
    g.font = `600 ${Math.round(Math.min(this.w, this.h) * 0.032)}px ${SANS}`;
    g.fillText(text, this.w / 2, this.h * 0.16);
    g.fillStyle = COLORS.dim;
    g.font = `${Math.round(Math.min(this.w, this.h) * 0.019)}px ${MONO}`;
    g.fillText(sub, this.w / 2, this.h * 0.16 + Math.min(this.w, this.h) * 0.04);
    g.globalAlpha = 1;
  }

  // ---------- reveal + play (one continuous scene) ----------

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

    if (isLineMode(mode)) {
      const g = this.g;
      g.save();
      if (mode === 'line4v') g.transform(...this.fieldXf(m));
      if (analyser && m > 0) this.drawSpectrum(analyser, m, mode);
      this.drawLineField(info, m, now, pW, pN, pB, pT);
      g.restore();
      if (m > 0) this.drawLaneLabels(mode, m);
    } else {
      if (analyser && m > 0) this.drawSpectrum(analyser, m, mode);
      this.drawOrbitField(info, m, now, pW, pN, pB, pT);
    }

    if (m >= 1 && judge) this.drawPlayHud(info, now, judge, now >= 0);
    this.drawPopups(popups, now);

    // captions
    if (tau < REVEAL.morph[1] + 0.6) {
      const fade = 1 - clamp01((tau - REVEAL.morph[1]) / 0.6);
      if (tau < REVEAL.novelty[0]) this.caption('① 디코드 → 파형', `${an.duration.toFixed(1)}초 · ${an.sampleRate} Hz`, fade);
      else if (tau < REVEAL.beats[0]) this.caption('② 온셋 감지 (spectral flux)', `온셋 ${Math.round(an.onsets.length * pN)}개`, fade);
      else if (tau < REVEAL.notes[0]) this.caption('③ 템포 · 비트 그리드', `${(an.bpm * clamp01(pB * 1.4)).toFixed(1)} BPM · 비트 ${Math.round(an.beats.length * pB)}개`, fade);
      else if (tau < REVEAL.morph[0]) this.caption('④ 노트 배치', `${DIFF_LABEL[info.difficulty]} · ${Math.round(info.notes.length * pT)}개`, fade);
      else this.caption('⑤ 레벨로 변환', `${laneLabels(mode).join('   ')}`, fade);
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
      const y = mode === 'line4' ? this.h * 0.2 : mode === 'line4v' ? this.h * 0.4 : this.orbitGeom().cy + Math.min(this.w, this.h) * 0.03;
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
      const { hitX, top } = this.lineGeom(mode);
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
    const tVis1 = Math.min(an.duration * pW, originT + (this.w - originX + 20) / pps);

    // lanes
    if (m > 0) {
      for (let l = 0; l < 4; l++) {
        const y = L.top + l * L.laneH;
        g.globalAlpha = 0.6 * m;
        g.fillStyle = l % 2 ? 'rgba(255,255,255,0.025)' : 'rgba(255,255,255,0.05)';
        g.fillRect(0, y, this.w, L.laneH);
        g.fillStyle = LANE4[l];
        g.globalAlpha = m;
        g.fillRect(L.hitX - 3, y + 4, 6, L.laneH - 8);
        // key beam: the pressed lane lights up from the hit line toward incoming notes
        const k = this.glow(l) * m;
        if (k > 0) {
          const len = L.pps * APPROACH[info.mode] * 0.55;
          const grd = g.createLinearGradient(L.hitX, 0, L.hitX + len, 0);
          grd.addColorStop(0, LANE4[l]);
          grd.addColorStop(1, 'rgba(0,0,0,0)');
          g.fillStyle = grd;
          g.globalAlpha = 0.38 * k;
          g.fillRect(L.hitX - 12, y + 2, len + 12, L.laneH - 4);
          g.globalAlpha = k;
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
      g.globalAlpha = lerp(0.9, 0.35, m);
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
      g.globalAlpha = lerp(1, 0.25, m);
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
        if (x < -2 || x > this.w + 2) continue;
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
      for (const n of info.notes) {
        if (n.t > an.duration * pT && m === 0) break;
        const x = X(n.t);
        if (x < -30 || x > this.w + 30) continue;
        if (n.judged && n.judged !== 'miss') continue; // hit notes vanish at once
        const yStrip = rowTop - n.lane * 9;
        const yLane = L.top + (n.lane + 0.5) * L.laneH;
        const y = lerp(yStrip, yLane, m);
        const r = lerp(3, Math.min(L.laneH * 0.27, 30), m);
        g.globalAlpha = n.judged === 'miss' ? 0.25 : 1;
        this.noteGlyph(x, y, r, LANE4[n.lane], m, Math.PI, L.laneH);
      }
      g.globalAlpha = 1;
    }
  }

  /** Key labels next to the hit line, drawn upright in screen space for both track directions. */
  private drawLaneLabels(mode: Mode, m: number): void {
    const g = this.g;
    const L = this.lineGeom(mode);
    const labels = laneLabels(mode);
    g.globalAlpha = m;
    g.fillStyle = COLORS.text;
    g.font = `600 16px ${MONO}`;
    g.textAlign = 'center';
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
          g.fillText(laneLabels('orbit3')[l], lx, ly);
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
        if (n.judged && n.judged !== 'miss') continue; // hit notes vanish at once
        const dt = n.t - songNow;
        if (m > 0 && dt > win * 1.05) continue;
        if (dt < -0.25) continue;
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
        this.noteGlyph(x, y, size, colors[n.lane], m, a + Math.PI);
      }
      g.globalAlpha = 1;
    }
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
    } else if (isLineMode(info.mode)) {
      g.textAlign = 'right';
      g.fillStyle = COLORS.text;
      g.font = `700 34px ${MONO}`;
      g.fillText(`${judge.combo}`, this.w - 28, 54);
      g.fillStyle = COLORS.dim;
      g.font = `13px ${SANS}`;
      g.fillText(`콤보 · 정확도 ${(sum.accuracy * 100).toFixed(1)}%`, this.w - 28, 74);
    } else {
      const O = this.orbitGeom();
      g.textAlign = 'center';
      g.fillStyle = COLORS.text;
      g.font = `700 ${Math.round(O.Rc * 0.42)}px ${MONO}`;
      g.fillText(`${judge.combo}`, O.cx, O.cy + O.Rc * 0.12);
      g.fillStyle = COLORS.dim;
      g.font = `${Math.round(O.Rc * 0.13)}px ${SANS}`;
      g.fillText(`콤보 · ${(sum.accuracy * 100).toFixed(1)}%`, O.cx, O.cy + O.Rc * 0.36);
    }

    // timing meter: last 24 hits on a -good..+good axis
    const mw = Math.min(420, this.w * 0.5);
    const mx = this.w / 2 - mw / 2;
    const my = this.h - 44;
    const W = WINDOWS_MS.good;
    const X = (ms: number) => mx + ((ms + W) / (2 * W)) * mw;
    g.fillStyle = 'rgba(255,255,255,0.06)';
    g.fillRect(mx, my - 8, mw, 16);
    g.fillStyle = 'rgba(127,200,255,0.12)';
    g.fillRect(X(-WINDOWS_MS.great), my - 8, X(WINDOWS_MS.great) - X(-WINDOWS_MS.great), 16);
    g.fillStyle = 'rgba(127,247,212,0.16)';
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
    g.font = `11px ${MONO}`;
    g.fillStyle = COLORS.dim;
    g.textAlign = 'left';
    g.fillText(`-${W}ms 빠름`, mx, my + 24);
    g.textAlign = 'right';
    g.fillText(`늦음 +${W}ms`, mx + mw, my + 24);
    if (recent.length) {
      const avg = recent.reduce((a, h) => a + h.errMs, 0) / recent.length;
      g.textAlign = 'center';
      g.fillStyle = COLORS.text;
      g.fillText(`최근 평균 ${avg >= 0 ? '+' : ''}${avg.toFixed(1)}ms`, this.w / 2, my + 24);
    }
    // progress
    const p = Math.max(0, Math.min(1, now / info.an.duration));
    g.fillStyle = 'rgba(255,255,255,0.08)';
    g.fillRect(0, this.h - 3, this.w, 3);
    g.fillStyle = COLORS.novelty;
    g.fillRect(0, this.h - 3, this.w * p, 3);
  }

  popupPos(info: SongInfo, ev: HitEvent): [number, number] {
    if (isLineMode(info.mode)) {
      const L = this.lineGeom(info.mode);
      return this.fieldToScreen(info.mode, 1, L.hitX + 60, L.top + (ev.note.lane + 0.5) * L.laneH);
    }
    const O = this.orbitGeom();
    const a = this.noteAngle(info.mode, ev.note, ev.note.t, info.an.bpm);
    return [O.cx + Math.cos(a) * O.R * 1.25, O.cy + Math.sin(a) * O.R * 1.25];
  }

  makePopup(info: SongInfo, ev: HitEvent): Popup {
    const [x, y] = this.popupPos(info, ev);
    const sub = ev.grade === 'miss' ? '' : `${ev.errMs >= 0 ? '+' : ''}${ev.errMs.toFixed(0)}ms`;
    return { text: GRADE_LABEL[ev.grade], sub, color: COLORS.grade[ev.grade], x, y, born: ev.at };
  }

  private drawPopups(popups: Popup[], now: number): void {
    const g = this.g;
    for (const p of popups) {
      const age = now - p.born;
      if (age < 0 || age > 0.6) continue;
      g.globalAlpha = 1 - age / 0.6;
      g.textAlign = 'center';
      g.fillStyle = p.color;
      g.font = `700 18px ${SANS}`;
      g.fillText(p.text, p.x, p.y - age * 30);
      if (p.sub) {
        g.font = `13px ${MONO}`;
        g.fillText(p.sub, p.x, p.y - age * 30 + 17);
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
    const A = APPROACH.line4v;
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
