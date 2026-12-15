import type { Finding, PackageFacts, PkgRef, Policy } from '../types.ts';

const DAY = 86_400_000;

export function ageDays(createdAt: string | undefined, now: number): number | undefined {
  if (!createdAt) return undefined;
  const t = Date.parse(createdAt);
  return Number.isNaN(t) ? undefined : Math.floor((now - t) / DAY);
}

export function fmtNum(n: number | null | undefined): string {
  if (n == null) return 'unknown';
  if (n >= 1e6) return `${(n / 1e6).toFixed(1).replace(/\.0$/, '')}M`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(1).replace(/\.0$/, '')}K`;
  return String(n);
}

export function ecoLabel(eco: string) {
  return eco === 'npm' ? 'npm' : 'PyPI';
}

/** Package rules SS-PKG-001…007. Pure: facts in, findings out. */
export function packageRules(
  facts: PackageFacts,
  policy: Policy,
  now: number,
  opts: { securityHolder?: boolean; spec?: string } = {},
): Finding[] {
  const out: Finding[] = [];
  const eco = ecoLabel(facts.ecosystem);
  const q = `"${facts.name}"`;
  const registryKnown = facts.sources.registry !== 'unavailable';

  if (registryKnown && !facts.exists) {
    out.push({
      ruleId: 'SS-PKG-001',
      verdict: 'STOP',
      title: `${eco} package ${q} does not exist`,
      detail: `The ${eco} registry returned 404 for ${q}. Nonexistent names usually come from model hallucinations, and anyone can register them later (slopsquatting).`,
      evidence: { registry: '404 Not Found', ecosystem: facts.ecosystem, package: facts.name },
    });
  }

  // Hijacked releases of an otherwise legitimate package: STOP only when that exact version is requested.
  const bad = (facts.osvMaliciousVersions ?? []).filter(
    (a) => opts.spec && a.versions.includes(opts.spec.replace(/^[=v]+/, '')),
  );
  if (bad.length && !facts.osvMalicious.length) {
    out.push({
      ruleId: 'SS-PKG-002',
      verdict: 'STOP',
      title: `${q}@${opts.spec} is a known malicious release`,
      detail: `OSV lists ${bad.map((a) => a.id).join(', ')} for these versions of ${q}: ${[...new Set(bad.flatMap((a) => a.versions))].join(', ')}. Install a different version.`,
      evidence: {
        osv: bad.map((a) => a.id),
        maliciousVersions: [...new Set(bad.flatMap((a) => a.versions))],
        requested: opts.spec,
      },
    });
  }
  if (facts.osvMalicious.length || opts.securityHolder) {
    out.push({
      ruleId: 'SS-PKG-002',
      verdict: 'STOP',
      title: `${q} is a known malicious package`,
      detail: facts.osvMalicious.length
        ? `OSV lists ${facts.osvMalicious.join(', ')} for ${eco} package ${q}.`
        : `npm replaced ${q} with a security holding package (${facts.latestVersion}), which it does after removing malware.`,
      evidence: {
        osv: facts.osvMalicious,
        securityHolder: Boolean(opts.securityHolder),
        latestVersion: facts.latestVersion,
      },
    });
  }

  if (!facts.exists) return out;
  const age = ageDays(facts.createdAt, now);

  const near = facts.nearestPopular;
  if (near && !facts.inPopularList) {
    const dl = facts.weeklyDownloads;
    const ratioOk = dl == null ? true : near.weeklyDownloads > 0 && dl < near.weeklyDownloads * 0.01;
    if (ratioOk) {
      const young = age !== undefined && age < 90;
      out.push({
        ruleId: 'SS-PKG-003',
        verdict: young ? 'STOP' : 'HOLD',
        title: `${q} looks like a typosquat of "${near.name}"`,
        detail: `${q} is ${near.reason === 'edit-distance' ? `${near.distance} edit${near.distance === 1 ? '' : 's'} away from` : `a ${near.reason} variant of`} the popular package "${near.name}" (${fmtNum(near.weeklyDownloads)} weekly downloads) but has ${fmtNum(dl)}${age !== undefined ? ` and is ${age} days old` : ''}.`,
        evidence: {
          lookalikeOf: near.name,
          distance: near.distance,
          technique: near.reason,
          popularWeeklyDownloads: near.weeklyDownloads,
          weeklyDownloads: dl,
          ageDays: age,
        },
        suggestion: [near.name],
      });
    }
  }

  if (age !== undefined && age < policy.thresholds.newbornDays) {
    out.push({
      ruleId: 'SS-PKG-004',
      verdict: 'HOLD',
      title: `${q} was first published ${age} day${age === 1 ? '' : 's'} ago`,
      detail: `Packages younger than ${policy.thresholds.newbornDays} days have no track record; most malicious packages are caught and removed within days.`,
      evidence: { createdAt: facts.createdAt, ageDays: age },
    });
  }

  let lowUse = false;
  if (
    facts.ecosystem === 'npm' &&
    typeof facts.weeklyDownloads === 'number' &&
    facts.weeklyDownloads < policy.thresholds.lowDownloads &&
    !facts.inPopularList
  ) {
    lowUse = true;
    out.push({
      ruleId: 'SS-PKG-005',
      verdict: 'HOLD',
      title: `${q} has only ${facts.weeklyDownloads} weekly downloads`,
      detail: `Under ${policy.thresholds.lowDownloads} weekly downloads means almost nobody depends on it. Confirm it is the package you meant.`,
      evidence: { weeklyDownloads: facts.weeklyDownloads, threshold: policy.thresholds.lowDownloads },
    });
  }
  if (
    facts.ecosystem === 'pypi' &&
    !facts.inPopularList &&
    (facts.releaseCount ?? 99) < 3 &&
    age !== undefined &&
    age < 90
  ) {
    lowUse = true;
    out.push({
      ruleId: 'SS-PKG-005',
      verdict: 'HOLD',
      title: `${q} has ${facts.releaseCount} release${facts.releaseCount === 1 ? '' : 's'} and is ${age} days old`,
      detail: 'PyPI packages with fewer than 3 releases in their first 90 days have no track record.',
      evidence: { releaseCount: facts.releaseCount, ageDays: age },
    });
  }

  const newborn = age !== undefined && age < policy.thresholds.newbornDays;
  if (facts.hasInstallScripts && (newborn || lowUse)) {
    out.push({
      ruleId: 'SS-PKG-006',
      verdict: 'STOP',
      title: `${q} runs install scripts and is unproven`,
      detail: `${q} declares preinstall/install/postinstall scripts, which run with your permissions the moment it installs, and it is ${newborn ? 'brand new' : 'barely used'}.`,
      evidence: { hasInstallScripts: true, ageDays: age, weeklyDownloads: facts.weeklyDownloads },
    });
  }

  if (facts.inHallucinationList) {
    out.push({
      ruleId: 'SS-PKG-007',
      verdict: 'HOLD',
      title: `${q} is a known hallucinated name that now exists`,
      detail: `${q} appears in a published list of package names that LLMs invent. It exists now, so someone registered it: possibly a squat.`,
      evidence: { hallucinationList: true, createdAt: facts.createdAt },
    });
  }
  return out;
}

export function sourceRule(ref: PkgRef): Finding | undefined {
  if (ref.source !== 'git' && ref.source !== 'url') return undefined;
  return {
    ruleId: 'SS-PKG-008',
    verdict: 'HOLD',
    title: `Installing from a ${ref.source === 'git' ? 'git repository' : 'URL'}`,
    detail: `"${ref.raw}" skips the registry, so there is no age, download or advisory record to check.`,
    evidence: { source: ref.source, spec: ref.raw },
  };
}
