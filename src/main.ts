import './polyfill';
import { downmix, type AnalysisResult } from './analysis/index';
import type { Difficulty } from './analysis/chart';
import { CALIB_PRACTICE, calibrationTimes, clickTrack, SongPlayer } from './game/audio';
import { FLICK_LANE, isOneKey, isSlash, Judge, MODE_LABEL, MODES, playNotes, SLOT_LANE, type HitEvent, type Mode } from './game/judge';
import { HIT_STYLES, HitSounds, intensityCurve, playHit, type HitStyle, type Intensity } from './game/hitsound';
import { codeLabel, dirOfCode, getBindings, laneOfCode, RESERVED_CODES, resetBindings, setBinding, slotOfCode } from './game/keys';
import { buildPath } from './game/path';
import { createModePicker, type ModePicker } from './picker';
import { applyPalette, laneColors, LEAD_IN, NOTE_SHAPES, PALETTES, REVEAL, REVEAL_END, Scene, setScrollSpeed, SPEED, type NoteShape, type Palette, type Popup, type SongInfo } from './game/scene';

type State = 'idle' | 'decoding' | 'stage' | 'results' | 'calibrate';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const canvas = $('stage') as HTMLCanvasElement;
const scene = new Scene(canvas);
// touch pads on phones and tablets (also turned on by the first touch)
if (window.matchMedia?.('(pointer: coarse)').matches) scene.touchUI = true;
const modeSel = $('mode') as HTMLSelectElement;
const diffSel = $('difficulty') as HTMLSelectElement;
const fileInput = $('file') as HTMLInputElement;
const offsetLabel = $('offset');
const actions = $('actions');
const applyOffsetBtn = $('apply-offset') as HTMLButtonElement;
const calibActions = $('calib-actions');
const hint = $('hint');

const store = {
  get(k: string, d: string): string {
    try { return localStorage.getItem('beatmapper.' + k) ?? d; } catch { return d; }
  },
  set(k: string, v: string): void {
    try { localStorage.setItem('beatmapper.' + k, v); } catch { /* storage unavailable */ }
  },
};

let state: State = 'idle';
let player: SongPlayer | null = null;

// ---------- volume ----------
const clampVol = (v: string) => Math.min(1, Math.max(0, Number(v))) || 0;
let musicVol = clampVol(store.get('vol.music', '0.8'));
let sfxVol = clampVol(store.get('vol.sfx', '0.7'));
/** Every slider with class vol-music / vol-sfx (top bar, key panel, pause menu) stays in sync. */
function syncVolumes(): void {
  for (const el of document.querySelectorAll<HTMLInputElement>('input.vol-music')) el.value = String(musicVol);
  for (const el of document.querySelectorAll<HTMLInputElement>('input.vol-sfx')) el.value = String(sfxVol);
  player?.setVolumes(musicVol, sfxVol);
}
for (const el of document.querySelectorAll<HTMLInputElement>('input.vol-music, input.vol-sfx')) {
  el.addEventListener('input', () => {
    if (el.classList.contains('vol-music')) { musicVol = clampVol(el.value); store.set('vol.music', String(musicVol)); }
    else { sfxVol = clampVol(el.value); store.set('vol.sfx', String(sfxVol)); }
    syncVolumes();
  });
  el.addEventListener('change', () => el.blur()); // give keys back to the game
}
syncVolumes();
let mode = store.get('mode', 'orbit3') as Mode;
if ((mode as string) === 'line4') mode = 'drum2'; // the horizontal 4-key mode was replaced by the drum mode
if (!MODES.includes(mode)) mode = 'orbit3';
let difficulty = store.get('difficulty', 'normal') as Difficulty;
let offsetMs = Number(store.get('offset', '0')) || 0;
let hitStyle = store.get('hitstyle', store.get('hitsound', '1') === '0' ? 'off' : 'music') as HitStyle;
if (!(hitStyle in HIT_STYLES)) hitStyle = 'music';
let sounds: HitSounds | null = null;
/** Loudness of the current song over time, for the music-matched hit sound. */
let intensity: Intensity | null = null;
/** Keys held right now (codes), so a lane is released only when its last key goes up. */
const downCodes = new Set<string>();
/** Last big drum note hit, to notice the second hand. */
let lastBig: { ev: HitEvent; slot: number } | null = null;

function hit(lane: number, t: number, notes: SongInfo['notes'] | null, m: Mode): void {
  if (hitStyle === 'off') return;
  const p = getPlayer();
  if (!sounds) sounds = new HitSounds(p.ctx);
  playHit(p, sounds, hitStyle, m, lane, t, notes, notes ? intensity : null);
}

/** Judged lanes with at least one key down. */
/** Lanes held by touches (pointer id -> lane). */
const touchLanes = new Map<number, number>();

function lanesDown(m: Mode): Set<number> {
  const out = new Set<number>();
  for (const c of downCodes) { const l = laneOfCode(m, c); if (l >= 0) out.add(l); }
  for (const l of touchLanes.values()) out.add(l);
  return out;
}

