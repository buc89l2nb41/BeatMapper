import { Mixer, rampBeats } from '../../src/synth/synth';
import { rng } from '../../src/analysis/util';

export interface TestTrack {
  name: string;
  desc: string;
  sr: number;
  samples: Float32Array;
  /** Ground-truth beat times (s). */
  beats: number[];
  /** Ground-truth onset times (s), merged within 30 ms. */
  onsets: number[];
  /** True tempo at time t. */
  bpmAt: (t: number) => number;
  /** Whether the track has one constant tempo. */
  constantTempo: boolean;
  /** Excluded from the main averages (kept as a known weak case). */
  hardCase?: boolean;
}

const SR = 44100;

/** Human-like timing: every hit is shifted by N(0, JITTER_MS) and gets a random velocity. */
const JITTER_MS = 6;
let humanRand: () => number = rng(0);
function setHuman(seed: number): void { humanRand = rng(seed * 7919 + 13); }
function jit(t: number): number {
  const u = Math.max(1e-9, humanRand());
  const v = humanRand();
  return t + (JITTER_MS / 1000) * Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}
function vel(g: number): number { return g * (0.7 + 0.3 * humanRand()); }

function mergeOnsets(times: number[], tol = 0.03): number[] {
  const s = [...times].sort((a, b) => a - b);
  const out: number[] = [];
  for (const t of s) if (!out.length || t - out[out.length - 1] > tol) out.push(t);
  return out;
}

function evenBeats(bpm: number, duration: number, start = 0.5): number[] {
  const out: number[] = [];
  for (let t = start; t < duration - 0.05; t += 60 / bpm) out.push(t);
  return out;
}

/** Times halfway between consecutive beats (8th-note offbeats). */
function offbeats(beats: number[]): number[] {
  const out: number[] = [];
  for (let i = 0; i + 1 < beats.length; i++) out.push((beats[i] + beats[i + 1]) / 2);
  return out;
}

interface DrumOpts {
  syncopate?: boolean;
  hatGain?: number;
}

function drums(m: Mixer, beats: number[], ev: number[], opts: DrumOpts = {}): void {
  const off = offbeats(beats);
  beats.forEach((b, i) => {
    const pos = i % 4;
    let t = jit(b);
    if (pos === 0 || pos === 2) { m.kick(t, vel(0.9)); ev.push(t); }
    if (pos === 1 || pos === 3) { t = jit(b); m.snare(t, vel(0.5)); ev.push(t); }
    if (!opts.syncopate) { t = jit(b); m.hat(t, vel(opts.hatGain ?? 0.16)); ev.push(t); }
  });
  off.forEach((b, i) => {
    let t = jit(b);
    m.hat(t, vel(opts.hatGain ?? 0.16), opts.syncopate && i % 4 === 3);
    ev.push(t);
    if (opts.syncopate && i % 4 === 1) { t = jit(b); m.kick(t, vel(0.7)); ev.push(t); }
  });
}

const CHORDS = [
  [57, 60, 64], // Am
  [53, 57, 60], // F
  [48, 52, 55], // C
  [55, 59, 62], // G
];

function music(m: Mixer, beats: number[], ev: number[], seed: number): void {
  const r = rng(seed);
  const off = offbeats(beats);
  const scale = [69, 72, 74, 76, 79, 81, 84];
  for (let bar = 0; bar * 4 < beats.length - 1; bar++) {
    const chord = CHORDS[bar % 4];
    const b0 = beats[bar * 4];
    const bEnd = beats[Math.min(beats.length - 1, bar * 4 + 4)];
    m.pad(b0, chord.map((x) => x + 12), Math.max(0.3, bEnd - b0), 0.03, 0.05);
    for (let k = 0; k < 4 && bar * 4 + k < beats.length; k++) {
      const i = bar * 4 + k;
      const t = beats[i];
      const len = (off[i] ?? t + 0.25) - t;
      let h = jit(t);
      m.bass(h, chord[0] - 12, len * 0.9, vel(0.32));
      ev.push(h);
      if (off[i] !== undefined) { h = jit(off[i]); m.bass(h, chord[0] - 12, len * 0.9, vel(0.22)); ev.push(h); }
      if (r() < 0.55) { h = jit(t); m.lead(h, scale[Math.floor(r() * scale.length)], len * 1.6, vel(0.16)); ev.push(h); }
      if (off[i] !== undefined && r() < 0.35) { h = jit(off[i]); m.lead(h, scale[Math.floor(r() * scale.length)], len, vel(0.16)); ev.push(h); }
    }
  }
}

