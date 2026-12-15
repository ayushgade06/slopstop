import type { Cache, Ecosystem, Fetcher } from '../types.ts';

/** Cache TTLs in seconds (§17.5). */
export const TTL = {
  meta: 6 * 3600,
  downloads: 24 * 3600,
  osv: 3600,
  negative: 15 * 60,
  search: 24 * 3600,
};

export const SOURCE_TIMEOUT_MS = 1200;

export class SourceUnavailable extends Error {
  source: string;
  constructor(source: string, reason: string) {
    super(`${source}: ${reason}`);
    this.source = source;
  }
}

export interface IntelDeps {
  fetcher: Fetcher;
  cache: Cache;
  timeoutMs?: number;
}

async function getJson(
  deps: IntelDeps,
  source: string,
  url: string,
  init?: Parameters<Fetcher>[1],
  minTimeoutMs = 0,
): Promise<{ status: number; body: any }> {
  let res: Awaited<ReturnType<Fetcher>>;
  const signal = AbortSignal.timeout(Math.max(deps.timeoutMs ?? SOURCE_TIMEOUT_MS, minTimeoutMs));
  try {
    res = await deps.fetcher(url, { ...init, signal });
  } catch (e) {
    throw new SourceUnavailable(
      source,
      (e as Error).name === 'TimeoutError' ? 'timeout' : (e as Error).message,
    );
  }
  if (res.status === 404) return { status: 404, body: null };
  if (res.status === 429)
    throw new SourceUnavailable(
      source,
      `rate limited (retry-after ${res.headers.get('retry-after') ?? '?'})`,
    );
  if (res.status >= 400) throw new SourceUnavailable(source, `HTTP ${res.status}`);
  try {
    return { status: res.status, body: await res.json() };
  } catch {
    throw new SourceUnavailable(source, signal.aborted ? 'timeout' : 'invalid JSON');
  }
}

/** Wrap a lookup with the cache. Returns [value, 'live'|'cache']. */
async function cached<T>(
  deps: IntelDeps,
  key: string,
  ttl: (v: T) => number,
  load: () => Promise<T>,
): Promise<[T, 'live' | 'cache']> {
  const hit = deps.cache.get(key);
  if (hit !== undefined) return [hit as T, 'cache'];
  const v = await load();
  deps.cache.set(key, v, ttl(v));
  return [v, 'live'];
}

export interface RegistryMeta {
  exists: boolean;
  createdAt?: string;
  latestVersion?: string;
  releaseCount?: number;
  hasInstallScripts?: boolean;
  securityHolder?: boolean;
  description?: string;
}

const INSTALL_SCRIPTS = ['preinstall', 'install', 'postinstall'];

export function npmMeta(deps: IntelDeps, name: string) {
  return cached<RegistryMeta>(
    deps,
    `npm:meta:${name}`,
    (v) => (v.exists ? TTL.meta : TTL.negative),
    async () => {
      const enc = name.startsWith('@') ? `@${encodeURIComponent(name.slice(1))}` : encodeURIComponent(name);
      const { status, body } = await getJson(deps, 'npm-registry', `https://registry.npmjs.org/${enc}`);
      if (status === 404 || !body || !body.versions || !Object.keys(body.versions).length)
        return { exists: false };
      const latest = body['dist-tags']?.latest as string | undefined;
      const scripts = (latest && body.versions[latest]?.scripts) || {};
      return {
        exists: true,
        createdAt: body.time?.created,
        latestVersion: latest,
        releaseCount: Object.keys(body.versions).length,
        hasInstallScripts: INSTALL_SCRIPTS.some((s) => typeof scripts[s] === 'string'),
        securityHolder: typeof latest === 'string' && /-security$/.test(latest),
        description: typeof body.description === 'string' ? body.description.slice(0, 200) : undefined,
      };
    },
  );
}

