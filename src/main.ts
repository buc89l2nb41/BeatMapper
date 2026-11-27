import { downmix, type AnalysisResult } from './analysis/index';
import type { Difficulty } from './analysis/chart';
import { CALIB_PRACTICE, calibrationTimes, clickTrack, SongPlayer } from './game/audio';
import { Judge, MODE_LABEL, MODE_LANES, MODES, playNotes, type Mode } from './game/judge';
import { codeLabel, getBindings, laneOfCode, RESERVED_CODES, resetBindings, setBinding } from './game/keys';
import { applyPalette, laneColors, LEAD_IN, NOTE_SHAPES, PALETTES, REVEAL, REVEAL_END, Scene, type NoteShape, type Palette, type Popup, type SongInfo } from './game/scene';

type State = 'idle' | 'decoding' | 'stage' | 'results' | 'calibrate';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const canvas = $('stage') as HTMLCanvasElement;
const scene = new Scene(canvas);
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
let mode = store.get('mode', 'orbit3') as Mode;
if (!MODES.includes(mode)) mode = 'orbit3';
let difficulty = store.get('difficulty', 'normal') as Difficulty;
let offsetMs = Number(store.get('offset', '0')) || 0;
let hitSoundOn = store.get('hitsound', '1') === '1';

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
const COUNTDOWN = 3;

// calibration
/** taps[i] = error (ms) of the first tap matched to click i, or null if not tapped yet. */
let calib: { clicks: number[]; taps: (number | null)[]; done: boolean; result: number | null } | null = null;

function getPlayer(): SongPlayer {
  if (!player) player = new SongPlayer();
  return player;
}

function updateOffsetLabel(): void {
  offsetLabel.textContent = `${offsetMs >= 0 ? '+' : ''}${offsetMs.toFixed(0)}ms`;
}
updateOffsetLabel();

function setHint(text: string): void {
  hint.textContent = text;
}

