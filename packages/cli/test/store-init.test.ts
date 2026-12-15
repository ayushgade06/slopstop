import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Decision } from '@slopstop/engine';
import { beforeEach, describe, expect, it } from 'vitest';
import { installClaudeHook } from '../src/commands/init.ts';
import { loadConfig, updateConfigFile } from '../src/config.ts';
import { SCHEMA_VERSION, SqliteCache, Store } from '../src/store.ts';

const dec = (verdict: Decision['verdict'], command: string, pkgs: string[] = []): Decision => ({
  verdict,
  findings:
    verdict === 'PASS' ? [] : [{ ruleId: 'SS-PKG-001', verdict, title: 't', detail: 'd', evidence: {} }],
  agentMessage: verdict === 'PASS' ? '' : `SLOPSTOP ${verdict}`,
  humanMessage: 'h',
  latencyMs: 12,
  engineVersion: '1.0.0',
  actions: pkgs.length
    ? [
        {
          type: 'install',
          ecosystem: 'npm',
          manager: 'npm',
          executes: false,
          raw: command,
          packages: pkgs.map((n) => ({ ecosystem: 'npm', name: n, source: 'registry', raw: n })),
        },
      ]
    : [{ type: 'unknown', raw: command }],
});

describe('store', () => {
  let s: Store;
  beforeEach(() => {
    process.env.SLOPSTOP_HOME = mkdtempSync(join(tmpdir(), 'slopstop-store-'));
    s = new Store();
  });

  it('migrates to the current schema and is re-entrant', () => {
    expect(Number(s.getMeta('schema_version'))).toBe(SCHEMA_VERSION);
    s.close();
    s = new Store();
    expect(Number(s.getMeta('schema_version'))).toBe(SCHEMA_VERSION);
    const plan = s.db
      .prepare("EXPLAIN QUERY PLAN SELECT * FROM events WHERE verdict = 'STOP' ORDER BY id DESC LIMIT 50")
      .all() as { detail: string }[];
    expect(plan.map((p) => p.detail).join(' ')).toMatch(/idx_events_verdict|PRIMARY KEY|INTEGER PRIMARY KEY/);
  });

  it('links a PASS install to a recent STOP install in the same session (self-heal)', () => {
    const t0 = new Date('2026-12-15T10:00:00Z');
    const stop = s.insertEvent(
      {
        agent: 'claude-code',
        sessionId: 'a',
        kind: 'shell',
        summary: 'npm i fake',
        decision: dec('STOP', 'npm i fake', ['fake']),
      },
      t0,
    );
    const pass = s.insertEvent(
      {
        agent: 'claude-code',
        sessionId: 'a',
        kind: 'shell',
        summary: 'npm i fuse.js',
        decision: dec('PASS', 'npm i fuse.js', ['fuse.js']),
      },
      new Date(t0.getTime() + 4200),
    );
    expect(s.getEvent(pass)!.followup_of).toBe(stop);
    expect(s.getEvent(stop)!.followed_by).toMatchObject({ id: pass, seconds: 4.2, verdict: 'PASS' });
    expect(s.stats(24 * 365 * 10).selfCorrections).toBe(1);
  });

  it('does not link across sessions, outside 180 s, non-installs, or twice', () => {
    const t0 = new Date('2026-12-15T10:00:00Z');
    const later = (ms: number) => new Date(t0.getTime() + ms);
    const stop = s.insertEvent(
      {
        agent: 'c',
        sessionId: 'a',
        kind: 'shell',
        summary: 'x',
        decision: dec('STOP', 'npm i fake', ['fake']),
      },
      t0,
    );
    expect(
      s.getEvent(
        s.insertEvent(
          {
            agent: 'c',
            sessionId: 'b',
            kind: 'shell',
            summary: 'y',
            decision: dec('PASS', 'npm i y', ['y']),
          },
          later(1000),
        ),
      )!.followup_of,
    ).toBeNull();
    expect(
      s.getEvent(
        s.insertEvent(
          { agent: 'c', sessionId: 'a', kind: 'shell', summary: 'ls', decision: dec('PASS', 'ls') },
          later(2000),
        ),
      )!.followup_of,
    ).toBeNull();
    expect(
      s.getEvent(
        s.insertEvent(
          {
            agent: 'c',
            sessionId: 'a',
            kind: 'shell',
            summary: 'z',
            decision: dec('PASS', 'npm i z', ['z']),
          },
          later(181_000),
        ),
      )!.followup_of,
    ).toBeNull();
    const ok = s.insertEvent(
      { agent: 'c', sessionId: 'a', kind: 'shell', summary: 'w', decision: dec('PASS', 'npm i w', ['w']) },
      later(3000),
    );
    expect(s.getEvent(ok)!.followup_of).toBe(stop);
    const again = s.insertEvent(
      { agent: 'c', sessionId: 'a', kind: 'shell', summary: 'v', decision: dec('PASS', 'npm i v', ['v']) },
      later(4000),
    );
    expect(s.getEvent(again)!.followup_of).toBeNull();
  });

  it('redacts secrets before persisting', () => {
    const d = dec('STOP', 'x');
    d.findings[0].evidence = { token: `ghp_${'a'.repeat(36)}` };
    s.insertEvent({
      agent: 'c',
      kind: 'shell',
      summary: 'curl -H "x: AKIAABCDEFGHIJKLMNOP" https://e',
      decision: d,
    });
    const row = s.db.prepare('SELECT action_summary, findings FROM events').get() as any;
    expect(JSON.stringify(row)).not.toMatch(/AKIAABCDEFGHIJKLMNOP|ghp_a{36}/);
  });

  it('paginates, filters and computes stats', () => {
    for (let i = 0; i < 7; i++)
      s.insertEvent({
        agent: 'c',
        kind: 'shell',
        summary: `c${i}`,
        decision: dec(i % 2 ? 'STOP' : 'PASS', `c${i}`),
      });
    const page = s.listEvents({ limit: 3 });
    expect(page.map((e) => e.action_summary)).toEqual(['c6', 'c5', 'c4']);
    expect(s.listEvents({ limit: 3, before: page[2].id }).map((e) => e.action_summary)).toEqual([
      'c3',
      'c2',
      'c1',
    ]);
    expect(s.listEvents({ verdict: 'STOP' }).length).toBe(3);
    const st = s.stats();
    expect(st.counts).toEqual({ PASS: 4, HOLD: 0, STOP: 3 });
    expect(st.p95LatencyMs).toBe(12);
  });

  it('cache honours TTL', () => {
    const c = new SqliteCache(s);
    c.set('k', { a: 1 }, 60);
    expect(c.get('k')).toEqual({ a: 1 });
    c.set('old', 1, -1);
    expect(c.get('old')).toBeUndefined();
  });

  it('prunes old events', () => {
    s.insertEvent(
      { agent: 'c', kind: 'shell', summary: 'old', decision: dec('PASS', 'old') },
      new Date(Date.now() - 40 * 86400_000),
    );
    s.insertEvent({ agent: 'c', kind: 'shell', summary: 'new', decision: dec('PASS', 'new') });
    expect(s.prune()).toBe(1);
    expect(s.listEvents().map((e) => e.action_summary)).toEqual(['new']);
  });
});

