import { describe, expect, it } from 'vitest';
import { confusion, negatives, percentile, positives, splitOf } from '../metrics.ts';

describe('SlopBench metrics', () => {
  it('positives: recall counts HOLD+STOP, strict counts STOP', () => {
    const r = positives([
      { name: 'a', verdict: 'STOP', rules: ['SS-PKG-001'] },
      { name: 'b', verdict: 'HOLD', rules: ['SS-PKG-005'] },
      { name: 'c', verdict: 'PASS', rules: [] },
      { name: 'd', verdict: 'STOP', rules: ['SS-PKG-001', 'SS-PKG-002'] },
    ]);
    expect(r).toMatchObject({ n: 4, recall: 0.75, strictRecall: 0.5, caughtBy: { 'SS-PKG-001': 2, 'SS-PKG-002': 1, 'SS-PKG-005': 1 }, missed: ['c'] });
  });
  it('negatives: false STOP/HOLD rates', () => {
    const r = negatives([
      { name: 'a', verdict: 'PASS', rules: [] },
      { name: 'b', verdict: 'HOLD', rules: ['X'] },
      { name: 'c', verdict: 'PASS', rules: [] },
      { name: 'd', verdict: 'PASS', rules: [] },
    ]);
    expect(r).toMatchObject({ n: 4, falseStop: 0, falseHold: 1, falseStopRate: 0, falseHoldRate: 0.25 });
  });
  it('confusion matrix and derived rates', () => {
    const c = confusion([
      { expected: 'STOP', actual: 'STOP' },
      { expected: 'STOP', actual: 'HOLD' },
      { expected: 'HOLD', actual: 'PASS' },
      { expected: 'PASS', actual: 'PASS' },
      { expected: 'PASS', actual: 'HOLD' },
    ]);
    expect(c.accuracy).toBe(0.4);
    expect(c.recall).toBe(0.6667);
    expect(c.strictRecall).toBe(0.5);
    expect(c.falsePositiveRate).toBe(0.5);
    expect(c.confusion.STOP.HOLD).toBe(1);
  });
  it('percentile and split are deterministic', () => {
    expect(percentile([5, 1, 3, 2, 4], 50)).toBe(3);
    expect(percentile([1, 2, 3, 4, 100], 95)).toBe(100);
    expect(splitOf('lodash')).toBe(splitOf('lodash'));
    const s = Array.from({ length: 1000 }, (_, i) => splitOf(`p${i}`)).filter((x) => x === 'dev').length;
    expect(s).toBeGreaterThan(400);
    expect(s).toBeLessThan(600);
  });
});
