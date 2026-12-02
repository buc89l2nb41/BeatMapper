import { downmix, type AnalysisResult } from './analysis/index';
import type { Difficulty } from './analysis/chart';
import { isOneKey, Judge, MODE_LABEL, MODES, playNotes, type Mode, type PlayNote } from './game/judge';
import { REVEAL_END, Scene, type NoteShape, type Popup, type SongInfo } from './game/scene';

/**
 * Mode picker: a grid of cards, each a live miniature of the real game screen playing a stretch of the
 * demo song by itself, so the modes can be compared at a glance before picking one.
 */

const BLURB: Record<Mode, string> = {
  orbit3: '원 둘레로 오는 노트 · 세 방향',
  orbit1: '키 하나로 박자만',
  line4v: '위에서 떨어지는 네 줄',
  drum2: '둥 · 탁 두 소리',
  path1: '돌면서 다음 칸 밟기',
  slash2: '날아오는 노트 베기',
  deck6: '다가오는 여섯 레인',
};

/** The stretch of the demo song each card loops (s). */
const SEG_FROM = 8;
const SEG_TO = 22;
const PRE = 1.2;
const FRAME_MS = 33;

export interface PickerDeps {
  current(): Mode;
  choose(mode: Mode): void;
  difficulty(): Difficulty;
  shape(): NoteShape;
  touchUI(): boolean;
}

interface Card {
  mode: Mode;
  el: HTMLElement;
  canvas: HTMLCanvasElement;
  scene: Scene | null;
  info: SongInfo | null;
  judge: Judge | null;
  popups: Popup[];
  t0: number;
  /** Lanes lit by the autoplay and when to let them go (song time). */
  lit: { lane: number; until: number }[];
  lastRoll: Map<PlayNote, number>;
  visible: boolean;
}

let demo: Promise<AnalysisResult> | null = null;

/** Decodes and analyses the demo song once, off the main thread, without needing a user gesture. */
function demoAnalysis(): Promise<AnalysisResult> {
  demo ??= (async () => {
    const res = await fetch('demo/orbit-124.wav');
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const bytes = await res.arrayBuffer();
    const off = new OfflineAudioContext(1, 1, 44100);
    const buf = await off.decodeAudioData(bytes);
    const channels: Float32Array[] = [];
    for (let c = 0; c < buf.numberOfChannels; c++) channels.push(buf.getChannelData(c));
    const samples = Float32Array.from(downmix(channels));
    const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
    try {
      return await new Promise<AnalysisResult>((resolve, reject) => {
        worker.onmessage = (e) => (e.data.ok ? resolve(e.data.result) : reject(new Error(e.data.error)));
        worker.onerror = (e) => reject(new Error(e.message));
        worker.postMessage({ samples, sampleRate: buf.sampleRate }, [samples.buffer]);
      });
    } finally {
      worker.terminate();
    }
  })();
  demo.catch(() => { demo = null; });
  return demo;
}

