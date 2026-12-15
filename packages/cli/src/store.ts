import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { Cache, Decision, Finding, Verdict } from '@slopstop/engine';
import { redact, redactDeep } from '@slopstop/engine';
import { ensureHome } from './config.ts';

export const SCHEMA_VERSION = 2;
export const SELF_HEAL_WINDOW_S = 180;
export const RETENTION_DAYS = 30;

const MIGRATIONS: ((db: DatabaseSync) => void)[] = [
  // v1: §19.1 schema
  (db) =>
    db.exec(`
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts TEXT NOT NULL,
  agent TEXT NOT NULL,
  session_id TEXT,
  cwd TEXT,
  tool TEXT,
  action_summary TEXT NOT NULL,
  verdict TEXT NOT NULL CHECK (verdict IN ('PASS','HOLD','STOP')),
  rule_ids TEXT NOT NULL,
  findings TEXT NOT NULL,
  agent_message TEXT,
  latency_ms INTEGER NOT NULL,
  followup_of INTEGER REFERENCES events(id)
);
CREATE INDEX IF NOT EXISTS idx_events_ts ON events(ts);
CREATE INDEX IF NOT EXISTS idx_events_session ON events(session_id, ts);
CREATE INDEX IF NOT EXISTS idx_events_verdict ON events(verdict);
CREATE TABLE IF NOT EXISTS intel_cache (
  key TEXT PRIMARY KEY,
  payload TEXT NOT NULL,
  fetched_at INTEGER NOT NULL,
  ttl_s INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);`),
  // v2: what kind of action an event was, its human message and the packages it touched (for self-heal linking)
  (db) =>
    db.exec(`
ALTER TABLE events ADD COLUMN kind TEXT NOT NULL DEFAULT 'shell';
ALTER TABLE events ADD COLUMN human_message TEXT;
ALTER TABLE events ADD COLUMN packages TEXT NOT NULL DEFAULT '[]';
CREATE INDEX IF NOT EXISTS idx_events_followup ON events(followup_of);`),
];

export interface EventRow {
  id: number;
  ts: string;
  agent: string;
  session_id: string | null;
  cwd: string | null;
  tool: string | null;
  action_summary: string;
  verdict: Verdict;
  rule_ids: string[];
  findings: Finding[];
  agent_message: string | null;
  human_message: string | null;
  latency_ms: number;
  followup_of: number | null;
  kind: string;
  packages: string[];
  /** Filled by queries: the event that followed this one up (self-correction), if any. */
  followed_by?: { id: number; ts: string; action_summary: string; verdict: Verdict; seconds: number } | null;
}

export interface NewEvent {
  agent: string;
  sessionId?: string | null;
  cwd?: string | null;
  tool?: string | null;
  kind: string;
  summary: string;
  decision: Decision;
}

function rowToEvent(r: any): EventRow {
  return {
    ...r,
    rule_ids: JSON.parse(r.rule_ids),
    findings: JSON.parse(r.findings),
    packages: JSON.parse(r.packages ?? '[]'),
  };
}

export class Store {
  db: DatabaseSync;
  path: string;
  constructor(path = join(ensureHome(), 'slopstop.db')) {
    this.path = path;
    this.db = new DatabaseSync(path);
    // busy_timeout first: switching a fresh DB to WAL needs a lock that parallel hooks contend for.
    this.db.exec('PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL;');
    this.migrate();
  }