describe('init (Claude Code settings merge)', () => {
  const dir = () => mkdtempSync(join(tmpdir(), 'slopstop-init-'));

  it('creates settings, is idempotent, keeps other hooks, backs up once', () => {
    const d = dir();
    const f = join(d, '.claude', 'settings.json');
    mkdirSync(join(d, '.claude'));
    const other = { matcher: 'Bash', hooks: [{ type: 'command', command: 'echo other' }] };
    writeFileSync(
      f,
      JSON.stringify({
        permissions: { allow: ['Bash(ls)'] },
        hooks: { PreToolUse: [other], Stop: [{ hooks: [] }] },
      }),
    );
    const r1 = installClaudeHook(f, 'node /x/slopstop.mjs hook claude');
    expect(r1.changed).toBe(true);
    expect(r1.backup && existsSync(r1.backup)).toBeTruthy();
    const r2 = installClaudeHook(f, 'node /x/slopstop.mjs hook claude');
    expect(r2.changed).toBe(false);
    const doc = JSON.parse(readFileSync(f, 'utf8'));
    expect(doc.permissions).toEqual({ allow: ['Bash(ls)'] });
    expect(doc.hooks.Stop).toBeDefined();
    const all = JSON.stringify(doc.hooks.PreToolUse);
    expect(all.match(/hook claude/g)?.length).toBe(1);
    expect(all).toContain('echo other');
    expect(doc.hooks.PreToolUse.at(-1)).toMatchObject({
      matcher: 'Bash|PowerShell|Write|Edit|MultiEdit|Read|mcp__.*',
      hooks: [{ type: 'command', timeout: 10 }],
    });
  });

  it('replaces an older slopstop path instead of duplicating', () => {
    const f = join(dir(), 'settings.json');
    installClaudeHook(f, 'node /old/slopstop.mjs hook claude');
    installClaudeHook(f, 'node /new/slopstop.mjs hook claude');
    const s = readFileSync(f, 'utf8');
    expect(s).toContain('/new/');
    expect(s).not.toContain('/old/');
  });

  it('refuses to overwrite invalid JSON', () => {
    const f = join(dir(), 'settings.json');
    writeFileSync(f, '{ broken');
    expect(() => installClaudeHook(f, 'x hook claude')).toThrow(/not valid JSON/);
    expect(readFileSync(f, 'utf8')).toBe('{ broken');
  });
});

