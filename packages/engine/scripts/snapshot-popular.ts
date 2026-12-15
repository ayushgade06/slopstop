// Builds packages/engine/src/data/popular-{npm,pypi}.json. Run: node packages/engine/scripts/snapshot-popular.ts
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const out = (f: string) => fileURLToPath(new URL(`../src/data/${f}`, import.meta.url));
const TOP = 5000;
const today = new Date().toISOString().slice(0, 10);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
// api.npmjs.org rate-limits hard (Cloudflare 1015): one request at a time, back off on 429.
async function politeJson(url: string): Promise<any> {
  for (let tries = 0; tries < 8; tries++) {
    const r = await fetch(url, { signal: AbortSignal.timeout(20000) }).catch(() => null);
    if (r && r.ok) return r.json();
    if (r && r.status === 404) return null;
    const wait = Number(r?.headers.get('retry-after') ?? 0) * 1000 || 15000 * (tries + 1);
    console.log('backoff', r?.status, Math.round(wait / 1000), 's');
    await sleep(wait);
  }
  return null;
}

async function pypi() {
  const url = 'https://hugovk.dev/top-pypi-packages/top-pypi-packages-30-days.min.json';
  const j = await (await fetch(url)).json();
  const rows = (j.rows as { project: string; download_count: number }[]).slice(0, TOP);
  const packages = rows.map((r) => [r.project.toLowerCase().replace(/[-_.]+/g, '-'), Math.round(r.download_count / (30 / 7))]);
  writeFileSync(out('popular-pypi.json'), JSON.stringify({
    source: `${url} (hugovk/top-pypi-packages, ClickHouse, last_update ${j.last_update})`,
    snapshotDate: today,
    downloadsUnit: 'weekly (30-day count x 7/30)',
    packages,
  }));
  console.log('pypi', packages.length);
}

async function npm() {
  const url = 'https://raw.githubusercontent.com/wooorm/npm-high-impact/main/lib/top-download.js';
  const text = await (await fetch(url)).text();
  const names = [...text.matchAll(/^\s*'([^']+)',?$/gm)].map((m) => m[1]);
  console.log('npm-high-impact names', names.length);
  const seed = names.slice(0, Math.round(TOP * 1.3));
  const dl = new Map<string, number>();
  const unscoped = seed.filter((n) => !n.startsWith('@'));
  for (let i = 0; i < unscoped.length; i += 128) {
    const j = await politeJson(`https://api.npmjs.org/downloads/point/last-week/${unscoped.slice(i, i + 128).join(',')}`);
    for (const [k, v] of Object.entries<any>(j ?? {})) if (v?.downloads != null) dl.set(k, v.downloads);
    console.log('bulk', i, dl.size);
    await sleep(1500);
  }
  // Scoped names need one call each; keep the top 400 by list order.
  const scoped = seed.filter((n) => n.startsWith('@')).slice(0, 400);
  for (const n of scoped) {
    const j = await politeJson(`https://api.npmjs.org/downloads/point/last-week/${n}`);
    if (j?.downloads != null) dl.set(n, j.downloads);
    await sleep(700);
  }
  console.log('scoped done', dl.size);
  const packages = [...dl.entries()].sort((a, b) => b[1] - a[1]).slice(0, TOP);
  writeFileSync(out('popular-npm.json'), JSON.stringify({
    source: `${url} (wooorm/npm-high-impact topDownload seed, top ${seed.length}) joined with api.npmjs.org last-week downloads`,
    snapshotDate: today,
    downloadsUnit: 'weekly',
    packages,
  }));
  console.log('npm', packages.length, packages.slice(0, 3));
}

const which = process.argv[2] ?? 'all';
if (which !== 'npm') await pypi();
if (which !== 'pypi') await npm();
