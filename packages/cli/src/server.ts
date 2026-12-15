import { randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { extname, join, normalize, resolve, sep } from 'node:path';
import {
  type Cache,
  type CheckInput,
  ENGINE_VERSION,
  evaluate,
  gatherFacts,
  MemoryCache,
  RULE_IDS,
  RULES,
  redact,
  verifiedAlternatives,
} from '@slopstop/engine';
import { type Context as HCtx, Hono } from 'hono';
import { streamSSE } from 'hono/streaming';
import { z } from 'zod';
import { doctorReport } from './commands/doctor.ts';
import { editTarget, loadConfig, updateConfigFile } from './config.ts';
import { explainDecision, llmAvailable, suggestPackageNames } from './llm.ts';
import { makeContext, nodeFetcher, summarize } from './runtime.ts';
import { SqliteCache, type Store } from './store.ts';

export type Mode = 'local' | 'public';

export interface ServerOptions {
  mode: Mode;
  store?: Store;
  cwd: string;
  token?: string;
  webRoot?: string;
  benchFile?: string;
  fetcher?: typeof nodeFetcher;
  /** Requests per minute per IP in public mode. */
  rateLimit?: number;
  trustProxy?: boolean;
  now?: () => number;
}

type ErrCode =
  | 'INVALID_BODY'
  | 'TOO_LARGE'
  | 'RATE_LIMITED'
  | 'UNAUTHORIZED'
  | 'NOT_FOUND'
  | 'INTERNAL'
  | 'FORBIDDEN'
  | 'UNAVAILABLE';
const STATUS: Record<ErrCode, 400 | 413 | 429 | 401 | 404 | 500 | 403 | 503> = {
  INVALID_BODY: 400,
  TOO_LARGE: 413,
  RATE_LIMITED: 429,
  UNAUTHORIZED: 401,
  NOT_FOUND: 404,
  INTERNAL: 500,
  FORBIDDEN: 403,
  UNAVAILABLE: 503,
};
const err = (c: HCtx, code: ErrCode, message: string, extra: Record<string, unknown> = {}) =>
  c.json({ error: { code, message, ...extra } }, STATUS[code]);

const MAX_BODY = 8 * 1024;

const CheckBody = z.object({
  action: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('shell'), command: z.string().min(1).max(4000) }),
    z.object({
      kind: z.literal('write'),
      path: z.string().min(1).max(500),
      content: z.string().max(7000).default(''),
      previous: z.string().max(7000).nullish(),
    }),
    z.object({ kind: z.literal('read'), path: z.string().min(1).max(500) }),
  ]),
  cwd: z.string().max(500).optional(),
});

const LevelBody = z.object({ level: z.enum(['default', 'pass', 'hold', 'stop', 'off']) });
const AllowBody = z.object({
  scope: z.enum(['package', 'path', 'command']),
  value: z.string().min(1).max(500),
});

/** In-memory token bucket per key. */
export class RateLimiter {
  private buckets = new Map<string, { tokens: number; at: number }>();
  private perMinute: number;
  private now: () => number;
  constructor(perMinute: number, now: () => number = Date.now) {
    this.perMinute = perMinute;
    this.now = now;
  }
  take(key: string): { ok: boolean; retryAfter: number } {
    const t = this.now();
    const b = this.buckets.get(key) ?? { tokens: this.perMinute, at: t };
    b.tokens = Math.min(this.perMinute, b.tokens + ((t - b.at) / 60_000) * this.perMinute);
    b.at = t;
    if (this.buckets.size > 50_000) this.buckets.clear();
    if (b.tokens < 1) {
      this.buckets.set(key, b);
      return { ok: false, retryAfter: Math.ceil(((1 - b.tokens) * 60) / this.perMinute) };
    }
    b.tokens -= 1;
    this.buckets.set(key, b);
    return { ok: true, retryAfter: 0 };
  }
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.json': 'application/json',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.txt': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
};

export function newToken() {
  return randomBytes(24).toString('base64url');
}

function sameToken(a: string | undefined, b: string | undefined) {
  if (!a || !b || a.length !== b.length) return false;
  return timingSafeEqual(Buffer.from(a), Buffer.from(b));
}