// ---------- scroll speed ----------
// 0.1 steps from SPEED.min to SPEED.max; the -/+ buttons (top bar, pause menu) and the -/= keys change it.
const clampSpeed = (v: number) => Math.min(SPEED.max, Math.max(SPEED.min, Math.round(v * 10) / 10));
let speed = clampSpeed(Number(store.get('speed', '1')) || 1);
const speedCtls = [...document.querySelectorAll<HTMLElement>('.speed-ctl')];
const speedToast = $('speed-toast');
let toastTimer = 0;
function changeSpeed(delta: number, toast = false): void {
  speed = clampSpeed(speed + delta);
  store.set('speed', String(speed));
  applySpeed();
  if (toast) {
    speedToast.textContent = `속도 ${speed.toFixed(1)}x`;
    speedToast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => { speedToast.hidden = true; }, 900);
  }
}
for (const ctl of speedCtls) {
  for (const [cls, d] of [['sp-dn', -1], ['sp-up', 1]] as const) {
    const b = ctl.querySelector<HTMLButtonElement>('.' + cls)!;
    // touch: one step on touch-down, then holding repeats faster and faster; the page never sees a
    // double tap (Safari would zoom) and the click that follows is skipped
    let repeat = 0;
    let fromTouch = false;
    const stop = () => { clearTimeout(repeat); repeat = 0; };
    b.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'mouse') return;
      e.preventDefault();
      fromTouch = true;
      stop();
      changeSpeed(d * SPEED.step);
      let delay = 400;
      const tick = () => {
        if (b.disabled) return stop();
        changeSpeed(d * SPEED.step);
        delay = Math.max(60, delay * 0.75);
        repeat = window.setTimeout(tick, delay);
      };
      repeat = window.setTimeout(tick, delay);
    });
    for (const ev of ['pointerup', 'pointercancel', 'pointerleave'] as const) b.addEventListener(ev, stop);
    b.addEventListener('dblclick', (e) => e.preventDefault());
    b.addEventListener('click', (e) => {
      b.blur();
      if (fromTouch) { fromTouch = false; return; }
      changeSpeed(d * (e.shiftKey ? 0.5 : SPEED.step));
    });
  }
}
function applySpeed(): void {
  setScrollSpeed(speed);
  for (const ctl of speedCtls) {
    ctl.querySelector('.sp-val')!.textContent = `${speed.toFixed(1)}x`;
    ctl.querySelector<HTMLButtonElement>('.sp-dn')!.disabled = speed <= SPEED.min;
    ctl.querySelector<HTMLButtonElement>('.sp-up')!.disabled = speed >= SPEED.max;
  }
}
applySpeed();
/** -/= (and keypad -/+) change the speed by 0.1, with Shift by 0.5, unless the key is bound to a lane. */
function speedKey(e: KeyboardEvent, m: Mode): boolean {
  const dir = e.code === 'Minus' || e.code === 'NumpadSubtract' ? -1 : e.code === 'Equal' || e.code === 'NumpadAdd' ? 1 : 0;
  if (!dir || laneOfCode(m, e.code) >= 0) return false;
  e.preventDefault();
  changeSpeed(dir * (e.shiftKey ? 0.5 : SPEED.step), true);
  return true;
}

// ---------- skins ----------
const shapeSel = $('shape') as HTMLSelectElement;
const paletteSel = $('palette') as HTMLSelectElement;
for (const [k, label] of Object.entries(NOTE_SHAPES)) shapeSel.add(new Option(label, k));
for (const [k, p] of Object.entries(PALETTES)) paletteSel.add(new Option(p.label, k));
function applySkin(): void {
  let shape = store.get('shape', 'orb') as NoteShape;
  if (!(shape in NOTE_SHAPES)) shape = 'orb';
  let palette = store.get('palette', 'neon') as Palette;
  if (!(palette in PALETTES)) palette = 'neon';
  scene.shape = shape;
  applyPalette(palette);
  shapeSel.value = shape;
  paletteSel.value = palette;
}
applySkin();
shapeSel.addEventListener('change', () => { store.set('shape', shapeSel.value); applySkin(); shapeSel.blur(); });
paletteSel.addEventListener('change', () => { store.set('palette', paletteSel.value); applySkin(); paletteSel.blur(); if (!keysPanel.hidden) renderKeysPanel(); });
modeSel.value = mode;
diffSel.value = difficulty;

let dragging = false;
let idleMessage = '';
let decodeName = '';
let decodeStage = '';
let buffer: AudioBuffer | null = null;
let analysis: AnalysisResult | null = null;
let info: SongInfo | null = null;
let judge: Judge | null = null;
let popups: Popup[] = [];
let stageStart = 0;
let started = false;
let resultsStart = 0;
let lastNow = -LEAD_IN;

/**
 * Pause during play. The AudioContext is suspended, so the song and its clock stop together.
 * Resuming runs a 3-2-1 countdown first, then resumes the context and waits until the output
 * timestamp is fresh again (a stale one would make song time jump ahead by the pause length).
 */
let pause: { perf: number; tau: number; now: number; countFrom: number | null; waitClock: number | null } | null = null;
const pauseMenu = $('pause-menu');
const pauseCount = $('pause-count');
const pauseBtn = $('pause-btn');

// ---------- settings panel (note shape, colours, volume, speed, keys, offset) ----------
const settingsBtn = $('settings-btn');
const settingsPanel = $('settings-panel');
function setSettingsOpen(open: boolean): void {
  settingsPanel.hidden = !open;
  settingsBtn.setAttribute('aria-expanded', String(open));
}
settingsBtn.addEventListener('click', () => setSettingsOpen(settingsPanel.hidden !== false));
// a click outside the panel closes it (the key settings panel opened from it stays open)
document.addEventListener('pointerdown', (e) => {
  const el = e.target as Node;
  if (!settingsPanel.hidden && !settingsPanel.contains(el) && !settingsBtn.contains(el) && !$('keys-panel').contains(el)) setSettingsOpen(false);
});
const COUNTDOWN = 3;