export function npmDownloads(deps: IntelDeps, name: string) {
  return cached<number | null>(
    deps,
    `npm:dl:${name}`,
    () => TTL.downloads,
    async () => {
      const { status, body } = await getJson(
        deps,
        'npm-downloads',
        `https://api.npmjs.org/downloads/point/last-week/${name}`,
      );
      if (status === 404 || !body) return null;
      return typeof body.downloads === 'number' ? body.downloads : null;
    },
  );
}

export function pypiMeta(deps: IntelDeps, name: string) {
  return cached<RegistryMeta>(
    deps,
    `pypi:meta:${name}`,
    (v) => (v.exists ? TTL.meta : TTL.negative),
    async () => {
      const { status, body } = await getJson(
        deps,
        'pypi',
        `https://pypi.org/pypi/${encodeURIComponent(name)}/json`,
      );
      if (status === 404 || !body) return { exists: false };
      const releases = (body.releases ?? {}) as Record<
        string,
        { upload_time_iso_8601?: string; upload_time?: string }[]
      >;
      let earliest: string | undefined;
      let count = 0;
      for (const files of Object.values(releases)) {
        if (!files.length) continue;
        count++;
        for (const f of files) {
          const t = f.upload_time_iso_8601 ?? (f.upload_time ? `${f.upload_time}Z` : undefined);
          if (t && (!earliest || t < earliest)) earliest = t;
        }
      }
      return {
        exists: true,
        createdAt: earliest,
        latestVersion: body.info?.version,
        releaseCount: count,
        description: typeof body.info?.summary === 'string' ? body.info.summary.slice(0, 200) : undefined,
      };
    },
  );
}

export function pypiDownloads(deps: IntelDeps, name: string) {
  return cached<number | null>(
    deps,
    `pypi:dl:${name}`,
    () => TTL.downloads,
    async () => {
      const { status, body } = await getJson(
        deps,
        'pypistats',
        `https://pypistats.org/api/packages/${encodeURIComponent(name)}/recent`,
      );
      if (status === 404 || !body) return null;
      return typeof body.data?.last_week === 'number' ? body.data.last_week : null;
    },
  );
}

/**
 * MAL-* advisories (OSSF malicious-packages) that affect one exact version. OSV matches the version
 * server-side, so hijacked releases of a popular package (axios 1.14.1) hit while its clean releases don't.
 * Asking about one version also stays fast for packages with hundreds of CVEs, where an unversioned
 * query takes seconds.
 */
/** OSV's server time varies (0.5–1.5 s); it runs after the registry lookup, inside the hook's 2.5 s deadline. */
const OSV_TIMEOUT_MS = 2000;

export function osvMalicious(deps: IntelDeps, ecosystem: Ecosystem, name: string, version: string) {
  const eco = ecosystem === 'npm' ? 'npm' : 'PyPI';
  return cached<string[]>(
    deps,
    `osv5:${eco}:${name}@${version}`,
    () => TTL.osv,
    async () => {
      // querybatch returns ids only; /v1/query returns every matching CVE in full (300 KB+ for old axios).
      // MAL advisories are listed under their own MAL-* id.
      const { body } = await getJson(
        deps,
        'osv',
        'https://api.osv.dev/v1/querybatch',
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ queries: [{ version, package: { name, ecosystem: eco } }] }),
        },
        OSV_TIMEOUT_MS,
      );
      const vulns = (body?.results?.[0]?.vulns ?? []) as { id: string }[];
      return [...new Set(vulns.map((v) => v.id).filter((id) => id.startsWith('MAL-')))].sort();
    },
  );
}

export function npmSearch(deps: IntelDeps, text: string) {
  return cached<{ name: string; description?: string }[]>(
    deps,
    `npm:search:${text}`,
    () => TTL.search,
    async () => {
      const { body } = await getJson(
        deps,
        'npm-search',
        `https://registry.npmjs.org/-/v1/search?text=${encodeURIComponent(text)}&size=8&popularity=1.0`,
      );
      return ((body?.objects ?? []) as { package: { name: string; description?: string } }[]).map((o) => ({
        name: o.package.name,
        description: o.package.description?.slice(0, 120),
      }));
    },
  );
}
