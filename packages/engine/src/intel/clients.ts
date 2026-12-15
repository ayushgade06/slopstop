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
): Promise<{ status: number; body: any }> {
  let res: Awaited<ReturnType<Fetcher>>;
  try {
    res = await deps.fetcher(url, {
      ...init,
      signal: AbortSignal.timeout(deps.timeoutMs ?? SOURCE_TIMEOUT_MS),
    });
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
    throw new SourceUnavailable(source, 'invalid JSON');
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

export interface OsvMal {
  /** Advisories that cover every version of the package. */
  all: string[];
  /** Advisories that cover only listed versions (e.g. a hijacked release of a popular package). */
  scoped: { id: string; versions: string[] }[];
}

type OsvVuln = {
  id: string;
  aliases?: string[];
  affected?: { versions?: string[]; ranges?: { events?: Record<string, string>[] }[] }[];
};

/** An advisory is version-scoped when it lists explicit versions and no open-ended range. */
function scopedVersions(v: OsvVuln): string[] | null {
  const aff = v.affected ?? [];
  if (!aff.length) return null;
  const versions: string[] = [];
  for (const a of aff) {
    const openRange = (a.ranges ?? []).some((r) => {
      const ev = r.events ?? [];
      return (
        ev.some((e) => 'introduced' in e) &&
        !ev.some((e) => 'fixed' in e || 'last_affected' in e || 'limit' in e)
      );
    });
    if (openRange || !a.versions?.length) return null;
    versions.push(...a.versions);
  }
  return versions;
}

export function osvMalicious(deps: IntelDeps, ecosystem: Ecosystem, name: string) {
  const eco = ecosystem === 'npm' ? 'npm' : 'PyPI';
  return cached<OsvMal>(
    deps,
    `osv2:${eco}:${name}`,
    () => TTL.osv,
    async () => {
      const { body } = await getJson(deps, 'osv', 'https://api.osv.dev/v1/query', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ package: { name, ecosystem: eco } }),
      });
      const vulns = (body?.vulns ?? []) as OsvVuln[];
      const all = new Set<string>();
      const scoped: OsvMal['scoped'] = [];
      for (const v of vulns) {
        const id = [v.id, ...(v.aliases ?? [])].find((x) => x.startsWith('MAL-'));
        if (!id) continue;
        const versions = scopedVersions(v);
        if (versions) scoped.push({ id, versions });
        else all.add(id);
      }
      return { all: [...all].sort(), scoped };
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
