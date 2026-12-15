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
  /** Version spec the install asked for (e.g. "1.14.1", "^1.2"). Exact versions are checked as given. */
  spec?: string;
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

  // The registry tells us whether the package exists and which version a bare install would get;
  // OSV is then asked about exactly that version.
  meta = await attempt('registry', facts, errors, () =>
    eco === 'npm' ? npmMeta(deps, name) : pypiMeta(deps, name),
  );
  if (meta) {
    facts.exists = meta.exists;
    facts.createdAt = meta.createdAt;
    facts.latestVersion = meta.latestVersion;
    facts.releaseCount = meta.releaseCount;
    facts.hasInstallScripts = meta.hasInstallScripts;
  }
  const exact = opts.spec?.replace(/^[=v]+/, '');
  facts.resolvedVersion =
    exact && /^\d+(\.\d+)*([.+-]?[0-9A-Za-z.]+)?$/.test(exact) ? exact : facts.latestVersion;
  const version = facts.resolvedVersion;
  const osvP =
    meta?.exists && version
      ? attempt('osv', facts, errors, () => osvMalicious(deps, eco, name, version))
      : undefined;

  if (popularDl !== undefined) {
    // Top-N packages come from a dated snapshot: their popularity is known, and they are not typosquats.
    facts.weeklyDownloads = popularDl;
  } else {
    // Only ask the (strictly rate-limited) downloads API about packages that exist.
    const dl =
      eco === 'npm' && meta?.exists !== false && !opts.skipDownloads
        ? await attempt('downloads', facts, errors, () => npmDownloads(deps, name))
        : undefined;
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
  facts.osvMalicious = (await osvP) ?? [];
  return { facts, errors, meta };
}
