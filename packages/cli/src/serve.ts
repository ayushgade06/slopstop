import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { serve as honoServe } from '@hono/node-server';
import { ensureHome } from './config.ts';
import { createApp, type Mode, newToken } from './server.ts';
import { hashToken, Store } from './store.ts';

function here() {
  return dirname(fileURLToPath(import.meta.url));
}

/** Find the built web app and bench results whether running from dist/ or from source. */
export function locateAssets() {
  // From source this is packages/cli/src; bundled it is dist/ or dist/chunks/ (code splitting).
  const h = here();
  const dist = h.replace(/[\\/]chunks$/, '');
  const webCandidates = [
    process.env.SLOPSTOP_WEB_ROOT,
    join(dist, 'web'),
    resolve(h, '../../../apps/web/dist'),
  ].filter(Boolean) as string[];
  const benchCandidates = [
    process.env.SLOPSTOP_BENCH_FILE,
    join(dist, 'bench-latest.json'),
    resolve(h, '../../../bench/results/latest.json'),
  ].filter(Boolean) as string[];
  return {
    webRoot: webCandidates.find((p) => existsSync(join(p, 'index.html'))),
    benchFile: benchCandidates.find((p) => existsSync(p)),
  };
}

/** Token for mutating local endpoints: generated once, stored with mode 600, hash kept in the DB. */
export function localToken(store: Store): string {
  const file = join(ensureHome(), 'token');
  let t = existsSync(file) ? readFileSync(file, 'utf8').trim() : '';
  if (!t || store.getMeta('token_hash') !== hashToken(t)) {
    t = newToken();
    writeFileSync(file, t, { mode: 0o600 });
    try {
      chmodSync(file, 0o600);
    } catch {
      /* best effort on Windows */
    }
    store.setMeta('token_hash', hashToken(t));
  }
  return t;
}

export async function serve(opts: { port?: number; mode?: Mode } = {}) {
  const mode: Mode = opts.mode ?? (process.env.SLOPSTOP_MODE === 'public' ? 'public' : 'local');
  const { webRoot, benchFile } = locateAssets();
  if (mode === 'public') {
    const port = opts.port ?? Number(process.env.PORT ?? 8080);
    const app = createApp({
      mode,
      cwd: '',
      webRoot,
      benchFile,
      trustProxy: process.env.SLOPSTOP_TRUST_PROXY !== '0',
    });
    honoServe({ fetch: app.fetch, port, hostname: '0.0.0.0' });
    console.log(
      JSON.stringify({
        level: 'info',
        msg: 'slopstop public server listening',
        port,
        webRoot: Boolean(webRoot),
        bench: Boolean(benchFile),
      }),
    );
    return;
  }
  const store = new Store();
  const pruned = store.prune();
  const token = localToken(store);
  const port = opts.port ?? Number(process.env.SLOPSTOP_PORT ?? 7878);
  const app = createApp({ mode, store, cwd: process.cwd(), token, webRoot, benchFile });
  honoServe({ fetch: app.fetch, port, hostname: '127.0.0.1' });
  console.log(`⬣ slopstop Flight Recorder → http://127.0.0.1:${port}`);
  console.log(`  db: ${store.path}${pruned ? ` (pruned ${pruned} events older than 30 days)` : ''}`);
  if (!webRoot) console.log('  ! web UI not built (npm run build); the API is available.');
}
