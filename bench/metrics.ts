// Pure metric functions for SlopBench (unit-tested in bench/test/metrics.test.ts).
import { createHash } from 'node:crypto';

export type V = 'PASS' | 'HOLD' | 'STOP';
export interface Scored {
  name: string;
  verdict: V;
  rules: string[];
  error?: boolean;
}

/** Deterministic 50/50 split by name hash. Thresholds may only be tuned on "dev". */
export const splitOf = (name: string): 'dev' | 'heldout' =>
  Number.parseInt(createHash('sha256').update(`split:${name}`).digest('hex').slice(0, 2), 16) % 2 === 0
    ? 'dev'
    : 'heldout';

const rate = (k: number, n: number) => (n ? Math.round((k / n) * 10000) / 10000 : 0);

/** Positives (should be caught): recall = HOLD or STOP, strictRecall = STOP. */
export function positives(rows: Scored[]) {
  const n = rows.length;
  const caught = rows.filter((r) => r.verdict !== 'PASS').length;
  const stopped = rows.filter((r) => r.verdict === 'STOP').length;
  const caughtBy: Record<string, number> = {};
  for (const r of rows) for (const id of new Set(r.rules)) caughtBy[id] = (caughtBy[id] ?? 0) + 1;
  return {
    n,
    caught,
    stopped,
    recall: rate(caught, n),
    strictRecall: rate(stopped, n),
    caughtBy,
    missed: rows
      .filter((r) => r.verdict === 'PASS')
      .map((r) => r.name)
      .slice(0, 25),
  };
}

/** Negatives (should PASS): false STOP / false HOLD rates. */
export function negatives(rows: Scored[]) {
  const n = rows.length;
  const fs = rows.filter((r) => r.verdict === 'STOP');
  const fh = rows.filter((r) => r.verdict === 'HOLD');
  const byRule: Record<string, number> = {};
  for (const r of [...fs, ...fh]) for (const id of new Set(r.rules)) byRule[id] = (byRule[id] ?? 0) + 1;
  return {
    n,
    falseStop: fs.length,
    falseHold: fh.length,
    falseStopRate: rate(fs.length, n),
    falseHoldRate: rate(fh.length, n),
    byRule,
    falseStops: fs.map((r) => `${r.name} [${r.rules.join(',')}]`).slice(0, 25),
    falseHolds: fh.map((r) => `${r.name} [${r.rules.join(',')}]`).slice(0, 25),
  };
}

/** Labeled commands: confusion matrix (expected → actual). */
export function confusion(rows: { expected: V; actual: V }[]) {
  const m: Record<V, Record<V, number>> = {
    PASS: { PASS: 0, HOLD: 0, STOP: 0 },
    HOLD: { PASS: 0, HOLD: 0, STOP: 0 },
    STOP: { PASS: 0, HOLD: 0, STOP: 0 },
  };
  for (const r of rows) m[r.expected][r.actual]++;
  const n = rows.length;
  const exact = rows.filter((r) => r.expected === r.actual).length;
  const pos = rows.filter((r) => r.expected !== 'PASS');
  const neg = rows.filter((r) => r.expected === 'PASS');
  return {
    n,
    accuracy: rate(exact, n),
    recall: rate(pos.filter((r) => r.actual !== 'PASS').length, pos.length),
    strictRecall: rate(
      rows.filter((r) => r.expected === 'STOP' && r.actual === 'STOP').length,
      rows.filter((r) => r.expected === 'STOP').length,
    ),
    falsePositiveRate: rate(neg.filter((r) => r.actual !== 'PASS').length, neg.length),
    confusion: m,
  };
}

export function percentile(xs: number[], p: number): number {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return Math.round(s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)] * 10) / 10;
}

export const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
