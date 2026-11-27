import { analyze } from './analysis/index';

self.onmessage = (e: MessageEvent<{ samples: Float32Array; sampleRate: number }>) => {
  const { samples, sampleRate } = e.data;
  try {
    const result = analyze(samples, sampleRate);
    (self as unknown as Worker).postMessage({ ok: true, result }, [result.wave.buffer, result.novelty.buffer]);
  } catch (err) {
    (self as unknown as Worker).postMessage({ ok: false, error: String(err) });
  }
};
