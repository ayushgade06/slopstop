import { DEFAULT_POLICY, type EngineDeps, MemoryCache } from '../src/index.ts';
import type { Fetcher, Policy } from '../src/types.ts';

export const NOW = Date.parse('2026-12-15T00:00:00Z');
export const daysAgo = (d: number) => new Date(NOW - d * 86_400_000).toISOString();

export interface FakePkg {
  created?: string;
  downloads?: number;
  versions?: number;
  scripts?: Record<string, string>;
  mal?: string[];
  latest?: string;
}

/** A fake registry: npm + PyPI + OSV + npm search, driven by a table. Missing names are 404. */
export function fakeFetcher(
  table: Record<string, FakePkg>,
  opts: { fail?: RegExp; search?: string[]; calls?: string[] } = {},
): Fetcher {
  return async (url, init) => {
    opts.calls?.push(url);
    const res = (status: number, body: unknown) => ({
      status,
      headers: { get: () => null },
      json: async () => body,
    });
    if (opts.fail?.test(url)) throw new Error('network down');
    if (url.startsWith('https://api.osv.dev')) {
      // Versioned /v1/query: `mal` advisories affect every version, `malVersions` only the listed ones.
      const { version, package: p } = JSON.parse(init!.body!).queries[0];
      const key = `${p.ecosystem === 'npm' ? 'npm' : 'pypi'}:${p.name}`;
      const scoped = (table[key] as any)?.malVersions as Record<string, string[]> | undefined;
      const ids = [
        ...(table[key]?.mal ?? []),
        ...Object.entries(scoped ?? {})
          .filter(([, vs]) => vs.includes(version))
          .map(([id]) => id),
      ];
      return res(200, { results: [{ vulns: ids.map((id) => ({ id })) }] });
    }
    if (url.includes('/-/v1/search')) {
      return res(200, { objects: (opts.search ?? []).map((name) => ({ package: { name } })) });
    }
    let m = url.match(/^https:\/\/registry\.npmjs\.org\/(.+)$/);
    if (m) {
      const name = decodeURIComponent(m[1]);
      const p = table[`npm:${name}`];
      if (!p) return res(404, { error: 'Not found' });
      const latest = p.latest ?? '1.0.0';
      const versions: Record<string, unknown> = {};
      for (let i = 0; i < (p.versions ?? 3); i++)
        versions[i === 0 ? latest : `0.${i}.0`] = { scripts: i === 0 ? (p.scripts ?? {}) : {} };
      return res(200, { 'dist-tags': { latest }, time: { created: p.created ?? daysAgo(1000) }, versions });
    }
    m = url.match(/downloads\/point\/last-week\/(.+)$/);
    if (m) {
      const p = table[`npm:${decodeURIComponent(m[1])}`];
      return p ? res(200, { downloads: p.downloads ?? 100000 }) : res(404, {});
    }
    m = url.match(/pypi\.org\/pypi\/([^/]+)\/json/);
    if (m) {
      const p = table[`pypi:${decodeURIComponent(m[1])}`];
      if (!p) return res(404, {});
      const releases: Record<string, unknown[]> = {};
      for (let i = 0; i < (p.versions ?? 5); i++)
        releases[`1.${i}`] = [{ upload_time_iso_8601: p.created ?? daysAgo(1000) }];
      return res(200, { info: { version: '1.0' }, releases });
    }
    m = url.match(/pypistats\.org\/api\/packages\/([^/]+)\/recent/);
    if (m) {
      const p = table[`pypi:${decodeURIComponent(m[1])}`];
      return p ? res(200, { data: { last_week: p.downloads ?? 1000 } }) : res(404, {});
    }
    return res(404, {});
  };
}

export function deps(
  fetcher: Fetcher,
  policy: Partial<Policy> = {},
  extra: Partial<EngineDeps> = {},
): EngineDeps {
  return {
    fetcher,
    cache: new MemoryCache(() => NOW),
    policy: {
      ...DEFAULT_POLICY,
      ...policy,
      thresholds: { ...DEFAULT_POLICY.thresholds, ...policy.thresholds },
    },
    ctx: { cwd: '/home/u/proj', home: '/home/u', platform: 'linux', now: () => NOW, readFile: () => null },
    ...extra,
  };
}
