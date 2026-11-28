import { DEFAULT_KEYS, MODE_LANES, SLOT_DIR, SLOT_LANE, type Mode } from './judge';

/**
 * Key bindings per mode, stored in localStorage. Each key slot holds one or more KeyboardEvent.code values;
 * SLOT_LANE maps slots to judged lanes (the drum mode has two slots per lane).
 */

const PREFIX = 'beatmapper.keys.';
/** Keys that keep their own meaning and cannot be bound to a lane. */
export const RESERVED_CODES = new Set(['Escape', 'Tab', 'F5', 'F11', 'F12']);
const cache = new Map<Mode, string[][]>();

function valid(mode: Mode, v: unknown): v is string[][] {
  return (
    Array.isArray(v) &&
    v.length === SLOT_LANE[mode].length &&
    v.every((l) => Array.isArray(l) && l.length > 0 && l.every((c) => typeof c === 'string' && !RESERVED_CODES.has(c)))
  );
}

export function getBindings(mode: Mode): string[][] {
  const hit = cache.get(mode);
  if (hit) return hit;
  let b = DEFAULT_KEYS[mode].map((l) => [...l]);
  try {
    const raw = localStorage.getItem(PREFIX + mode);
    if (raw) {
      const v = JSON.parse(raw) as unknown;
      if (valid(mode, v)) b = v;
    }
  } catch { /* storage unavailable or bad data: use defaults */ }
  cache.set(mode, b);
  return b;
}

function save(mode: Mode, b: string[][]): void {
  cache.set(mode, b);
  try { localStorage.setItem(PREFIX + mode, JSON.stringify(b)); } catch { /* storage unavailable */ }
}

/**
 * Binds `code` as the only key of `lane`. If another lane used that key, it loses it;
 * a lane left with no key takes over this lane's previous first key (a swap).
 */
export function setBinding(mode: Mode, lane: number, code: string): void {
  if (RESERVED_CODES.has(code)) return;
  const b = getBindings(mode).map((l) => [...l]);
  const prev = b[lane][0];
  b[lane] = [code];
  for (let i = 0; i < b.length; i++) {
    if (i === lane) continue;
    b[i] = b[i].filter((c) => c !== code);
    if (b[i].length === 0) b[i] = [prev];
  }
  save(mode, b);
}

export function resetBindings(mode: Mode): void {
  cache.delete(mode);
  try { localStorage.removeItem(PREFIX + mode); } catch { /* storage unavailable */ }
}

export function slotOfCode(mode: Mode, code: string): number {
  return getBindings(mode).findIndex((l) => l.includes(code));
}

/** Cut mode: the direction a key cuts in (0 up, 1 right, 2 down, 3 left), or -1. */
export function dirOfCode(mode: Mode, code: string): number {
  const dirs = SLOT_DIR[mode];
  const s = slotOfCode(mode, code);
  return dirs && s >= 0 ? dirs[s] : -1;
}

/** Judged lane a key plays in this mode, or -1. */
export function laneOfCode(mode: Mode, code: string): number {
  const s = slotOfCode(mode, code);
  return s < 0 ? -1 : SLOT_LANE[mode][s];
}

const NAMED: Record<string, string> = {
  ArrowLeft: '←', ArrowRight: '→', ArrowUp: '↑', ArrowDown: '↓', Space: 'Space',
  Semicolon: ';', Quote: "'", Comma: ',', Period: '.', Slash: '/', Backslash: '\\',
  BracketLeft: '[', BracketRight: ']', Minus: '-', Equal: '=', Backquote: '`',
  ShiftLeft: 'L-Shift', ShiftRight: 'R-Shift', ControlLeft: 'L-Ctrl', ControlRight: 'R-Ctrl',
  AltLeft: 'L-Alt', AltRight: 'R-Alt', Enter: 'Enter', Backspace: 'Backspace',
};

/** Short label for a KeyboardEvent.code ("KeyD" -> "D", "Numpad4" -> "Num4"). */
export function codeLabel(code: string): string {
  if (NAMED[code]) return NAMED[code];
  if (code.startsWith('Key')) return code.slice(3);
  if (code.startsWith('Digit')) return code.slice(5);
  if (code.startsWith('Numpad')) return 'Num' + code.slice(6);
  return code;
}

/** Key labels per judged lane (slots of the same lane are joined). */
export function laneLabels(mode: Mode): string[] {
  const b = getBindings(mode);
  const out: string[][] = Array.from({ length: MODE_LANES[mode] }, () => []);
  SLOT_LANE[mode].forEach((lane, s) => out[lane].push(...b[s].map(codeLabel)));
  return out.map((l) => l.join(' / '));
}
