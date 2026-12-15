import { existsSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { ENGINE_VERSION, popularMeta } from '@slopstop/engine';
import { loadConfig, slopstopHome } from '../config.ts';
import { Store } from '../store.ts';
import { listShims, shimDir, shimsActive } from './shim.ts';

export interface DoctorReport {
  version: string;
  node: string;
  home: string;
  hook: { project: string | null; user: string | null };
  shims: { installed: number; activeOnPath: boolean; dir: string };
  db:
    | { path: string; events: number; cacheEntries: number; schemaVersion: string | undefined }
    | { error: string };
  config: {
    files: { user: string; repo: string | null };
    warnings: string[];
    mode: string;
    failPolicy: string;
  };
  data: ReturnType<typeof popularMeta>[];
  lastError: string | null;
}

function hookIn(file: string): boolean {
  try {
    const doc = JSON.parse(readFileSync(file, 'utf8'));
    return JSON.stringify(doc?.hooks?.PreToolUse ?? []).includes('hook claude');
  } catch {
    return false;
  }
}

export function doctorReport(cwd: string): DoctorReport {
  const projectSettings = join(cwd, '.claude', 'settings.json');
  const userSettings = join(homedir(), '.claude', 'settings.json');
  let db: DoctorReport['db'];
  try {
    const s = new Store();
    db = {
      path: s.path,
      events: s.stats(24 * 365).totalEvents,
      cacheEntries: s.cacheSize(),
      schemaVersion: s.getMeta('schema_version'),
    };
    s.close();
  } catch (e) {
    db = { error: (e as Error).message };
  }
  const cfg = loadConfig(cwd);
  let lastError: string | null = null;
  const log = join(slopstopHome(), 'error.log');
  if (existsSync(log) && statSync(log).size) {
    const lines = readFileSync(log, 'utf8').trim().split('\n');
    lastError = lines.reverse().find((l) => /^\d{4}-/.test(l)) ?? null;
  }
  return {
    version: ENGINE_VERSION,
    node: process.version,
    home: slopstopHome(),
    hook: {
      project: hookIn(projectSettings) ? projectSettings : null,
      user: hookIn(userSettings) ? userSettings : null,
    },
    shims: { installed: listShims().length, activeOnPath: shimsActive(), dir: shimDir() },
    db,
    config: {
      files: cfg.files,
      warnings: cfg.warnings,
      mode: cfg.policy.mode,
      failPolicy: cfg.policy.failPolicy,
    },
    data: [popularMeta('npm'), popularMeta('pypi')],
    lastError,
  };
}

export function doctor(cwd: string): number {
  const r = doctorReport(cwd);
  const ok = (b: boolean) => (b ? '✓' : '✗');
  console.log(`slopstop ${r.version} on Node ${r.node}  (home: ${r.home})\n`);
  console.log(
    `${ok(Boolean(r.hook.project || r.hook.user))} Claude Code hook: ${r.hook.project ?? r.hook.user ?? 'not installed (run: slopstop init)'}`,
  );
  console.log(
    `${ok(r.shims.activeOnPath)} Shims: ${r.shims.installed} files in ${r.shims.dir}, ${r.shims.activeOnPath ? 'active on PATH' : 'not on PATH'}`,
  );
  if ('error' in r.db) console.log(`✗ Database: ${r.db.error}`);
  else
    console.log(
      `✓ Database: ${r.db.path} (${r.db.events} events, ${r.db.cacheEntries} cached facts, schema v${r.db.schemaVersion})`,
    );
  console.log(
    `${ok(!r.config.warnings.length)} Config: mode=${r.config.mode}, failPolicy=${r.config.failPolicy}; repo=${r.config.files.repo ?? 'none'}; user=${existsSync(r.config.files.user) ? r.config.files.user : 'none'}`,
  );
  for (const w of r.config.warnings) console.log(`    ! ${w}`);
  for (const d of r.data) console.log(`✓ Data: ${d.count} popular packages, snapshot ${d.snapshotDate}`);
  console.log(`${r.lastError ? '!' : '✓'} Last error: ${r.lastError ?? 'none'}`);
  return 0;
}