// calibration
/** taps[i] = error (ms) of the first tap matched to click i, or null if not tapped yet. */
let calib: { clicks: number[]; taps: (number | null)[]; done: boolean; result: number | null } | null = null;

function getPlayer(): SongPlayer {
  if (!player) {
    player = new SongPlayer();
    player.setVolumes(musicVol, sfxVol);
  }
  return player;
}

function updateOffsetLabel(): void {
  offsetLabel.textContent = `${offsetMs >= 0 ? '+' : ''}${offsetMs.toFixed(0)}ms`;
}
updateOffsetLabel();

function setHint(text: string): void {
  hint.textContent = text;
}

/** Created further down; on the idle screen it shows the mode cards (see syncIdlePicker). */
let picker: ModePicker | null = null;
function syncIdlePicker(): void {
  document.documentElement.style.setProperty('--bar-h', `${$('bar').offsetHeight}px`);
  picker?.setIdle(state === 'idle', idleMessage);
}
window.addEventListener('resize', () => { if (state === 'idle') syncIdlePicker(); });

function setState(s: State): void {
  state = s;
  scene.releaseAll();
  document.body.classList.toggle('playing', s === 'stage' || s === 'calibrate');
  if (s === 'stage' || s === 'calibrate') setSettingsOpen(false);
  document.body.classList.toggle('cutting', s === 'stage' && !!info && isSlash(info.mode));
  if (s !== 'stage') clearPause();
  pauseBtn.hidden = s !== 'stage';
  actions.hidden = s !== 'results';
  calibActions.hidden = !(s === 'calibrate' && calib?.done);
  syncIdlePicker();
  if (s === 'idle') setHint(scene.touchUI ? '' : '음악 파일을 끌어다 놓아도 됩니다');
  else if (s === 'stage') setHint('');
  else if (s === 'results') setHint('');
  else if (s === 'calibrate') setHint('Esc 취소');
  else setHint('');
}
setState('idle');

// ---------- loading ----------

const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });

function analyzeInWorker(samples: Float32Array, sampleRate: number): Promise<AnalysisResult> {
  return new Promise((resolve, reject) => {
    worker.onmessage = (e) => (e.data.ok ? resolve(e.data.result) : reject(new Error(e.data.error)));
    worker.postMessage({ samples, sampleRate }, [samples.buffer]);
  });
}

async function loadFile(file: Blob, name: string): Promise<void> {
  if (state === 'decoding') return;
  const p = getPlayer();
  p.stop();
  void p.resume().catch(() => undefined);
  decodeName = name;
  decodeStage = '디코드 중…';
  setState('decoding');
  try {
    const bytes = await file.arrayBuffer();
    const t0 = performance.now();
    const buf = await p.ctx.decodeAudioData(bytes);
    const decodeMs = performance.now() - t0;
    decodeStage = '분석 중…';
    const channels: Float32Array[] = [];
    for (let c = 0; c < buf.numberOfChannels; c++) channels.push(buf.getChannelData(c));
    const mono = Float32Array.from(downmix(channels));
    const an = await analyzeInWorker(mono, buf.sampleRate);
    buffer = buf;
    analysis = an;
    intensity = intensityCurve(an);
    info = { an, fileName: name, decodeMs, difficulty, mode, notes: [] };
    (window as unknown as { __bm: unknown }).__bm = debugHooks();
    startStage(0);
  } catch (err) {
    console.error(err);
    idleMessage = `이 파일을 읽지 못했습니다: ${String((err as Error).message ?? err)}`;
    setState('idle');
  }
}

function startStage(fromTau: number): void {
  if (!info || !analysis) return;
  closeKeysPanel();
  info.mode = mode;
  info.difficulty = difficulty;
  // the 1-key mode has its own rhythm-first chart (older analysis results may lack it)
  const chart = isOneKey(mode) && analysis.oneKey ? analysis.oneKey[difficulty] : analysis.charts[difficulty];
  info.notes = playNotes(chart, mode, difficulty, 60 / Math.max(40, analysis.bpm || 120));
  // mouse cuts are less precise than key presses: wider timing windows
  judge = new Judge(info.notes, isSlash(mode) ? SLASH_WINDOW_SCALE : 1);
  popups = [];
  started = false;
  lastNow = -LEAD_IN;
  stageStart = performance.now() - fromTau * 1000;
  setState('stage');
}

function pauseGame(): void {
  if (state !== 'stage' || pause) return;
  const nowPerf = performance.now();
  pause = { perf: nowPerf, tau: (nowPerf - stageStart) / 1000, now: lastNow, countFrom: null, waitClock: null };
  if (player) { player.hold = true; void player.ctx.suspend(); }
  scene.releaseAll();
  pauseMenu.hidden = false;
  pauseCount.hidden = true;
  pauseBtn.hidden = true;
}

function resumeGame(): void {
  if (!pause || pause.countFrom !== null || pause.waitClock !== null) return;
  pause.countFrom = performance.now();
  pauseMenu.hidden = true;
  pauseCount.hidden = false;
}