describe('config', () => {
  it('repo overrides user overrides defaults; invalid files fall back with a warning', () => {
    process.env.SLOPSTOP_HOME = mkdtempSync(join(tmpdir(), 'slopstop-cfg-'));
    const repo = mkdtempSync(join(tmpdir(), 'slopstop-repo-'));
    writeFileSync(
      join(process.env.SLOPSTOP_HOME, 'config.json'),
      JSON.stringify({ mode: 'warn', failPolicy: 'stop', allow: { packages: ['npm:a'] } }),
    );
    writeFileSync(
      join(repo, 'slopstop.config.json'),
      JSON.stringify({ failPolicy: 'pass', allow: { packages: ['npm:b'] }, rules: { 'SS-PKG-005': 'off' } }),
    );
    const c = loadConfig(repo);
    expect(c.policy.mode).toBe('warn');
    expect(c.policy.failPolicy).toBe('pass');
    expect(c.policy.allow.packages).toEqual(['npm:a', 'npm:b']);
    expect(c.provenance).toMatchObject({ mode: 'user', failPolicy: 'repo', 'rules.SS-PKG-005': 'repo' });
    writeFileSync(join(repo, 'slopstop.config.json'), JSON.stringify({ failPolicy: 'maybe' }));
    const bad = loadConfig(repo);
    expect(bad.warnings[0]).toMatch(/invalid/);
    expect(bad.policy.failPolicy).toBe('stop');
  });

  it('updateConfigFile validates before writing', () => {
    const f = join(mkdtempSync(join(tmpdir(), 'slopstop-up-')), 'c.json');
    updateConfigFile(f, (c) => ({ ...c, rules: { 'SS-FS-003': 'stop' } }));
    expect(JSON.parse(readFileSync(f, 'utf8')).rules['SS-FS-003']).toBe('stop');
    expect(() => updateConfigFile(f, (c) => ({ ...c, mode: 'nope' as any }))).toThrow();
  });
});

describe('stableEntry', () => {
  it('copies an npx-cache install to ~/.slopstop/app and leaves other paths alone', async () => {
    const { stableEntry } = await import('../src/commands/init.ts');
    process.env.SLOPSTOP_HOME = mkdtempSync(join(tmpdir(), 'slopstop-app-'));
    const npx = join(mkdtempSync(join(tmpdir(), 'cache-')), '_npx', 'abc', 'dist');
    mkdirSync(join(npx, 'chunks'), { recursive: true });
    writeFileSync(join(npx, 'slopstop.mjs'), '//entry');
    writeFileSync(join(npx, 'chunks', 'a.mjs'), '//chunk');
    const e = stableEntry(join(npx, 'slopstop.mjs'));
    expect(e.startsWith(process.env.SLOPSTOP_HOME)).toBe(true);
    expect(existsSync(join(e, '..', 'chunks', 'a.mjs'))).toBe(true);
    expect(stableEntry('/opt/x/slopstop.mjs')).toBe('/opt/x/slopstop.mjs');
  });
});
