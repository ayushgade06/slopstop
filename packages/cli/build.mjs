// Bundles the CLI into dist/ (one entry + lazy chunks, so the hook path loads only what it needs).
import { cpSync, existsSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const here = dirname(fileURLToPath(import.meta.url));
const dist = join(here, 'dist');
rmSync(dist, { recursive: true, force: true });
await build({
  entryPoints: { slopstop: join(here, 'src/main.ts') },
  outdir: dist,
  bundle: true,
  splitting: true,
  format: 'esm',
  platform: 'node',
  target: 'node22',
  outExtension: { '.js': '.mjs' },
  chunkNames: 'chunks/[name]-[hash]',
  legalComments: 'none',
  minifySyntax: true,
  logLevel: 'warning',
});
const web = join(here, '../../apps/web/dist');
if (existsSync(web)) cpSync(web, join(dist, 'web'), { recursive: true });
const bench = join(here, '../../bench/results/latest.json');
if (existsSync(bench)) cpSync(bench, join(dist, 'bench-latest.json'));
console.log('built', dist, existsSync(web) ? '(with web UI)' : '(no web UI yet)');