/** Leaves the pause state; the AudioContext is resumed so later play and calibration work. */
function clearPause(): void {
  if (!pause) return;
  pause = null;
  pauseMenu.hidden = true;
  pauseCount.hidden = true;
  if (player) { player.hold = false; void player.ctx.resume(); }
}

/** Called every frame while paused. Returns true once play can continue. */
function tickPause(nowPerf: number): boolean {
  if (!pause) return true;
  if (pause.countFrom !== null && pause.waitClock === null) {
    const left = COUNTDOWN - (nowPerf - pause.countFrom) / 1000;
    if (left > 0) {
      pauseCount.textContent = String(Math.ceil(left));
      return false;
    }
    pauseCount.hidden = true;
    pause.waitClock = nowPerf;
    if (player) { player.hold = false; void player.ctx.resume(); }
  }
  if (pause.waitClock !== null) {
    const ts = player?.ctx.getOutputTimestamp?.();
    const fresh = !player || !started || (player.ctx.state === 'running' && ts?.performanceTime !== undefined && ts.performanceTime > pause.waitClock);
    if (!fresh && nowPerf - pause.waitClock < 400) return false;
    // reveal/count-in animations run on performance time: shift them by the paused span
    stageStart = nowPerf - pause.tau * 1000;
    pause = null;
    pauseBtn.hidden = false;
    if (judge && info && started) {
      // holds survive a pause only if their key is down again when play resumes
      for (const ev of judge.breakUnheld(lanesDown(info.mode), lastNow)) popups.push(scene.makePopup(info, ev));
    }
    return true;
  }
  return false;
}

function toResults(): void {
  clearPause();
  player?.stop();
  resultsStart = performance.now();
  setState('results');
  const s = judge!.summary();
  const suggest = Math.round(s.median);
  if (s.errs.length >= 10 && Math.abs(suggest) >= 8) {
    applyOffsetBtn.hidden = false;
    applyOffsetBtn.textContent = `오프셋 ${suggest >= 0 ? '+' : ''}${suggest}ms 더하기`;
    applyOffsetBtn.dataset.delta = String(suggest);
  } else applyOffsetBtn.hidden = true;
}

// ---------- input ----------

