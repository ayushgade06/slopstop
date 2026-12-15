import type { Ecosystem, PackageFacts } from '../types.ts';
import {
  type IntelDeps,
  npmDownloads,
  npmMeta,
  osvMalicious,
  pypiDownloads,
  pypiMeta,
  type RegistryMeta,
  SourceUnavailable,
} from './clients.ts';
import { inHallucinationList, popularIndex } from './popular.ts';
import { nearestPopular } from './similarity.ts';

export interface FactsResult {
  facts: PackageFacts;
  errors: { source: string; message: string }[];
  meta?: RegistryMeta;
}

export interface FactsOptions {
  popularTopN?: number;
  typoMaxDistance?: number;
  /** Skip the downloads lookup (e.g. when only existence/advisories/age matter). */
  skipDownloads?: boolean;
}

async function attempt<T>(
  source: string,
  facts: PackageFacts,
  errors: FactsResult['errors'],
  fn: () => Promise<[T, 'live' | 'cache']>,
): Promise<T | undefined> {
  try {
    const [v, how] = await fn();
    facts.sources[source] = how;
    return v;
  } catch (e) {
    facts.sources[source] = 'unavailable';
    errors.push({
      source,
      message: e instanceof SourceUnavailable ? e.message : String((e as Error)?.message ?? e),
    });
    return undefined;
  }
}

/** Gather everything we know about one package. Never throws: failed sources are reported in `errors`. */
export async function gatherFacts(
  eco: Ecosystem,
  name: string,
  deps: IntelDeps,
  opts: FactsOptions = {},
): Promise<FactsResult> {
  const idx = popularIndex(eco, opts.popularTopN ?? 5000);
  const popularDl = idx.downloads.get(name);
  const facts: PackageFacts = {
    ecosystem: eco,
    name,
    exists: true,
    osvMalicious: [],
    inPopularList: popularDl !== undefined,
    inHallucinationList: inHallucinationList(eco, name),
    sources: {},
  };
  const errors: FactsResult['errors'] = [];
  let meta: RegistryMeta | undefined;

  const osvP = attempt('osv', facts, errors, () => osvMalicious(deps, eco, name));

  if (popularDl !== undefined) {
    // Top-N packages come from a dated snapshot; their existence and popularity are known.
    facts.weeklyDownloads = popularDl;
    facts.sources.registry = 'snapshot';
  } else {
    const metaP = attempt('registry', facts, errors, () =>
      eco === 'npm' ? npmMeta(deps, name) : pypiMeta(deps, name),
    );
    meta = await metaP;
    // Only ask the (strictly rate-limited) downloads API about packages that exist.
    const dl =
      eco === 'npm' && meta?.exists !== false && !opts.skipDownloads
        ? await attempt('downloads', facts, errors, () => npmDownloads(deps, name))
        : undefined;
    if (meta) {
      facts.exists = meta.exists;
      facts.createdAt = meta.createdAt;
      facts.latestVersion = meta.latestVersion;
      facts.releaseCount = meta.releaseCount;
      facts.hasInstallScripts = meta.hasInstallScripts;
    }
    if (eco === 'npm') facts.weeklyDownloads = dl ?? (meta?.exists === false ? 0 : null);
    if (facts.exists) {
      const near = nearestPopular(name, idx, opts.typoMaxDistance ?? 2);
      if (near) {
        facts.nearestPopular = near;
        if (eco === 'pypi' && meta?.exists) {
          // pypistats is rate-limited; only ask when the typosquat ratio check needs it.
          facts.weeklyDownloads =
            (await attempt('downloads', facts, errors, () => pypiDownloads(deps, name))) ?? null;
        }
      }
    }
  }
  const osv = await osvP;
  facts.osvMalicious = osv?.all ?? [];
  facts.osvMaliciousVersions = osv?.scoped ?? [];
  return { facts, errors, meta };
}