export function createModePicker(root: HTMLElement, deps: PickerDeps): { open(): void; close(): void; readonly isOpen: boolean } {
  const grid = root.querySelector<HTMLElement>('.picker-grid')!;
  const status = root.querySelector<HTMLElement>('.picker-status')!;
  let an: AnalysisResult | null = null;
  let raf = 0;
  let lastDraw = 0;

  const cards: Card[] = MODES.map((mode) => {
    // a div, not a button: buttons size an aspect-ratio canvas badly inside a grid
    const el = document.createElement('div');
    el.className = 'mode-card';
    el.tabIndex = 0;
    el.setAttribute('role', 'button');
    el.dataset.mode = mode;
    el.innerHTML = `<span class="mc-view"><canvas></canvas></span><span class="mc-name"></span><span class="mc-blurb"></span>`;
    el.querySelector('.mc-name')!.textContent = MODE_LABEL[mode];
    el.querySelector('.mc-blurb')!.textContent = BLURB[mode];
    el.addEventListener('click', () => { deps.choose(mode); close(); });
    el.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); deps.choose(mode); close(); } });
    grid.appendChild(el);
    return { mode, el, canvas: el.querySelector('canvas')!, scene: null, info: null, judge: null, popups: [], t0: 0, lit: [], lastRoll: new Map(), visible: false };
  });

  const io = new IntersectionObserver((entries) => {
    for (const e of entries) {
      const c = cards.find((x) => x.el === e.target);
      if (c) c.visible = e.isIntersecting;
    }
  }, { root: grid });
  for (const c of cards) io.observe(c.el);

  /** (Re)starts a card's loop with fresh notes for the current difficulty. */
  function restart(c: Card, perf: number): void {
    if (!an) return;
    const d = deps.difficulty();
    const chart = isOneKey(c.mode) && an.oneKey ? an.oneKey[d] : an.charts[d];
    const notes = playNotes(chart, c.mode, d, 60 / Math.max(40, an.bpm || 120)).filter((n) => n.t >= SEG_FROM && n.t < SEG_TO);
    c.info = { an, fileName: '', decodeMs: 0, difficulty: d, mode: c.mode, notes };
    c.judge = new Judge(notes);
    c.popups = [];
    c.lit = [];
    c.lastRoll.clear();
    c.t0 = perf;
    c.scene?.releaseAll();
  }

  /** Plays every note perfectly as it arrives. */
  function autoplay(c: Card, now: number): void {
    const { judge, info, scene } = c;
    if (!judge || !info || !scene) return;
    const light = (n: PlayNote, until: number) => {
      for (let l = n.lane; l < n.lane + n.w; l++) { scene.press(l); c.lit.push({ lane: l, until }); }
    };
    for (const n of info.notes) {
      if (n.t > now) break;
      if (n.kind === 'roll') {
        if (now < n.end && now - (c.lastRoll.get(n) ?? -1) > 0.09) {
          n.rollHits++;
          c.lastRoll.set(n, now);
          light(n, now + 0.05);
        }
        continue;
      }
      if (n.judged) {
        if (n.kind === 'hold' && n.tail === 'holding' && n.rel && now >= n.end) {
          const ev = judge.release(n.lane, n.end);
          if (ev) c.popups.push(scene.makePopup(info, ev));
        }
        continue;
      }
      c.popups.push(scene.makePopup(info, judge.judgeNote(n, n.t)));
      light(n, n.kind === 'hold' ? n.end : n.t + 0.1);
    }
    for (const ev of judge.update(now)) c.popups.push(scene.makePopup(info, ev));
    if (c.popups.length > 12) c.popups = c.popups.slice(-12);
    c.lit = c.lit.filter((x) => {
      if (now < x.until) return true;
      if (!c.lit.some((y) => y !== x && y.lane === x.lane && now < y.until)) scene.release(x.lane);
      return false;
    });
  }

  function frame(perf: number): void {
    raf = requestAnimationFrame(frame);
    if (!an || perf - lastDraw < FRAME_MS) return;
    lastDraw = perf;
    const sw = window.innerWidth;
    const sh = window.innerHeight;
    for (const c of cards) {
      if (!c.visible) continue;
      if (!c.scene) {
        c.scene = new Scene(c.canvas, true);
        restart(c, perf);
      }
      const scene = c.scene;
      scene.shape = deps.shape();
      scene.touchUI = deps.touchUI();
      const cw = c.canvas.clientWidth;
      const ch = c.canvas.clientHeight;
      if (cw < 4 || ch < 4) continue;
      scene.setView(sw, sh, cw, ch);
      let now = SEG_FROM - PRE + (perf - c.t0) / 1000;
      if (now > SEG_TO + 0.8 || c.info?.difficulty !== deps.difficulty()) {
        restart(c, perf);
        now = SEG_FROM - PRE;
      }
      autoplay(c, now);
      if (c.info && c.judge) scene.drawStage(c.info, REVEAL_END + 60, now, c.judge, c.popups, null);
    }
  }

  function mark(): void {
    const cur = deps.current();
    for (const c of cards) c.el.classList.toggle('selected', c.mode === cur);
    // previews keep the real screen's shape
    grid.style.setProperty('--card-ratio', `${window.innerWidth} / ${window.innerHeight}`);
    grid.classList.toggle('portrait', window.innerHeight > window.innerWidth);
  }

  function open(): void {
    if (!root.hidden) return;
    root.hidden = false;
    mark();
    cards.find((c) => c.mode === deps.current())?.el.scrollIntoView({ block: 'nearest' });
    if (!an) {
      status.textContent = '미리보기를 준비하는 중…';
      status.hidden = false;
      demoAnalysis().then((r) => {
        an = r;
        status.hidden = true;
      }).catch((err) => {
        status.textContent = `미리보기를 만들지 못했습니다 (${String((err as Error).message ?? err)}). 모드는 그대로 고를 수 있습니다.`;
      });
    }
    lastDraw = 0;
    raf = requestAnimationFrame(frame);
  }

  function close(): void {
    if (root.hidden) return;
    root.hidden = true;
    cancelAnimationFrame(raf);
  }

  root.querySelector('.picker-close')!.addEventListener('click', close);
  root.addEventListener('click', (e) => { if (e.target === root) close(); });
  window.addEventListener('resize', () => { if (!root.hidden) mark(); });

  return { open, close, get isOpen() { return !root.hidden; } };
}