window.addEventListener('dragover', (e) => { e.preventDefault(); dragging = true; });
window.addEventListener('dragleave', (e) => { if (!e.relatedTarget) dragging = false; });
window.addEventListener('drop', (e) => {
  e.preventDefault();
  dragging = false;
  const f = e.dataTransfer?.files?.[0];
  if (f) void loadFile(f, f.name);
});
fileInput.addEventListener('change', () => {
  const f = fileInput.files?.[0];
  if (f) void loadFile(f, f.name);
  fileInput.value = '';
});
$('demo').addEventListener('click', async () => {
  const name = 'orbit-124.wav';
  try {
    const res = await fetch(`demo/${name}`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    void loadFile(await res.blob(), name);
  } catch (err) {
    idleMessage = `데모 곡을 불러오지 못했습니다 (${String((err as Error).message ?? err)}). 개발 서버(npm run dev)가 켜져 있는지 확인해 주세요.`;
    setState('idle');
  }
});
// the mode is picked from live previews; the hidden select keeps the value
picker = createModePicker($('mode-picker'), {
  current: () => mode,
  choose: (m) => { modeSel.value = m; modeSel.dispatchEvent(new Event('change')); },
  difficulty: () => difficulty,
  shape: () => scene.shape,
  touchUI: () => scene.touchUI,
});
syncIdlePicker();
modeSel.addEventListener('change', () => {
  mode = modeSel.value as Mode;
  store.set('mode', mode);
  modeSel.blur();
  if (!keysPanel.hidden) renderKeysPanel();
});
diffSel.addEventListener('change', () => {
  difficulty = diffSel.value as Difficulty;
  store.set('difficulty', difficulty);
  diffSel.blur();
});
$('retry').addEventListener('click', () => startStage(REVEAL.morph[0]));
$('back').addEventListener('click', () => { idleMessage = ''; setState('idle'); });
applyOffsetBtn.addEventListener('click', () => {
  offsetMs += Number(applyOffsetBtn.dataset.delta || 0);
  store.set('offset', String(offsetMs));
  updateOffsetLabel();
  applyOffsetBtn.hidden = true;
});

function startCalibration(): void {
  closeKeysPanel();
  const p = getPlayer();
  p.stop();
  void p.resume();
  const times = calibrationTimes(2.0); // first note falls for the whole approach time before its click
  calib = { clicks: times, taps: times.map(() => null), done: false, result: null };
  p.play(clickTrack(p.ctx, times), 0.2);
  setState('calibrate');
}
$('calib').addEventListener('click', (e) => { (e.currentTarget as HTMLElement).blur(); startCalibration(); });
$('calib-apply').addEventListener('click', () => {
  if (calib?.result !== null && calib?.result !== undefined) {
    offsetMs = Math.round(calib.result);
    store.set('offset', String(offsetMs));
    updateOffsetLabel();
  }
  calib = null;
  setState(info ? 'results' : 'idle');
  if (!judge) setState('idle');
});
$('calib-retry').addEventListener('click', () => startCalibration());
$('calib-cancel').addEventListener('click', () => { calib = null; player?.stop(); setState(judge ? 'results' : 'idle'); });

// ---------- key settings ----------

const keysPanel = $('keys-panel');
const keysRows = $('keys-rows');
let listenLane = -1;

/** One name per key slot. */
const SLOT_NAMES: Record<Mode, string[]> = {
  orbit3: ['왼쪽 (저음)', '위 (중음)', '오른쪽 (고음)'],
  orbit1: ['모든 노트'],
  line4v: ['1번 줄', '2번 줄', '3번 줄', '4번 줄'],
  drum2: ['왼손 탁 (높은 음)', '왼손 둥 (낮은 음)', '오른손 둥 (낮은 음)', '오른손 탁 (높은 음)'],
  path1: ['모든 노트'],
  slash2: [], // mouse only
  deck6: ['1번 레인', '2번 레인', '3번 레인', '4번 레인', '5번 레인', '6번 레인', '튕기기 (화살표 노트)'],
};

// key test: shows which slots are down right now, to check that the keyboard takes several keys at once
const keysTest = $('keys-test');
const testDown = new Set<string>();
let testMax = 0;
function renderKeysTest(): void {
  const binds = getBindings(mode);
  const colors = laneColors(mode);
  keysTest.replaceChildren();
  let n = 0;
  binds.forEach((codes, slot) => {
    const on = codes.some((c) => testDown.has(c));
    if (on) n++;
    const chip = document.createElement('span');
    chip.className = 'test-chip' + (on ? ' on' : '');
    chip.style.setProperty('--lane', colors[SLOT_LANE[mode][slot]]);
    chip.textContent = codes.map(codeLabel).join('/');
    keysTest.append(chip);
  });
  testMax = Math.max(testMax, n);
  const info = document.createElement('div');
  info.className = 'test-info';
  info.textContent = `동시에 ${n}개 · 최대 ${testMax}개 (전부 ${binds.length}개)`;
  keysTest.append(info);
}

function renderKeysPanel(): void {
  $('keys-title').textContent = `키 설정 · ${MODE_LABEL[mode]}`;
  const binds = getBindings(mode);
  const colors = laneColors(mode);
  keysRows.replaceChildren();
  for (let l = 0; l < SLOT_LANE[mode].length; l++) {
    const row = document.createElement('div');
    row.className = 'key-row';
    const name = document.createElement('span');
    name.className = 'key-name';
    name.style.setProperty('--lane', colors[SLOT_LANE[mode][l]]);
    name.textContent = SLOT_NAMES[mode][l];
    const btn = document.createElement('button');
    btn.className = 'key-btn' + (listenLane === l ? ' listening' : '');
    btn.textContent = listenLane === l ? '누를 키를 누르세요…' : binds[l].map(codeLabel).join(' / ');
    btn.addEventListener('click', () => { listenLane = listenLane === l ? -1 : l; renderKeysPanel(); });
    row.append(name, btn);
    keysRows.append(row);
  }
  $('keys-note').textContent = SLOT_LANE[mode].length === 0
    ? '이 모드는 키 없이 마우스로만 플레이합니다.'
    : listenLane >= 0 ? 'Esc: 바꾸지 않고 취소' : '바꿀 줄을 누른 뒤 원하는 키를 누릅니다. 다른 줄과 겹치면 두 줄의 키가 서로 바뀝니다.';
  renderKeysTest();
}

function handleKeysPanelKey(e: KeyboardEvent): void {
  if (listenLane < 0) {
    if (e.code === 'Escape') { closeKeysPanel(); return; }
    const slot = slotOfCode(mode, e.code);
    if (slot < 0) return;
    e.preventDefault();
    if (e.repeat) return;
    testDown.add(e.code);
    void getPlayer().resume();
    hit(SLOT_LANE[mode][slot], 0, null, mode);
    renderKeysTest();
    return;
  }
  e.preventDefault();
  if (e.code !== 'Escape' && !RESERVED_CODES.has(e.code)) setBinding(mode, listenLane, e.code);
  listenLane = -1;
  renderKeysPanel();
}

function openKeysPanel(): void {
  if (state === 'stage' || state === 'calibrate' || state === 'decoding') return;
  listenLane = -1;
  testDown.clear();
  testMax = 0;
  keysPanel.hidden = false;
  renderKeysPanel();
}

function closeKeysPanel(): void {
  listenLane = -1;
  keysPanel.hidden = true;
}

$('keys').addEventListener('click', (e) => { (e.currentTarget as HTMLElement).blur(); if (keysPanel.hidden) openKeysPanel(); else closeKeysPanel(); });
const hitStyleSel = $('hitstyle') as HTMLSelectElement;
for (const [k, label] of Object.entries(HIT_STYLES)) hitStyleSel.add(new Option(label, k));
hitStyleSel.value = hitStyle;
hitStyleSel.addEventListener('change', () => {
  hitStyle = hitStyleSel.value as HitStyle;
  store.set('hitstyle', hitStyle);
  hitStyleSel.blur();
});
$('keys-reset').addEventListener('click', () => { resetBindings(mode); listenLane = -1; renderKeysPanel(); });
$('keys-close').addEventListener('click', closeKeysPanel);

window.addEventListener('keydown', (e) => {
  downCodes.add(e.code);
  if (!keysPanel.hidden) {
    handleKeysPanelKey(e);
    return;
  }
  if (state !== 'calibrate' && speedKey(e, state === 'stage' && info ? info.mode : mode)) return;
  if (e.repeat) return;
  if (picker?.isOpen) { if (e.code === 'Escape') picker.close(); return; }
  if (e.code === 'Escape') {
    if (state === 'stage') {
      if (!pause) pauseGame();
      else resumeGame();
    }
    else if (state === 'calibrate') { player?.stop(); calib = null; setState(judge ? 'results' : 'idle'); }
    return;
  }
  if (state === 'stage' && pause) return;
  if (state === 'stage' && info && judge && player) {
    const lane = laneOfCode(info.mode, e.code);
    if (lane < 0) return;
    e.preventDefault();
    stagePress(lane, slotOfCode(info.mode, e.code), e.timeStamp, dirOfCode(info.mode, e.code));
    return;
  }
  if (state === 'calibrate' && (e.code === 'Space' || laneOfCode(mode, e.code) >= 0)) {
    e.preventDefault();
    calibTap(e.timeStamp);
  }
});

/** A press on a lane during a stage (key or touch); `slot` tells the two hands apart in the drum mode. */
function stagePress(lane: number, slot: number, timeStamp: number, dir?: number): void {
  if (!info || !judge || !player) return;
  const t = started ? player.songTime(timeStamp) - offsetMs / 1000 : -LEAD_IN;
  // feedback works any time on the stage, also before the song starts
  scene.press(lane);
  hit(lane, t, info.notes, info.mode);
  if (!started) return;
  const ev = judge.press(lane, t, dir);
  if (ev) {
    if (ev.kind !== 'roll') popups.push(scene.makePopup(info, ev));
    lastBig = ev.note.big && !ev.kind ? { ev, slot } : null;
  } else if (lastBig && lastBig.ev.note.lane === lane && lastBig.slot !== slot && t - lastBig.ev.at < 0.08) {
    // the other hand on a big drum note
    const p = scene.makePopup(info, lastBig.ev);
    popups.push({ ...p, text: '양손!', sub: '', y: p.y - 30, born: t });
    lastBig = null;
  }
}

/** A lane let go (no key or touch holds it any more): ends holds. */
function stageRelease(lane: number, timeStamp: number): void {
  if (!info) return;
  scene.release(lane);
  if (!pause && started && judge && player) {
    const ev = judge.release(lane, player.songTime(timeStamp) - offsetMs / 1000, lanesDown(info.mode));
    if (ev) popups.push(scene.makePopup(info, ev));
  }
}

/** A tap while measuring the offset (key or touch). */
function calibTap(timeStamp: number): void {
  if (!calib || !player) return;
  scene.press(0); // light only: a sound here would blur the click being measured
  if (calib.done) return;
  const t = player.songTime(timeStamp);
  let best = 0;
  calib.clicks.forEach((c, i) => { if (Math.abs(c - t) < Math.abs(calib!.clicks[best] - t)) best = i; });
  // clicks are at least 300 ms apart, so a tap within 150 ms belongs to one click only
  if (Math.abs(t - calib.clicks[best]) < 0.15 && calib.taps[best] === null) calib.taps[best] = (t - calib.clicks[best]) * 1000;
}

window.addEventListener('keyup', (e) => {
  downCodes.delete(e.code);
  if (!keysPanel.hidden && testDown.delete(e.code)) renderKeysTest();
  if (state === 'stage' && info) {
    const lane = laneOfCode(info.mode, e.code);
    if (lane < 0 || lanesDown(info.mode).has(lane)) return; // another key of this lane is still down
    stageRelease(lane, e.timeStamp);
  }
  else if (state === 'calibrate' && (e.code === 'Space' || laneOfCode(mode, e.code) >= 0)) scene.release(0);
});
window.addEventListener('blur', () => {
  downCodes.clear();
  touchLanes.clear();
  testDown.clear();
  scene.releaseAll();
  if (state === 'stage' && started) pauseGame(); // switching windows mid-song pauses it
});
pauseBtn.addEventListener('click', () => { pauseBtn.blur(); pauseGame(); });
$('pause-resume').addEventListener('click', (e) => { (e.currentTarget as HTMLElement).blur(); resumeGame(); });
$('pause-restart').addEventListener('click', () => { clearPause(); player?.stop(); startStage(REVEAL.morph[0]); });
$('pause-results').addEventListener('click', () => toResults());
$('pause-quit').addEventListener('click', () => { clearPause(); player?.stop(); idleMessage = ''; setState('idle'); });

// Phones unlock audio only from a finished gesture (touchend / click), not from pointerdown.
const unlockAudio = (): void => { if (!pause) getPlayer().unlock(); };
for (const ev of ['pointerdown', 'touchend', 'click', 'keydown'] as const) window.addEventListener(ev, unlockAudio, { capture: true });

// ---------- mouse cuts (리듬 닌자) ----------
// Hold the button and swipe: every note the stroke crosses near its time is cut. The stroke has to be
// fast (a swipe, not a drag) and run along the note's arrow (within 60 degrees); dots take any direction.
let bladeOn = false;
const SLASH_WINDOW_SCALE = 1.35;
const DIR_ANGLE = [-Math.PI / 2, 0, Math.PI / 2, Math.PI];
canvas.addEventListener('pointerdown', (e) => {
  if (state !== 'stage' || !info || !isSlash(info.mode)) return;
  bladeOn = true;
  scene.blade = [{ x: e.offsetX, y: e.offsetY, at: e.timeStamp }];
  try { canvas.setPointerCapture(e.pointerId); } catch { /* pointer already gone */ }
});
canvas.addEventListener('pointermove', (e) => {
  if (!bladeOn) return;
  const prev = scene.blade[scene.blade.length - 1];
  const cur = { x: e.offsetX, y: e.offsetY, at: e.timeStamp };
  scene.blade.push(cur);
  if (scene.blade.length > 40) scene.blade.splice(0, scene.blade.length - 40);
  if (prev) cutAlong(prev, cur);
});
const endBlade = () => { bladeOn = false; };
canvas.addEventListener('pointerup', endBlade);
canvas.addEventListener('pointercancel', endBlade);

// ---------- touch play ----------
// Every mode but the swipe mode: a touch presses the lane of the pad column under it (one-key modes:
// anywhere) and lifting it releases the lane, so holds work and several fingers play chords. In the
// 6-lane mode a quick swipe up also hits the flick key. Mouse clicks are left out (keys are there).
const touchStart = new Map<number, { y: number; at: number; flicked: boolean }>();
/** Pointer position on the canvas (from client coordinates, which every pointer event carries). */
const canvasPos = (e: PointerEvent) => {
  const r = canvas.getBoundingClientRect();
  return { x: e.clientX - r.left, y: e.clientY - r.top };
};
canvas.addEventListener('pointerdown', (e) => {
  if (e.pointerType === 'mouse') return;
  if (!scene.touchUI) scene.touchUI = true;
  e.preventDefault();
  if (state === 'calibrate') { touchLanes.set(e.pointerId, 0); calibTap(e.timeStamp); return; }
  if (state !== 'stage' || pause || !info || isSlash(info.mode)) return;
  const pos = canvasPos(e);
  const pad = scene.padAt(info.mode, pos.x);
  if (!pad) return;
  try { canvas.setPointerCapture(e.pointerId); } catch { /* pointer already gone */ }
  touchLanes.set(e.pointerId, pad.lane);
  touchStart.set(e.pointerId, { y: pos.y, at: e.timeStamp, flicked: false });
  stagePress(pad.lane, pad.slot, e.timeStamp);
});
canvas.addEventListener('pointermove', (e) => {
  const st = touchStart.get(e.pointerId);
  if (!st || st.flicked || !info || info.mode !== 'deck6') return;
  // a quick swipe up (40 px within 0.3 s) is a flick
  if (st.y - canvasPos(e).y > 40 && e.timeStamp - st.at < 300) {
    st.flicked = true;
    stagePress(FLICK_LANE, FLICK_LANE, e.timeStamp);
    stageRelease(FLICK_LANE, e.timeStamp);
  }
});
const endTouch = (e: PointerEvent) => {
  const lane = touchLanes.get(e.pointerId);
  touchStart.delete(e.pointerId);
  if (lane === undefined) return;
  touchLanes.delete(e.pointerId);
  if (state === 'calibrate') { scene.release(0); return; }
  if (state === 'stage' && info && !lanesDown(info.mode).has(lane)) stageRelease(lane, e.timeStamp);
};
canvas.addEventListener('pointerup', endTouch);
canvas.addEventListener('pointercancel', endTouch);

function cutAlong(p0: { x: number; y: number; at: number }, p1: { x: number; y: number; at: number }): void {
  if (!started || pause || !judge || !player || !info || !isSlash(info.mode)) return;
  const dx = p1.x - p0.x;
  const dy = p1.y - p0.y;
  const len = Math.hypot(dx, dy);
  if (len < 3 || len / Math.max(1, p1.at - p0.at) < 0.35) return; // slower than 350 px/s is not a swipe
  const t = player.songTime(p1.at) - offsetMs / 1000;
  const win = 0.11 * SLASH_WINDOW_SCALE;
  const ang = Math.atan2(dy, dx);
  for (const n of judge.notes) {
    if (n.judged) continue;
    if (n.t - t > win) break;
    if (t - n.t > win) continue;
    const c = scene.slashCell(n.col, n.row);
    // distance from the note centre to the stroke
    const k = Math.max(0, Math.min(1, ((c.x - p0.x) * dx + (c.y - p0.y) * dy) / (len * len)));
    if (Math.hypot(p0.x + dx * k - c.x, p0.y + dy * k - c.y) > c.size * 0.6) continue;
    let wrong = false;
    if (n.dir >= 0 && n.dir < 4) {
      let d = Math.abs(ang - DIR_ANGLE[n.dir]) % (2 * Math.PI);
      if (d > Math.PI) d = 2 * Math.PI - d;
      wrong = d > Math.PI / 3;
    }
    const ev = judge.judgeNote(n, t, wrong);
    popups.push(scene.makePopup(info, ev));
    hit(n.lane, t, info.notes, info.mode);
  }
}

// ---------- loop ----------

let frameErrors = 0;
let lastError = '';
window.addEventListener('error', (e) => { lastError = String(e.message); });
window.addEventListener('unhandledrejection', (e) => { lastError = String((e.reason as Error)?.message ?? e.reason); });
/** One animation frame. A drawing error is logged but never stops the loop (the game would freeze). */
function frame(): void {
  try {
    drawFrame();
  } catch (err) {
    lastError = String((err as Error)?.message ?? err);
    if (frameErrors++ < 5) console.error(err);
  }
  if (debugBox) updateDebugBox();
  requestAnimationFrame(frame);
}

// Open the page with ?debug to see the audio clock and the last error on screen (for phones without a console).
const debugBox = new URLSearchParams(location.search).has('debug') ? document.createElement('pre') : null;
if (debugBox) {
  debugBox.style.cssText = 'position:fixed;left:4px;bottom:4px;z-index:9;margin:0;padding:6px 8px;max-width:calc(100vw - 8px);' +
    'white-space:pre-wrap;font:11px/1.35 monospace;color:#fff;background:rgba(0,0,0,0.75);border-radius:6px;pointer-events:none';
  document.body.appendChild(debugBox);
}
let debugAt = 0;
function updateDebugBox(): void {
  const t = performance.now();
  if (!debugBox || t - debugAt < 250) return;
  debugAt = t;
  const c = player?.ctx;
  const ts = c?.getOutputTimestamp?.();
  debugBox.textContent = [
    `state ${state}  started ${started}  frameErrors ${frameErrors}`,
    `audio ${c ? `${c.state} ${c.sampleRate}Hz t=${c.currentTime.toFixed(2)} lat=${(((c.outputLatency || 0) + c.baseLatency) * 1000).toFixed(0)}ms` : 'none'}`,
    `outTs ${ts ? `${ts.contextTime?.toFixed(2)} @ ${ts.performanceTime?.toFixed(0)} (now ${t.toFixed(0)})` : '-'}`,
    `song ${player ? player.songTime(t).toFixed(2) : '-'}  notes ${info?.notes.length ?? 0}  view ${innerWidth}x${innerHeight} dpr ${devicePixelRatio}`,
    `error ${lastError || '-'}`,
    navigator.userAgent,
  ].join('\n');
}

function drawFrame(): void {
  const nowPerf = performance.now();
  const time = nowPerf / 1000;
  if (state === 'idle') scene.drawIdle(time, dragging, idleMessage, mode);
  else if (state === 'decoding') scene.drawDecoding(time, decodeName, decodeStage);
  else if (state === 'stage' && info && judge && pause && !tickPause(nowPerf)) {
    // frozen frame under the pause menu / countdown
    scene.drawStage(info, pause.tau, pause.now, judge, popups, null);
  } else if (state === 'stage' && info && judge) {
    const tau = (nowPerf - stageStart) / 1000;
    const p = getPlayer();
    if (tau >= REVEAL_END && !started) {
      if (p.ctx.state === 'running' && buffer) {
        p.play(buffer, LEAD_IN - (tau - REVEAL_END));
        started = true;
      } else {
        void p.resume();
        setHint(scene.touchUI ? '소리를 켜려면 화면을 한 번 탭하세요' : '소리를 켜려면 화면을 한 번 클릭하세요');
      }
    }
    let now = started ? p.songTime(nowPerf) : -LEAD_IN;
    if (started) {
      // the heard clock can jitter by a few ms between frames; never let it run backwards
      now = Math.max(now, lastNow);
      lastNow = now;
      for (const ev of judge.update(now)) popups.push(scene.makePopup(info, ev));
      if (popups.length > 40) popups = popups.slice(-40);
      const lastNote = info.notes.reduce((a, n) => Math.max(a, n.end), 0);
      if (now > Math.min(info.an.duration + 0.5, Math.max(lastNote + 1.5, info.an.duration * 0.98))) toResults();
    }
    scene.drawStage(info, tau, now, judge, popups, started ? p.analyser : null);
  } else if (state === 'results' && info && judge) {
    scene.drawResults(info, judge, (nowPerf - resultsStart) / 1000);
  } else if (state === 'calibrate' && calib && player) {
    const now = player.songTime(nowPerf);
    const last = calib.clicks[calib.clicks.length - 1];
    if (!calib.done && now > last + 0.5) {
      calib.done = true;
      const use = calib.taps.slice(CALIB_PRACTICE).filter((x): x is number => x !== null).sort((a, b) => a - b);
      calib.result = use.length >= 4 ? use[Math.floor(use.length / 2)] : null;
      calibActions.hidden = false;
    }
    scene.drawCalibration(now, calib.clicks, calib.taps, calib.done, calib.result, CALIB_PRACTICE);
  }
}
requestAnimationFrame(frame);

/** Read-only hooks used by the recording script (scripts/record) to schedule key presses. */
function debugHooks() {
  return {
    get state() { return state; },
    get started() { return started; },
    get stageStartPerf() { return stageStart; },
    get notes() { return info?.notes.map((n) => ({ t: n.t, end: n.end, lane: n.lane, kind: n.kind, big: n.big, judged: n.judged, tail: n.tail, rollHits: n.rollHits, w: n.w, dir: n.dir, flick: n.flick, wrongDir: !!n.wrongDir, col: n.col, row: n.row })) ?? []; },
    get mode() { return info?.mode; },
    songTime: () => player?.songTime() ?? 0,
    perfAtSongTime: (t: number) => {
      // inverse of songTime(): performance.now() value at which song time t is heard
      const p = player!;
      const probe = performance.now();
      return probe + (t - p.songTime(probe)) * 1000;
    },
    summary: () => judge?.summary(),
    /** Path-mode layout for the current chart (bend angles, marks), for checking the generator. */
    path: (build = buildPath) => info && analysis && build(info.notes, analysis.beats ?? [], analysis.bpm),
    /** Touch pads of the current stage (for driving touch play in tests). */
    pads: () => info && scene.touchPads(info.mode),
    analysis: () => analysis && { bpm: analysis.bpm, onsets: analysis.onsets.length, beats: analysis.beats.length, timings: analysis.timings, duration: analysis.duration },
  };
}
(window as unknown as { __bm: unknown }).__bm = debugHooks();