function constTrack(name: string, desc: string, bpm: number, dur: number, build: (m: Mixer, beats: number[], ev: number[]) => void, seed: number, hardCase = false): TestTrack {
  const m = new Mixer(dur, SR, seed);
  setHuman(seed);
  const beats = evenBeats(bpm, dur);
  const ev: number[] = [];
  build(m, beats, ev);
  return { name, desc, sr: SR, samples: m.normalize(), beats, onsets: mergeOnsets(ev), bpmAt: () => bpm, constantTempo: true, hardCase };
}

export function makeTracks(): TestTrack[] {
  const tracks: TestTrack[] = [];

  tracks.push(constTrack('click_120', '메트로놈 클릭 120 BPM, 30초', 120, 30, (m, beats, ev) => {
    beats.forEach((t, i) => { m.click(t, i % 4 === 0 ? 0.7 : 0.45, i % 4 === 0 ? 2000 : 1500); ev.push(t); });
  }, 1));

  tracks.push(constTrack('drums_100', '킥·스네어·하이햇 8비트 100 BPM, 30초', 100, 30, (m, beats, ev) => drums(m, beats, ev), 2));

  tracks.push(constTrack('mix_128', '드럼 + 베이스 + 패드 + 리드 128 BPM, 40초', 128, 40, (m, beats, ev) => {
    drums(m, beats, ev);
    music(m, beats, ev, 33);
  }, 3));

  tracks.push(constTrack('sync_noise_95', '당김음 킥 + 오프비트 하이햇 + 분홍 잡음 95 BPM, 30초', 95, 30, (m, beats, ev) => {
    drums(m, beats, ev, { syncopate: true });
    m.noise(0.05);
  }, 4));

  tracks.push(constTrack('mix_150', '빠른 곡: 드럼 + 베이스 + 리드 150 BPM, 30초', 150, 30, (m, beats, ev) => {
    drums(m, beats, ev);
    music(m, beats, ev, 55);
  }, 5));

  // Tempo ramp: 90 -> 140 BPM over 30 s, then constant.
  {
    const dur = 40;
    const m = new Mixer(dur, SR, 6);
    setHuman(6);
    const beats = rampBeats(90, 140, 30, dur - 0.05);
    const ev: number[] = [];
    drums(m, beats, ev);
    music(m, beats, ev, 66);
    tracks.push({
      name: 'ramp_90_140', desc: '템포가 30초 동안 90→140 BPM으로 점점 빨라짐, 40초', sr: SR, samples: m.normalize(),
      beats, onsets: mergeOnsets(ev), constantTempo: false,
      bpmAt: (t) => 90 + 50 * Math.min(1, Math.max(0, (t - 0.5) / 29.5)),
    });
  }

  // Tempo step: 100 BPM then 130 BPM from the beat nearest 20 s.
  {
    const dur = 40;
    const m = new Mixer(dur, SR, 7);
    setHuman(7);
    const a = evenBeats(100, 20);
    const last = a[a.length - 1];
    const beats = [...a];
    for (let t = last + 60 / 130; t < dur - 0.05; t += 60 / 130) beats.push(t);
    const ev: number[] = [];
    drums(m, beats, ev);
    music(m, beats, ev, 77);
    tracks.push({
      name: 'step_100_130', desc: '20초에서 100→130 BPM으로 갑자기 바뀜, 40초', sr: SR, samples: m.normalize(),
      beats, onsets: mergeOnsets(ev), constantTempo: false, bpmAt: (t) => (t <= last ? 100 : 130),
    });
  }

  // Weak beat: slow-attack pads and a soft melody, no drums.
  tracks.push(constTrack('soft_pad_80', '드럼 없이 느린 패드 + 약한 멜로디 80 BPM, 30초 (약점 확인용)', 80, 30, (m, beats, ev) => {
    const r = rng(88);
    for (let bar = 0; bar * 4 < beats.length - 1; bar++) {
      const b0 = beats[bar * 4];
      const bEnd = beats[Math.min(beats.length - 1, bar * 4 + 4)];
      m.pad(b0, CHORDS[bar % 4], bEnd - b0, 0.07, 0.4);
      ev.push(b0);
      for (let k = 0; k < 4 && bar * 4 + k < beats.length - 1; k++) {
        const t = beats[bar * 4 + k];
        if (r() < 0.6) { const h = jit(t); m.pad(h, [CHORDS[bar % 4][k % 3] + 24], 60 / 80, vel(0.05), 0.08); ev.push(h); }
      }
    }
  }, 8, true));

  return tracks;
}

/** A 3-minute full mix used only for analysis-time measurement. */
export function makeLongTrack(): { samples: Float32Array; sr: number; duration: number } {
  const dur = 180;
  const m = new Mixer(dur, SR, 9);
  setHuman(9);
  const beats = evenBeats(124, dur);
  const ev: number[] = [];
  drums(m, beats, ev);
  music(m, beats, ev, 99);
  return { samples: m.normalize(), sr: SR, duration: dur };
}
