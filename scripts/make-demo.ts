/**
 * Writes public/demo/orbit-124.wav: a ~50 s demo song synthesized entirely from code
 * (no samples, no third-party audio). The generated audio is dedicated to the public domain (CC0).
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { encodeWav, Mixer } from '../src/synth/synth';

const BPM = 124;
const BEAT = 60 / BPM;
const BAR = BEAT * 4;
const START = 0.6;
const BARS = 25;
const m = new Mixer(START + BARS * BAR + 2.5, 44100, 2024);

const CHORDS = [
  [57, 60, 64], // Am
  [53, 57, 60], // F
  [48, 52, 55], // C
  [55, 59, 62], // G
];
// One-bar lead motifs in 16th-note steps: [step, midi, lengthInSteps]
const MOTIF_A: [number, number, number][] = [[0, 76, 2], [3, 79, 1], [4, 81, 2], [6, 79, 2], [8, 76, 3], [11, 74, 1], [12, 72, 4]];
const MOTIF_B: [number, number, number][] = [[0, 72, 2], [2, 74, 2], [4, 76, 3], [7, 79, 1], [8, 81, 2], [10, 84, 2], [12, 81, 2], [14, 79, 2]];
const S16 = BEAT / 4;

for (let bar = 0; bar < BARS; bar++) {
  const t0 = START + bar * BAR;
  const chord = CHORDS[bar % 4];
  const intro = bar < 4;
  const verse = bar >= 4 && bar < 12;
  const brk = bar >= 12 && bar < 16;
  const drop = bar >= 16 && bar < 24;
  const outro = bar === 24;

  // pad
  m.pad(t0, chord.map((x) => x + 12), BAR, intro || brk ? 0.05 : 0.035, intro ? 0.5 : 0.08);

  for (let b = 0; b < 4; b++) {
    const t = t0 + b * BEAT;
    if (intro) {
      m.hat(t + BEAT / 2, 0.1);
      if (bar === 3) m.kick(t, 0.8);
    }
    if (verse || drop) {
      if (b === 0 || b === 2 || (drop && b === 3 && bar % 2 === 1)) m.kick(t);
      if (b === 1 || b === 3) m.snare(t);
      m.hat(t, 0.1);
      m.hat(t + BEAT / 2, 0.16, drop && b === 3);
      if (drop) { m.hat(t + BEAT / 4, 0.06); m.hat(t + (3 * BEAT) / 4, 0.06); }
      m.bass(t, chord[0] - 12, BEAT * 0.45);
      m.bass(t + BEAT / 2, chord[0] - (b === 3 ? 5 : 12), BEAT * 0.4, 0.24);
    }
    if (brk) {
      if (b === 3) m.snare(t, 0.35);
      if (bar === 15) m.snare(t + BEAT / 2, 0.25 + 0.05 * b);
    }
  }
  if (brk) {
    // held notes in the break: long notes in the chart
    m.swell(t0, chord[2] + 24, BEAT * 2.5, 0.13);
  }
  if (drop) {
    const motif = bar % 2 === 0 ? MOTIF_A : MOTIF_B;
    for (const [step, midi, len] of motif) {
      m.lead(t0 + step * S16, midi + (chord[0] === 53 ? -4 : chord[0] === 48 ? -2 : 0), len * S16, 0.15);
    }
  }
  if (outro) {
    m.kick(t0, 1);
    m.pad(t0, chord, BAR * 1.5, 0.06, 0.05);
  }
}

mkdirSync('public/demo', { recursive: true });
const samples = m.normalize(0.9);
writeFileSync('public/demo/orbit-124.wav', encodeWav(samples, m.sr));
console.log(`public/demo/orbit-124.wav ${(samples.length / m.sr).toFixed(1)} s`);
