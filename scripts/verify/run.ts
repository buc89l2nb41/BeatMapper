/**
 * Measures the analysis pipeline against synthetic tracks with known beats/onsets.
 * Writes docs/verify/results.json and docs/verify/results.md.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { analyze } from '../../src/analysis/index';
import { baselineAnalyze } from '../../src/analysis/baseline';
import { encodeWav } from '../../src/synth/synth';
import { fMeasure, median, type FScore } from './metrics';
import { makeLongTrack, makeTracks } from './tracks';

const ONSET_TOL = 0.05;
const ONSET_TOL_STRICT = 0.025;
const BEAT_TOL = 0.07;
const RUNS = 5;

interface Row {
  name: string;
  desc: string;
  duration: number;
  hardCase: boolean;
  trueBpm: string;
  main: { onset: FScore; onsetStrict: FScore; beat: FScore; bpm: number; tempoErrPct: number; ms: number };
  base: { onset: FScore; onsetStrict: FScore; beat: FScore; bpm: number; tempoErrPct: number; ms: number };
}

function tempoError(curve: { t: number; bpm: number }[], bpmAt: (t: number) => number, t0: number, t1: number): number {
  const pts = curve.filter((p) => p.t >= t0 && p.t <= t1);
  const use = pts.length ? pts : curve;
  return (use.reduce((s, p) => s + Math.abs(p.bpm - bpmAt(p.t)) / bpmAt(p.t), 0) / use.length) * 100;
}

function timeIt<T>(fn: () => T): { value: T; ms: number } {
  const times: number[] = [];
  let value!: T;
  for (let i = 0; i < RUNS; i++) {
    const t = performance.now();
    value = fn();
    times.push(performance.now() - t);
  }
  return { value, ms: median(times) };
}

const pct = (x: number) => (x * 100).toFixed(1);

function main(): void {
  const tracks = makeTracks();
  const rows: Row[] = [];
  const dumpWav = process.argv.includes('--wav');
  if (dumpWav) mkdirSync('docs/verify/wav', { recursive: true });

  for (const tr of tracks) {
    if (dumpWav) writeFileSync(`docs/verify/wav/${tr.name}.wav`, encodeWav(tr.samples, tr.sr));
    const duration = tr.samples.length / tr.sr;
    const m = timeIt(() => analyze(tr.samples, tr.sr));
    const b = timeIt(() => baselineAnalyze(tr.samples, tr.sr));
    const t0 = tr.beats[0];
    const t1 = tr.beats[tr.beats.length - 1];
    const res = m.value;
    const bl = b.value;
    rows.push({
      name: tr.name,
      desc: tr.desc,
      duration,
      hardCase: !!tr.hardCase,
      trueBpm: tr.constantTempo ? String(tr.bpmAt(0)) : `${tr.bpmAt(0)}→${tr.bpmAt(duration)}`,
      main: {
        onset: fMeasure(res.onsets.map((o) => o.t), tr.onsets, ONSET_TOL),
        onsetStrict: fMeasure(res.onsets.map((o) => o.t), tr.onsets, ONSET_TOL_STRICT),
        beat: fMeasure(res.beats, tr.beats, BEAT_TOL),
        bpm: res.bpm,
        tempoErrPct: tempoError(res.tempoCurve, tr.bpmAt, t0, t1),
        ms: m.ms,
      },
      base: {
        onset: fMeasure(bl.onsets, tr.onsets, ONSET_TOL),
        onsetStrict: fMeasure(bl.onsets, tr.onsets, ONSET_TOL_STRICT),
        beat: fMeasure(bl.beats, tr.beats, BEAT_TOL),
        bpm: bl.bpm,
        tempoErrPct: tempoError([{ t: (t0 + t1) / 2, bpm: bl.bpm }, ...res.tempoCurve.map((p) => ({ t: p.t, bpm: bl.bpm }))], tr.bpmAt, t0, t1),
        ms: b.ms,
      },
    });
  }

  const long = makeLongTrack();
  const longRun = timeIt(() => analyze(long.samples, long.sr));

  const cpu = os.cpus();
  const env = {
    date: new Date().toISOString().slice(0, 10),
    cpu: cpu[0]?.model.trim(),
    threads: cpu.length,
    ramGB: Math.round(os.totalmem() / 2 ** 30),
    os: `${os.type()} ${os.release()}`,
    node: process.version,
    runsPerTrack: RUNS,
  };

  const main = rows.filter((r) => !r.hardCase);
  const avg = (sel: (r: Row) => number, list = main) => list.reduce((s, r) => s + sel(r), 0) / list.length;
  const summary = {
    tracks: main.length,
    main: {
      onsetF: avg((r) => r.main.onset.f),
      onsetStrictF: avg((r) => r.main.onsetStrict.f),
      beatF: avg((r) => r.main.beat.f),
      tempoErrPct: avg((r) => r.main.tempoErrPct),
      onsetMeanErrMs: avg((r) => r.main.onset.meanErrMs),
    },
    base: {
      onsetF: avg((r) => r.base.onset.f),
      onsetStrictF: avg((r) => r.base.onsetStrict.f),
      beatF: avg((r) => r.base.beat.f),
      tempoErrPct: avg((r) => r.base.tempoErrPct),
    },
    long: { seconds: long.duration, ms: longRun.ms, realtimeRatio: longRun.ms / (long.duration * 1000), timings: longRun.value.timings },
  };

  mkdirSync('docs/verify', { recursive: true });
  writeFileSync('docs/verify/results.json', JSON.stringify({ env, tolerances: { onsetMs: ONSET_TOL * 1000, onsetStrictMs: ONSET_TOL_STRICT * 1000, beatMs: BEAT_TOL * 1000 }, summary, rows }, null, 2));

  const L: string[] = [];
  L.push(`# 검증 결과`, '');
  L.push(`- 날짜: ${env.date}`);
  L.push(`- 환경: ${env.cpu} (${env.threads} 스레드), RAM ${env.ramGB}GB, ${env.os}, Node ${env.node}`);
  L.push(`- 허용 오차: 온셋 ±${ONSET_TOL * 1000}ms (엄격 ±${ONSET_TOL_STRICT * 1000}ms), 비트 ±${BEAT_TOL * 1000}ms. 시간은 트랙마다 ${RUNS}번 돌린 중앙값입니다.`);
  L.push(`- 평균은 약점 확인용 트랙(soft_pad_80)을 뺀 ${main.length}곡 기준입니다.`, '');
  L.push('## 요약', '');
  L.push('| 방식 | 온셋 F (±50ms) | 온셋 F (±25ms) | 비트 F (±70ms) | 템포 오차 |', '|---|---|---|---|---|');
  L.push(`| Beat Mapper (spectral flux + DP 비트 추적) | ${pct(summary.main.onsetF)}% | ${pct(summary.main.onsetStrictF)}% | ${pct(summary.main.beatF)}% | ${summary.main.tempoErrPct.toFixed(2)}% |`);
  L.push(`| 대조군 (에너지 임계값 + 고정 그리드) | ${pct(summary.base.onsetF)}% | ${pct(summary.base.onsetStrictF)}% | ${pct(summary.base.beatF)}% | ${summary.base.tempoErrPct.toFixed(2)}% |`, '');
  L.push(`3분(180초) 합성 곡 분석 시간: ${summary.long.ms.toFixed(0)}ms (곡 길이의 ${(summary.long.realtimeRatio * 100).toFixed(2)}%)`, '');
  L.push('## 트랙별', '');
  L.push('| 트랙 | 정답 BPM | 온셋 F (대조군) | 비트 F (대조군) | 추정 BPM (대조군) | 템포 오차 (대조군) | 온셋 평균 오차 | 분석 시간 |');
  L.push('|---|---|---|---|---|---|---|---|');
  for (const r of rows) {
    L.push(`| ${r.name}${r.hardCase ? ' *' : ''} | ${r.trueBpm} | ${pct(r.main.onset.f)}% (${pct(r.base.onset.f)}%) | ${pct(r.main.beat.f)}% (${pct(r.base.beat.f)}%) | ${r.main.bpm.toFixed(1)} (${r.base.bpm}) | ${r.main.tempoErrPct.toFixed(2)}% (${r.base.tempoErrPct.toFixed(2)}%) | ${r.main.onset.meanErrMs.toFixed(1)}ms | ${r.main.ms.toFixed(0)}ms / ${r.duration.toFixed(0)}s |`);
  }
  L.push('', '\\* 약점 확인용 트랙이라 평균에서 뺐습니다.', '');
  L.push('## 트랙 설명', '');
  for (const r of rows) L.push(`- \`${r.name}\`: ${r.desc}`);
  writeFileSync('docs/verify/results.md', L.join('\n') + '\n');
  console.log(L.join('\n'));
}

main();