export function createApp(opts: ServerOptions) {
  const app = new Hono();
  const fetcher = opts.fetcher ?? nodeFetcher;
  const isPublic = opts.mode === 'public';
  const cache: Cache = opts.store ? new SqliteCache(opts.store) : new MemoryCache();
  const limiter = new RateLimiter(opts.rateLimit ?? 30, opts.now);
  const explainLimiter = new RateLimiter(6, opts.now);
  const publicCounters = { PASS: 0, HOLD: 0, STOP: 0, explanations: 0, since: new Date().toISOString() };
  const EXPLAIN_DAILY_CAP = 500;
  let explainDay = '';
  let explainToday = 0;

  const clientIp = (c: HCtx): string => {
    if (opts.trustProxy) {
      const xff = c.req.header('x-forwarded-for');
      // The platform proxy appends the address it saw; earlier entries are client-controlled.
      if (xff)
        return (
          xff
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean)
            .pop() ?? 'unknown'
        );
    }
    const incoming = (c.env as any)?.incoming;
    return incoming?.socket?.remoteAddress ?? 'unknown';
  };

  // Security headers everywhere.
  app.use('*', async (c, next) => {
    await next();
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('Referrer-Policy', 'no-referrer');
    c.header('X-Frame-Options', 'DENY');
    c.header(
      'Content-Security-Policy',
      "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'",
    );
  });

  if (!isPublic) {
    // DNS-rebinding guard: the local API answers only to loopback host names.
    app.use('/api/*', async (c, next) => {
      const host = (c.req.header('host') ?? '').replace(/:\d+$/, '');
      if (!['127.0.0.1', 'localhost', '[::1]'].includes(host))
        return err(c, 'FORBIDDEN', 'Local API only answers to 127.0.0.1');
      return next();
    });
  }

  const requireToken = async (c: HCtx, next: () => Promise<void>) => {
    if (isPublic) return next();
    if (!sameToken(c.req.header('x-slopstop-token'), opts.token))
      return err(c, 'UNAUTHORIZED', 'Missing or invalid X-Slopstop-Token');
    return next();
  };

  const readBody = async (c: HCtx): Promise<unknown | Response> => {
    const len = Number(c.req.header('content-length') ?? 0);
    if (len > MAX_BODY) return err(c, 'TOO_LARGE', `Body must be ≤ ${MAX_BODY} bytes`);
    const text = await c.req.text();
    if (Buffer.byteLength(text) > MAX_BODY) return err(c, 'TOO_LARGE', `Body must be ≤ ${MAX_BODY} bytes`);
    try {
      return text ? JSON.parse(text) : {};
    } catch {
      return err(c, 'INVALID_BODY', 'Body must be JSON');
    }
  };

  const limited = (c: HCtx, l = limiter): Response | null => {
    if (!isPublic) return null;
    const r = l.take(clientIp(c));
    if (r.ok) return null;
    c.header('Retry-After', String(r.retryAfter));
    return err(c, 'RATE_LIMITED', `Too many requests. Try again in ${r.retryAfter}s.`, {
      retryAfter: r.retryAfter,
    });
  };

  const benchJson = (): unknown | null => {
    const f = opts.benchFile;
    if (!f || !existsSync(f)) return null;
    try {
      return JSON.parse(readFileSync(f, 'utf8'));
    } catch {
      return null;
    }
  };

  app.get('/api/health', (c) => {
    const base = { ok: true, version: ENGINE_VERSION, mode: opts.mode, llm: llmAvailable() };
    if (isPublic) return c.json({ ...base, counters: publicCounters });
    const d = doctorReport(opts.cwd);
    return c.json({
      ...base,
      hookInstalled: Boolean(d.hook.project || d.hook.user),
      hookFile: d.hook.project ?? d.hook.user,
      shimActive: d.shims.activeOnPath,
      shimsInstalled: d.shims.installed,
      dbPath: 'error' in d.db ? null : d.db.path,
      policyMode: d.config.mode,
      failPolicy: d.config.failPolicy,
      configWarnings: d.config.warnings,
      lastError: d.lastError,
    });
  });

  app.get('/api/bench/latest', (c) => {
    const j = benchJson();
    return j ? c.json(j) : err(c, 'NOT_FOUND', 'No bench results yet. Run: npm run bench');
  });

  app.get('/api/rules', (c) => c.json({ rules: RULES }));

  app.post('/api/check', requireToken, async (c) => {
    const lim = limited(c);
    if (lim) return lim;
    const body = await readBody(c);
    if (body instanceof Response) return body;
    const parsed = CheckBody.safeParse(body);
    if (!parsed.success)
      return err(c, 'INVALID_BODY', 'Invalid check request', {
        issues: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
      });
    const { action } = parsed.data;
    if (isPublic && action.kind === 'read')
      return err(c, 'INVALID_BODY', 'Public mode accepts shell and write actions only');
    const cwd = isPublic ? '/home/demo/project' : parsed.data.cwd || opts.cwd;
    const { policy } = isPublic ? { policy: loadConfig('').policy } : loadConfig(cwd);
    const ctx = isPublic
      ? { cwd, home: '/home/demo', platform: 'linux' as const, readFile: () => null }
      : makeContext(cwd);
    const input = action as CheckInput;
    try {
      const d = await evaluate(input, { fetcher, cache, policy, ctx });
      if (isPublic) publicCounters[d.verdict]++;
      // Public mode never stores inputs. Local checks are recorded like any other event.
      else
        opts.store?.insertEvent({
          agent: 'playground',
          sessionId: 'ui',
          cwd,
          tool: 'check',
          kind: input.kind,
          summary: summarize(input),
          decision: d,
        });
      const echo = input.kind === 'shell' ? redact(input.command) : redact(input.path);
      return c.json({ ...d, input: echo, summary: redact(summarize(input)) });
    } catch (e) {
      console.error(JSON.stringify({ level: 'error', at: 'check', message: (e as Error).message }));
      return err(c, 'INTERNAL', 'Check failed');
    }
  });

  app.get('/api/package/:eco/:name{.+}', async (c) => {
    const lim = limited(c);
    if (lim) return lim;
    const eco = c.req.param('eco');
    const name = decodeURIComponent(c.req.param('name')).toLowerCase();
    if (eco !== 'npm' && eco !== 'pypi') return err(c, 'INVALID_BODY', 'eco must be npm or pypi');
    if (!/^(@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*$/.test(name) || name.length > 214)
      return err(c, 'INVALID_BODY', 'Invalid package name');
    const r = await gatherFacts(eco, name, { fetcher, cache });
    return c.json({ facts: r.facts, errors: r.errors });
  });

  // Explanations: local needs the token; public is rate-limited and capped per day (it costs money).
  app.post('/api/explain', requireToken, async (c) => {
    if (!llmAvailable()) return err(c, 'UNAVAILABLE', 'Explanations need ANTHROPIC_API_KEY on the server');
    const lim = limited(c, explainLimiter);
    if (lim) return lim;
    const today = new Date().toISOString().slice(0, 10);
    if (today !== explainDay) {
      explainDay = today;
      explainToday = 0;
    }
    if (isPublic && explainToday >= EXPLAIN_DAILY_CAP)
      return err(c, 'RATE_LIMITED', 'Daily explanation budget used up');
    const body = await readBody(c);
    if (body instanceof Response) return body;
    const p = z
      .object({
        verdict: z.enum(['PASS', 'HOLD', 'STOP']),
        findings: z.array(z.any()).max(20),
        summary: z.string().max(4000),
      })
      .safeParse(body);
    if (!p.success) return err(c, 'INVALID_BODY', 'Invalid explain request');
    try {
      explainToday++;
      publicCounters.explanations++;
      const text = await explainDecision(
        { verdict: p.data.verdict, findings: p.data.findings, agentMessage: '' },
        p.data.summary,
        cache,
      );
      return c.json({ text, model: 'claude-haiku-5-5' });
    } catch (e) {
      console.error(JSON.stringify({ level: 'error', at: 'explain', message: (e as Error).message }));
      return err(c, 'UNAVAILABLE', 'The explanation service is unavailable right now');
    }
  });

  // AI-proposed alternatives: every name is verified against the registry before it is returned.
  app.post('/api/suggest', requireToken, async (c) => {
    if (!llmAvailable()) return err(c, 'UNAVAILABLE', 'Suggestions need ANTHROPIC_API_KEY on the server');
    const lim = limited(c, explainLimiter);
    if (lim) return lim;
    const body = await readBody(c);
    if (body instanceof Response) return body;
    const p = z
      .object({
        ecosystem: z.enum(['npm', 'pypi']),
        name: z.string().min(1).max(214),
        context: z.string().max(500).default(''),
      })
      .safeParse(body);
    if (!p.success) return err(c, 'INVALID_BODY', 'Invalid suggest request');
    try {
      const names = await suggestPackageNames(p.data.ecosystem, p.data.name, p.data.context);
      const { policy } = loadConfig(isPublic ? '' : opts.cwd);
      const ctx = makeContext(opts.cwd);
      const verified = names.length
        ? await verifiedAlternatives(p.data.ecosystem, p.data.name, { fetcher, cache, policy, ctx }, names)
        : [];
      const proposedSet = new Set(names);
      return c.json({ proposed: names, verified: verified.filter((v) => proposedSet.has(v.name)) });
    } catch (e) {
      console.error(JSON.stringify({ level: 'error', at: 'suggest', message: (e as Error).message }));
      return err(c, 'UNAVAILABLE', 'The suggestion service is unavailable right now');
    }
  });

  if (!isPublic && opts.store) {
    const store = opts.store;
    app.get('/api/events', (c) => {
      const verdict = c.req.query('verdict');
      const v = verdict === 'PASS' || verdict === 'HOLD' || verdict === 'STOP' ? verdict : undefined;
      const events = store.listEvents({
        limit: Number(c.req.query('limit') ?? 50),
        before: Number(c.req.query('before') ?? 0) || undefined,
        verdict: v,
      });
      return c.json({ events, nextBefore: events.length ? events[events.length - 1].id : null });
    });
    app.get('/api/events/stream', (c) =>
      streamSSE(c, async (stream) => {
        let last = Number(c.req.query('after') ?? store.lastEvent()?.id ?? 0);
        let alive = true;
        stream.onAbort(() => {
          alive = false;
        });
        await stream.writeSSE({ event: 'hello', data: JSON.stringify({ last }) });
        let ticks = 0;
        while (alive) {
          const rows = store.listEvents({ after: last, limit: 100 });
          for (const r of rows) {
            await stream.writeSSE({ event: 'decision', data: JSON.stringify(r), id: String(r.id) });
            last = r.id;
            // A follow-up changes how its parent renders (self-heal card).
            if (r.followup_of) {
              const parent = store.getEvent(r.followup_of);
              if (parent) await stream.writeSSE({ event: 'update', data: JSON.stringify(parent) });
            }
          }
          if (++ticks % 30 === 0) await stream.writeSSE({ event: 'ping', data: '{}' });
          await stream.sleep(500);
        }
      }),
    );
    app.get('/api/events/:id', (c) => {
      const e = store.getEvent(Number(c.req.param('id')));
      return e ? c.json(e) : err(c, 'NOT_FOUND', 'No such event');
    });
    app.get('/api/stats', (c) => {
      const m = (c.req.query('since') ?? '24h').match(/^(\d+)([hd])$/);
      const hours = m ? Number(m[1]) * (m[2] === 'd' ? 24 : 1) : 24;
      return c.json({ ...store.stats(hours), sinceHours: hours });
    });
    app.get('/api/config', (c) => {
      const cfg = loadConfig(opts.cwd);
      return c.json({
        policy: cfg.policy,
        provenance: cfg.provenance,
        files: cfg.files,
        warnings: cfg.warnings,
        editTarget: editTarget(opts.cwd),
        rules: RULES,
      });
    });
    app.put('/api/config/rules/:id', requireToken, async (c) => {
      const id = c.req.param('id') ?? '';
      if (!RULE_IDS.includes(id)) return err(c, 'NOT_FOUND', `Unknown rule ${id}`);
      const body = await readBody(c);
      if (body instanceof Response) return body;
      const p = LevelBody.safeParse(body);
      if (!p.success) return err(c, 'INVALID_BODY', 'level must be default|pass|hold|stop|off');
      updateConfigFile(editTarget(opts.cwd), (cfg) => {
        cfg.rules ??= {};
        if (p.data.level === 'default') delete cfg.rules[id];
        else cfg.rules[id] = p.data.level;
        return cfg;
      });
      const cfg = loadConfig(opts.cwd);
      return c.json({ policy: cfg.policy, provenance: cfg.provenance });
    });
    const allowEdit = (add: boolean) => async (c: HCtx) => {
      const body = await readBody(c);
      if (body instanceof Response) return body;
      const p = AllowBody.safeParse(body);
      if (!p.success)
        return err(c, 'INVALID_BODY', 'scope must be package|path|command and value a non-empty string');
      if (p.data.scope === 'package' && !/^(npm|pypi):\S+$/.test(p.data.value))
        return err(c, 'INVALID_BODY', 'Package entries look like npm:name or pypi:name');
      const key = ({ package: 'packages', path: 'paths', command: 'commands' } as const)[p.data.scope];
      updateConfigFile(editTarget(opts.cwd), (cfg) => {
        cfg.allow ??= {};
        const list = new Set(cfg.allow[key] ?? []);
        if (add) list.add(p.data.value);
        else list.delete(p.data.value);
        cfg.allow[key] = [...list];
        return cfg;
      });
      const cfg = loadConfig(opts.cwd);
      return c.json({ policy: cfg.policy, provenance: cfg.provenance });
    };
    app.post('/api/allow', requireToken, allowEdit(true));
    app.delete('/api/allow', requireToken, allowEdit(false));
    app.post('/api/explain/:eventId', requireToken, async (c) => {
      if (!llmAvailable()) return err(c, 'UNAVAILABLE', 'Explanations need ANTHROPIC_API_KEY');
      const e = store.getEvent(Number(c.req.param('eventId')));
      if (!e) return err(c, 'NOT_FOUND', 'No such event');
      try {
        const text = await explainDecision(
          { verdict: e.verdict, findings: e.findings, agentMessage: e.agent_message ?? '' },
          e.action_summary,
          cache,
        );
        return c.json({ text, model: 'claude-haiku-5-5' });
      } catch (x) {
        return err(c, 'UNAVAILABLE', `Explanation failed: ${(x as Error).message}`);
      }
    });
  }

  app.all('/api/*', (c) => err(c, 'NOT_FOUND', 'No such endpoint'));

  // Static web app (SPA). The local UI gets its token injected into index.html.
  const root = opts.webRoot ? resolve(opts.webRoot) : null;
  app.get('*', (c) => {
    if (!root || !existsSync(root)) return c.text('Web UI not built. Run: npm run build', 404);
    const rel = normalize(decodeURIComponent(new URL(c.req.url).pathname)).replace(/^([/\\])+/, '');
    let file = join(root, rel);
    if (!file.startsWith(root + sep) && file !== root) return err(c, 'FORBIDDEN', 'Bad path');
    const isAsset = /\.[a-z0-9]+$/i.test(rel);
    if (!isAsset || !existsSync(file)) {
      if (isAsset) return c.text('Not found', 404);
      file = join(root, 'index.html');
    }
    const ext = extname(file);
    if (ext === '.html') {
      let html = readFileSync(file, 'utf8');
      html = html.replace(
        '<meta name="slopstop-mode" content="">',
        `<meta name="slopstop-mode" content="${opts.mode}">`,
      );
      if (!isPublic && opts.token)
        html = html.replace(
          '<meta name="slopstop-token" content="">',
          `<meta name="slopstop-token" content="${opts.token}">`,
        );
      c.header('Cache-Control', 'no-store');
      return c.html(html);
    }
    c.header('Content-Type', MIME[ext] ?? 'application/octet-stream');
    if (/\/assets\//.test(file.replace(/\\/g, '/')))
      c.header('Cache-Control', 'public, max-age=31536000, immutable');
    return c.body(readFileSync(file));
  });

  app.onError((e, c) => {
    console.error(JSON.stringify({ level: 'error', path: c.req.path, message: e.message }));
    return err(c, 'INTERNAL', 'Internal error');
  });

  return app;
}
