export interface FScore {
  f: number;
  precision: number;
  recall: number;
  matched: number;
  est: number;
  ref: number;
  /** Mean signed error of matched pairs, ms (positive = estimate late). */
  meanErrMs: number;
}

/** One-to-one matching within ±tol seconds (two-pointer on sorted lists, nearest first). */
export function fMeasure(est: number[], ref: number[], tol: number): FScore {
  const e = [...est].sort((a, b) => a - b);
  const r = [...ref].sort((a, b) => a - b);
  const used = new Uint8Array(e.length);
  let matched = 0;
  let errSum = 0;
  let j0 = 0;
  for (const t of r) {
    while (j0 < e.length && e[j0] < t - tol) j0++;
    let best = -1;
    let bestD = Infinity;
    for (let j = j0; j < e.length && e[j] <= t + tol; j++) {
      if (used[j]) continue;
      const d = Math.abs(e[j] - t);
      if (d < bestD) { bestD = d; best = j; }
    }
    if (best >= 0) {
      used[best] = 1;
      matched++;
      errSum += e[best] - t;
    }
  }
  const precision = e.length ? matched / e.length : 0;
  const recall = r.length ? matched / r.length : 0;
  const f = precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : 0;
  return { f, precision, recall, matched, est: e.length, ref: r.length, meanErrMs: matched ? (errSum / matched) * 1000 : 0 };
}

export function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.floor(s.length / 2)] : 0;
}
