// Builds the package datasets for SlopBench from snapshots.
// usage: node bench/build-datasets.ts <mal-npm.txt> <mal-pypi.txt> <ossf-commit>
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const out = join(import.meta.dirname, 'datasets');
const [malNpm, malPypi, commit] = process.argv.slice(2);
if (!malNpm || !malPypi || !commit)
  throw new Error('usage: build-datasets.ts <mal-npm.txt> <mal-pypi.txt> <ossf-commit>');

/** Deterministic sample: order by sha256(seed + name). */
export function sample(names: string[], n: number, seed = 'slopbench-2026'): string[] {
  const key = (s: string) => createHash('sha256').update(`${seed}:${s}`).digest('hex');
  return [...new Set(names)]
    .map((s) => [key(s), s] as const)
    .sort((a, b) => (a[0] < b[0] ? -1 : 1))
    .slice(0, n)
    .map((x) => x[1])
    .sort();
}

for (const [eco, file] of [
  ['npm', malNpm],
  ['pypi', malPypi],
] as const) {
  const names = readFileSync(file, 'utf8')
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean);
  writeFileSync(join(out, `malicious-${eco}.txt`), `${sample(names, 500).join('\n')}\n`);
  console.log(`malicious-${eco}: 500 of ${names.length} (ossf/malicious-packages@${commit.slice(0, 7)})`);
  const pop = JSON.parse(
    readFileSync(join(import.meta.dirname, `../packages/engine/src/data/popular-${eco}.json`), 'utf8'),
  );
  writeFileSync(
    join(out, `popular-${eco}.txt`),
    `${pop.packages.map((p: [string, number]) => p[0]).join('\n')}\n`,
  );
  console.log(`popular-${eco}: ${pop.packages.length} (${pop.snapshotDate})`);
}