function setState(s: State): void {
  state = s;
  scene.releaseAll();
  document.body.classList.toggle('playing', s === 'stage' || s === 'calibrate');
  if (s !== 'stage') clearPause();
  pauseBtn.hidden = s !== 'stage';
  actions.hidden = s !== 'results';
  calibActions.hidden = !(s === 'calibrate' && calib?.done);
  if (s === 'idle') setHint('끌어다 놓기 또는 오른쪽 위 "파일 열기" · "데모 곡"');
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
  info.notes = playNotes(analysis.charts[difficulty], mode);
  judge = new Judge(info.notes);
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
  if (player) void player.ctx.suspend();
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
  if (player) void player.ctx.resume();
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
    if (player) void player.ctx.resume();
  }
  if (pause.waitClock !== null) {
    const ts = player?.ctx.getOutputTimestamp?.();
    const fresh = !player || !started || (player.ctx.state === 'running' && ts?.performanceTime !== undefined && ts.performanceTime > pause.waitClock);
    if (!fresh && nowPerf - pause.waitClock < 400) return false;
    // reveal/count-in animations run on performance time: shift them by the paused span
    stageStart = nowPerf - pause.tau * 1000;
    pause = null;
    pauseBtn.hidden = false;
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

const LANE_NAMES: Record<Mode, string[]> = {
  orbit3: ['왼쪽 (저음)', '위 (중음)', '오른쪽 (고음)'],
  orbit1: ['모든 노트'],
  line4: ['1번 줄', '2번 줄', '3번 줄', '4번 줄'],
  line4v: ['1번 줄', '2번 줄', '3번 줄', '4번 줄'],
};

function renderKeysPanel(): void {
  $('keys-title').textContent = `키 설정 · ${MODE_LABEL[mode]}`;
  const binds = getBindings(mode);
  const colors = laneColors(mode);
  keysRows.replaceChildren();
  for (let l = 0; l < MODE_LANES[mode]; l++) {
    const row = document.createElement('div');
    row.className = 'key-row';
    const name = document.createElement('span');
    name.className = 'key-name';
    name.style.setProperty('--lane', colors[l]);
    name.textContent = LANE_NAMES[mode][l];
    const btn = document.createElement('button');
    btn.className = 'key-btn' + (listenLane === l ? ' listening' : '');
    btn.textContent = listenLane === l ? '누를 키를 누르세요…' : binds[l].map(codeLabel).join(' / ');
    btn.addEventListener('click', () => { listenLane = listenLane === l ? -1 : l; renderKeysPanel(); });
    row.append(name, btn);
    keysRows.append(row);
  }
  $('keys-note').textContent = listenLane >= 0 ? 'Esc: 바꾸지 않고 취소' : '바꿀 줄을 누른 뒤 원하는 키를 누릅니다. 다른 줄과 겹치면 두 줄의 키가 서로 바뀝니다.';
}

function handleKeysPanelKey(e: KeyboardEvent): void {
  if (listenLane < 0) {
    if (e.code === 'Escape') closeKeysPanel();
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
  keysPanel.hidden = false;
  renderKeysPanel();
}

function closeKeysPanel(): void {
  listenLane = -1;
  keysPanel.hidden = true;
}

$('keys').addEventListener('click', (e) => { (e.currentTarget as HTMLElement).blur(); if (keysPanel.hidden) openKeysPanel(); else closeKeysPanel(); });
const hitSoundBox = $('hitsound') as HTMLInputElement;
hitSoundBox.checked = hitSoundOn;
hitSoundBox.addEventListener('change', () => {
  hitSoundOn = hitSoundBox.checked;
  store.set('hitsound', hitSoundOn ? '1' : '0');
  hitSoundBox.blur();
});
$('keys-reset').addEventListener('click', () => { resetBindings(mode); listenLane = -1; renderKeysPanel(); });
$('keys-close').addEventListener('click', closeKeysPanel);

window.addEventListener('keydown', (e) => {
  if (!keysPanel.hidden) {
    handleKeysPanelKey(e);
    return;
  }
  if (e.repeat) return;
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
    // feedback works any time on the stage, also before the song starts
    scene.press(lane);
    if (hitSoundOn) player.hitSound(lane);
    if (!started) return;
    const t = player.songTime(e.timeStamp) - offsetMs / 1000;
    const ev = judge.press(lane, t);
    if (ev) popups.push(scene.makePopup(info, ev));
    return;
  }
  if (state === 'calibrate' && calib && player && (e.code === 'Space' || laneOfCode(mode, e.code) >= 0)) {
    e.preventDefault();
    scene.press(0); // light only: a sound here would blur the click being measured
    if (calib.done) return;
    const t = player.songTime(e.timeStamp);
    let best = 0;
    calib.clicks.forEach((c, i) => { if (Math.abs(c - t) < Math.abs(calib!.clicks[best] - t)) best = i; });
    // clicks are at least 300 ms apart, so a tap within 150 ms belongs to one click only
    if (Math.abs(t - calib.clicks[best]) < 0.15 && calib.taps[best] === null) calib.taps[best] = (t - calib.clicks[best]) * 1000;
  }
});

window.addEventListener('keyup', (e) => {
  if (state === 'stage' && info) scene.release(laneOfCode(info.mode, e.code));
  else if (state === 'calibrate' && (e.code === 'Space' || laneOfCode(mode, e.code) >= 0)) scene.release(0);
});
window.addEventListener('blur', () => {
  scene.releaseAll();
  if (state === 'stage' && started) pauseGame(); // switching windows mid-song pauses it
});
pauseBtn.addEventListener('click', () => { pauseBtn.blur(); pauseGame(); });
$('pause-resume').addEventListener('click', (e) => { (e.currentTarget as HTMLElement).blur(); resumeGame(); });
$('pause-restart').addEventListener('click', () => { clearPause(); player?.stop(); startStage(REVEAL.morph[0]); });
$('pause-results').addEventListener('click', () => toResults());
$('pause-quit').addEventListener('click', () => { clearPause(); player?.stop(); idleMessage = ''; setState('idle'); });

window.addEventListener('pointerdown', () => { void player?.resume(); });

// ---------- loop ----------

function frame(): void {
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
        setHint('소리를 켜려면 화면을 한 번 클릭하세요');
      }
    }
    let now = started ? p.songTime(nowPerf) : -LEAD_IN;
    if (started) {
      // the heard clock can jitter by a few ms between frames; never let it run backwards
      now = Math.max(now, lastNow);
      lastNow = now;
      for (const ev of judge.update(now)) popups.push(scene.makePopup(info, ev));
      if (popups.length > 40) popups = popups.slice(-40);
      const lastNote = info.notes.length ? info.notes[info.notes.length - 1].t : 0;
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
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

/** Read-only hooks used by the recording script (scripts/record) to schedule key presses. */
function debugHooks() {
  return {
    get state() { return state; },
    get started() { return started; },
    get stageStartPerf() { return stageStart; },
    get notes() { return info?.notes.map((n) => ({ t: n.t, lane: n.lane })) ?? []; },
    get mode() { return info?.mode; },
    songTime: () => player?.songTime() ?? 0,
    perfAtSongTime: (t: number) => {
      // inverse of songTime(): performance.now() value at which song time t is heard
      const p = player!;
      const probe = performance.now();
      return probe + (t - p.songTime(probe)) * 1000;
    },
    summary: () => judge?.summary(),
    analysis: () => analysis && { bpm: analysis.bpm, onsets: analysis.onsets.length, beats: analysis.beats.length, timings: analysis.timings, duration: analysis.duration },
  };
}
(window as unknown as { __bm: unknown }).__bm = debugHooks();
