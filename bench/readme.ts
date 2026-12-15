// Regenerates the SlopBench block in README.md from bench/results/latest.json.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const root = join(import.meta.dirname, '..');
const r = JSON.parse(readFileSync(join(root, 'bench/results/latest.json'), 'utf8'));
const pct = (x: number) => `${(x * 100).toFixed(1).replace(/\.0$/, '')}%`;
const rows = r.headline.map(
  (h: { label: string; value: string; detail: string }) => `| ${h.label} | **${h.value}** | ${h.detail} |`,
);
const c = r.results.commands;
if (c)
  rows.push(
    `| Labeled commands, held-out (n=${c.n}) | **${pct(c.accuracy)}** | recall ${pct(c.recall)}, false-positive rate ${pct(c.falsePositiveRate)}; written by an independent author, never tuned on |`,
  );
const block = [
  `| Measure | Result | Detail |`,
  `|---|---|---|`,
  ...rows,
  '',
  `_SlopBench ${r.generatedAt.slice(0, 10)}, engine ${r.engineVersion}._`,
].join('\n');
const file = join(root, 'README.md');
const md = readFileSync(file, 'utf8');
writeFileSync(
  file,
  md.replace(
    /<!-- bench:start -->[\s\S]*<!-- bench:end -->/,
    `<!-- bench:start -->\n${block}\n<!-- bench:end -->`,
  ),
);
console.log(block);