  migrate() {
    this.db.exec('CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
    const row = this.db.prepare("SELECT value FROM meta WHERE key='schema_version'").get() as
      | { value: string }
      | undefined;
    let v = row ? Number(row.value) : 0;
    while (v < MIGRATIONS.length) {
      this.db.exec('BEGIN IMMEDIATE');
      try {
        // Re-check inside the lock: parallel hooks may race to migrate.
        const cur = this.db.prepare("SELECT value FROM meta WHERE key='schema_version'").get() as
          | { value: string }
          | undefined;
        v = cur ? Number(cur.value) : 0;
        if (v < MIGRATIONS.length) {
          MIGRATIONS[v](this.db);
          v++;
          this.db
            .prepare(
              "INSERT INTO meta(key,value) VALUES('schema_version',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
            )
            .run(String(v));
        }
        this.db.exec('COMMIT');
      } catch (e) {
        this.db.exec('ROLLBACK');
        throw e;
      }
    }
  }

  close() {
    this.db.close();
  }

  getMeta(key: string): string | undefined {
    return (this.db.prepare('SELECT value FROM meta WHERE key=?').get(key) as { value: string } | undefined)
      ?.value;
  }
  setMeta(key: string, value: string) {
    this.db
      .prepare('INSERT INTO meta(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value')
      .run(key, value);
  }

  /** Insert an event (redacted) and link it to a recent STOP it corrects. Returns the new id. */
  insertEvent(e: NewEvent, now = new Date()): number {
    const d = e.decision;
    const packages = d.actions.flatMap((a) =>
      a.type === 'install' ? a.packages.filter((p) => p.name).map((p) => `${p.ecosystem}:${p.name}`) : [],
    );
    const isInstall = packages.length > 0;
    let followup: number | null = null;
    if (isInstall && d.verdict === 'PASS' && e.sessionId) {
      const since = new Date(now.getTime() - SELF_HEAL_WINDOW_S * 1000).toISOString();
      const prev = this.db
        .prepare(
          `SELECT e.id FROM events e
           WHERE e.session_id = ? AND e.ts >= ? AND e.verdict = 'STOP' AND e.packages != '[]'
             AND NOT EXISTS (SELECT 1 FROM events f WHERE f.followup_of = e.id)
           ORDER BY e.id DESC LIMIT 1`,
        )
        .get(e.sessionId, since) as { id: number } | undefined;
      followup = prev?.id ?? null;
    }
    const res = this.db
      .prepare(
        `INSERT INTO events (ts, agent, session_id, cwd, tool, action_summary, verdict, rule_ids, findings, agent_message, latency_ms, followup_of, kind, human_message, packages)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        now.toISOString(),
        e.agent,
        e.sessionId ?? null,
        e.cwd ?? null,
        e.tool ?? null,
        redact(e.summary).slice(0, 2000),
        d.verdict,
        JSON.stringify([...new Set(d.findings.filter((f) => !f.suppressed).map((f) => f.ruleId))]),
        JSON.stringify(redactDeep(d.findings)),
        d.agentMessage || null,
        d.latencyMs,
        followup,
        e.kind,
        d.humanMessage,
        JSON.stringify(packages),
      );
    return Number(res.lastInsertRowid);
  }

  private withFollowups(rows: EventRow[]): EventRow[] {
    if (!rows.length) return rows;
    const ids = rows.map((r) => r.id);
    const f = this.db
      .prepare(
        `SELECT id, ts, action_summary, verdict, followup_of FROM events WHERE followup_of IN (${ids.map(() => '?').join(',')})`,
      )
      .all(...ids) as {
      id: number;
      ts: string;
      action_summary: string;
      verdict: Verdict;
      followup_of: number;
    }[];
    const by = new Map(f.map((x) => [x.followup_of, x]));
    return rows.map((r) => {
      const x = by.get(r.id);
      return {
        ...r,
        followed_by: x
          ? {
              id: x.id,
              ts: x.ts,
              action_summary: x.action_summary,
              verdict: x.verdict,
              seconds: Math.round((Date.parse(x.ts) - Date.parse(r.ts)) / 100) / 10,
            }
          : null,
      };
    });
  }

  listEvents(opts: { limit?: number; before?: number; after?: number; verdict?: Verdict } = {}): EventRow[] {
    const where: string[] = [];
    const args: (string | number)[] = [];
    if (opts.before) {
      where.push('id < ?');
      args.push(opts.before);
    }
    if (opts.after) {
      where.push('id > ?');
      args.push(opts.after);
    }
    if (opts.verdict) {
      where.push('verdict = ?');
      args.push(opts.verdict);
    }
    const limit = Math.min(Math.max(opts.limit ?? 50, 1), 500);
    const sql = `SELECT * FROM events ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY id ${opts.after ? 'ASC' : 'DESC'} LIMIT ${limit}`;
    return this.withFollowups((this.db.prepare(sql).all(...args) as any[]).map(rowToEvent));
  }

  getEvent(id: number): EventRow | undefined {
    const r = this.db.prepare('SELECT * FROM events WHERE id = ?').get(id);
    return r ? this.withFollowups([rowToEvent(r)])[0] : undefined;
  }

  stats(sinceHours = 24) {
    const since = new Date(Date.now() - sinceHours * 3600_000).toISOString();
    const counts = { PASS: 0, HOLD: 0, STOP: 0 };
    for (const r of this.db
      .prepare('SELECT verdict, COUNT(*) n FROM events WHERE ts >= ? GROUP BY verdict')
      .all(since) as { verdict: Verdict; n: number }[]) {
      counts[r.verdict] = r.n;
    }
    const self = this.db
      .prepare('SELECT COUNT(*) n FROM events WHERE ts >= ? AND followup_of IS NOT NULL')
      .get(since) as { n: number };
    const ruleRows = this.db
      .prepare("SELECT rule_ids FROM events WHERE ts >= ? AND rule_ids != '[]'")
      .all(since) as { rule_ids: string }[];
    const ruleCounts = new Map<string, number>();
    for (const r of ruleRows)
      for (const id of JSON.parse(r.rule_ids) as string[]) ruleCounts.set(id, (ruleCounts.get(id) ?? 0) + 1);
    const lat = (
      this.db.prepare('SELECT latency_ms FROM events WHERE ts >= ? ORDER BY latency_ms').all(since) as {
        latency_ms: number;
      }[]
    ).map((r) => r.latency_ms);
    const p = (q: number) =>
      lat.length ? lat[Math.min(lat.length - 1, Math.ceil(q * lat.length) - 1)] : null;
    const total = this.db.prepare('SELECT COUNT(*) n FROM events').get() as { n: number };
    return {
      counts,
      selfCorrections: self.n,
      topRules: [...ruleCounts.entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 8)
        .map(([id, n]) => ({ id, n })),
      p50LatencyMs: p(0.5),
      p95LatencyMs: p(0.95),
      totalEvents: total.n,
    };
  }

  lastEvent(): EventRow | undefined {
    const r = this.db.prepare('SELECT * FROM events ORDER BY id DESC LIMIT 1').get();
    return r ? rowToEvent(r) : undefined;
  }

  prune(days = RETENTION_DAYS) {
    const before = new Date(Date.now() - days * 86_400_000).toISOString();
    this.db
      .prepare(
        'UPDATE events SET followup_of = NULL WHERE followup_of IN (SELECT id FROM events WHERE ts < ?)',
      )
      .run(before);
    const r = this.db.prepare('DELETE FROM events WHERE ts < ?').run(before);
    this.db
      .prepare('DELETE FROM intel_cache WHERE fetched_at + ttl_s < ?')
      .run(Math.floor(Date.now() / 1000));
    return Number(r.changes);
  }

  cacheSize() {
    return (this.db.prepare('SELECT COUNT(*) n FROM intel_cache').get() as { n: number }).n;
  }
}

/** The SQLite-backed engine Cache. */
export class SqliteCache implements Cache {
  private store: Store;
  constructor(store: Store) {
    this.store = store;
  }
  get(key: string) {
    const r = this.store.db
      .prepare('SELECT payload, fetched_at, ttl_s FROM intel_cache WHERE key = ?')
      .get(key) as { payload: string; fetched_at: number; ttl_s: number } | undefined;
    if (!r) return undefined;
    if (r.fetched_at + r.ttl_s < Date.now() / 1000) return undefined;
    return JSON.parse(r.payload);
  }
  set(key: string, payload: unknown, ttl: number) {
    try {
      this.store.db
        .prepare(
          'INSERT INTO intel_cache(key,payload,fetched_at,ttl_s) VALUES(?,?,?,?) ON CONFLICT(key) DO UPDATE SET payload=excluded.payload, fetched_at=excluded.fetched_at, ttl_s=excluded.ttl_s',
        )
        .run(key, JSON.stringify(payload), Math.floor(Date.now() / 1000), ttl);
    } catch {
      /* a busy cache write must never fail a decision */
    }
  }
}

export function hashToken(t: string) {
  return createHash('sha256').update(t).digest('hex');
}
