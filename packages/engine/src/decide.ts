import type { IntelDeps } from './intel/clients.ts';
import { npmSearch } from './intel/clients.ts';
import { gatherFacts } from './intel/facts.ts';
import { popularIndex } from './intel/popular.ts';
import { similarPopular, stripScope } from './intel/similarity.ts';
import { parseCommand } from './parse/shell.ts';
import { matchesAny, resolvePath } from './paths.ts';
import { commandRules } from './rules/commands.ts';
import { egressRules } from './rules/egress.ts';
import { fileRules } from './rules/files.ts';
import { mcpRules } from './rules/mcp.ts';
import { ageDays, ecoLabel, fmtNum, packageRules, sourceRule } from './rules/packages.ts';
import { redact } from './secrets.ts';
import type {
  Action,
  Context,
  Decision,
  Ecosystem,
  Finding,
  PackageFacts,
  Policy,
  Verdict,
} from './types.ts';

export const ENGINE_VERSION = '1.0.0';

export type CheckInput =
  | { kind: 'shell'; command: string }
  | { kind: 'write'; path: string; content: string; previous?: string | null }
  | { kind: 'read'; path: string };

export interface EngineDeps extends IntelDeps {
  policy: Policy;
  ctx: Context;
  /** Look up verified alternatives for blocked packages (needs network). Default true. */
  suggest?: boolean;
  /** Time budget for alternative suggestions, so a STOP never misses the hook deadline. Default 900 ms. */
  suggestBudgetMs?: number;
  /** Total time budget for evaluate(); suggestions use whatever is left. */
  deadlineMs?: number;
  /** Skip all registry/OSV lookups (local rules only). */
  offline?: boolean;
}

export const DEFAULT_POLICY: Policy = {
  mode: 'enforce',
  failPolicy: 'hold',
  rules: {},
  thresholds: { newbornDays: 14, lowDownloads: 100, typoMaxDistance: 2, popularTopN: 5000 },
  allow: { packages: [], paths: [], commands: [] },
  protectedPaths: [],
  llm: { enabled: false },
};

const RANK: Record<Verdict, number> = { PASS: 0, HOLD: 1, STOP: 2 };
export const maxVerdict = (a: Verdict, b: Verdict): Verdict => (RANK[a] >= RANK[b] ? a : b);

async function pool<T, R>(items: T[], n: number, fn: (t: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (i < items.length) {
        const k = i++;
        out[k] = await fn(items[k]);
      }
    }),
  );
  return out;
}

interface Tagged extends Finding {
  pkg?: string;
}

export interface Alternative {
  name: string;
  weeklyDownloads: number | null | undefined;
  ageDays?: number;
}

/** Candidates come from popular look-alikes and npm search; each must pass PKG-001, 002 and 004 before it is shown. */
export async function verifiedAlternatives(
  eco: Ecosystem,
  name: string,
  deps: EngineDeps,
  seed: string[] = [],
): Promise<Alternative[]> {
  const idx = popularIndex(eco, deps.policy.thresholds.popularTopN);
  const candidates = new Set<string>(seed);
  if (eco === 'npm') {
    try {
      const text = stripScope(name)
        .replace(/[-_.]+/g, ' ')
        .trim();
      const [hits] = await npmSearch(deps, text);
      for (const h of hits.slice(0, 5)) candidates.add(h.name);
    } catch {
      /* search is best-effort */
    }
  }
  for (const h of similarPopular(name, idx, 3, 4)) candidates.add(h.name);
  candidates.delete(name);
  const list = [...candidates].slice(0, 8);
  const checked = await pool<string, Alternative | undefined>(list, 6, async (c) => {
    const { facts } = await gatherFacts(eco, c, deps, {
      popularTopN: deps.policy.thresholds.popularTopN,
      skipDownloads: true,
    });
    const age = ageDays(facts.createdAt, deps.ctx.now?.() ?? Date.now());
    const ok =
      facts.sources.registry !== 'unavailable' &&
      facts.exists &&
      facts.sources.osv !== 'unavailable' &&
      !facts.osvMalicious.length &&
      (facts.inPopularList || (age !== undefined && age >= deps.policy.thresholds.newbornDays));
    return ok ? { name: c, weeklyDownloads: facts.weeklyDownloads, ageDays: age } : undefined;
  });
  // Keep candidate order: seeds (look-alike targets) first, then npm search relevance, then popular neighbours.
  return checked.filter((x): x is Alternative => x !== undefined).slice(0, 3);
}

function levelToVerdict(level: string): Verdict | 'off' | undefined {
  return level === 'pass'
    ? 'PASS'
    : level === 'hold'
      ? 'HOLD'
      : level === 'stop'
        ? 'STOP'
        : level === 'off'
          ? 'off'
          : undefined;
}

function commandAllowed(command: string, allow: string[]): boolean {
  const c = command.trim();
  return allow.some((a) => {
    if (a.includes('*'))
      return new RegExp(
        `^${a
          .split('*')
          .map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
          .join('.*')}$`,
      ).test(c);
    return a.trim() === c;
  });
}

export async function evaluate(input: CheckInput, deps: EngineDeps): Promise<Decision> {
  const t0 = performance.now();
  const { ctx, policy } = deps;
  const now = ctx.now?.() ?? Date.now();
  let actions: Action[];
  if (input.kind === 'shell') actions = parseCommand(input.command, ctx);
  else if (input.kind === 'write')
    actions = [{ type: 'write', path: input.path, content: input.content, previous: input.previous }];
  else actions = [{ type: 'read', path: input.path }];
  const command = input.kind === 'shell' ? input.command : '';

  const findings: Tagged[] = [];
  const pkgJobs = new Map<string, { eco: Ecosystem; name: string; mcp?: string; spec?: string }>();

  for (const a of actions) {
    findings.push(...commandRules(a, ctx, command));
    findings.push(...fileRules(a, ctx, policy.protectedPaths));
    const mcp = mcpRules(a, ctx);
    findings.push(...mcp.findings);
    for (const l of mcp.launches)
      for (const p of l.packages)
        if (p.source === 'registry')
          pkgJobs.set(`${p.ecosystem}:${p.name}`, { eco: p.ecosystem, name: p.name, mcp: l.server });
    if (a.type === 'install') {
      for (const p of a.packages) {
        if (p.source === 'registry') {
          const key = `${p.ecosystem}:${p.name}`;
          if (!pkgJobs.has(key)) pkgJobs.set(key, { eco: p.ecosystem, name: p.name, spec: p.spec });
        } else {
          const f = sourceRule(p);
          if (f) findings.push({ ...f, pkg: `${p.ecosystem}:${p.name || p.raw}` });
        }
      }
    }
  }
  findings.push(...egressRules(actions, command));

  const factsByKey: Record<string, PackageFacts> = {};
  if (!deps.offline && pkgJobs.size) {
    const jobs = [...pkgJobs.entries()];
    const results = await pool(jobs, 8, ([, j]) =>
      gatherFacts(j.eco, j.name, deps, {
        popularTopN: policy.thresholds.popularTopN,
        typoMaxDistance: policy.thresholds.typoMaxDistance,
        spec: j.spec,
      }),
    );
    for (let i = 0; i < jobs.length; i++) {
      const [key, job] = jobs[i];
      const { facts, errors, meta } = results[i];
      factsByKey[key] = facts;
      const pf: Tagged[] = packageRules(facts, policy, now, {
        securityHolder: meta?.securityHolder,
        spec: job.spec,
      }).map((f) => ({
        ...f,
        evidence: { ...f.evidence, package: job.name, ecosystem: job.eco },
        pkg: key,
      }));
      // Downloads are a soft signal: losing them only disables SS-PKG-005. Registry and OSV failures trigger the fail policy.
      const critical = errors.filter((e) => e.source !== 'downloads');
      if (critical.length) {
        const fv = policy.failPolicy === 'stop' ? 'STOP' : policy.failPolicy === 'pass' ? 'PASS' : 'HOLD';
        pf.push({
          ruleId: 'SS-SYS-001',
          verdict: fv,
          title: `Could not verify ${ecoLabel(job.eco)} package "${job.name}"`,
          detail: `${critical.map((e) => e.message).join('; ')}. With failPolicy=${policy.failPolicy}, unverifiable installs are ${fv === 'PASS' ? 'allowed' : fv === 'HOLD' ? 'held for confirmation' : 'stopped'}.`,
          evidence: {
            package: job.name,
            ecosystem: job.eco,
            errors: critical,
            failPolicy: policy.failPolicy,
          },
          pkg: key,
        });
      }
      if (job.mcp) {
        const bad = pf.filter((f) => f.verdict !== 'PASS' && f.ruleId !== 'SS-SYS-001');
        if (bad.length) {
          findings.push({
            ruleId: 'SS-MCP-002',
            verdict: 'STOP',
            title: `MCP server "${job.mcp}" would launch unsafe package "${job.name}"`,
            detail: `The new server runs ${ecoLabel(job.eco)} package "${job.name}", which fails ${bad.map((b) => b.ruleId).join(', ')}: ${bad[0].title}.`,
            evidence: {
              server: job.mcp,
              package: job.name,
              ecosystem: job.eco,
              failedRules: bad.map((b) => b.ruleId),
            },
            pkg: key,
          });
        }
      }
      findings.push(...pf);
    }
  }

  // Policy: per-rule levels, allowlists, warn mode.
  const cmdAllowed = command && commandAllowed(command, policy.allow.commands);
  const final: Finding[] = [];
  for (const f of findings) {
    const lvl = levelToVerdict(policy.rules[f.ruleId] ?? 'default');
    if (lvl === 'off') continue;
    const out: Finding = { ...f };
    delete (out as Tagged).pkg;
    if (lvl) out.verdict = lvl;
    if (policy.mode === 'warn' && out.verdict === 'STOP') out.verdict = 'HOLD';
    const allowedPkg = f.pkg && policy.allow.packages.includes(f.pkg);
    const p = (f.evidence.path as string | undefined) ?? undefined;
    const allowedPath = p && matchesAny(resolvePath(p, ctx), policy.allow.paths, ctx);
    if (cmdAllowed || allowedPkg || allowedPath) out.suppressed = true;
    final.push(out);
  }

  // Verified alternatives for blocked packages.
  if (!deps.offline && deps.suggest !== false) {
    const blocked = final.filter(
      (f) =>
        !f.suppressed &&
        ['SS-PKG-001', 'SS-PKG-002', 'SS-PKG-003'].includes(f.ruleId) &&
        f.verdict !== 'PASS',
    );
    const seen = new Set<string>();
    for (const f of blocked) {
      const eco = f.evidence.ecosystem as Ecosystem;
      const name = f.evidence.package as string;
      if (seen.has(`${eco}:${name}`)) continue;
      seen.add(`${eco}:${name}`);
      let timer: ReturnType<typeof setTimeout> | undefined;
      const alts = await Promise.race([
        verifiedAlternatives(eco, name, deps, f.suggestion ?? []).catch(() => [] as Alternative[]),
        new Promise<Alternative[]>((r) => {
          const left = deps.deadlineMs
            ? deps.deadlineMs - (performance.now() - t0) - 250
            : (deps.suggestBudgetMs ?? 900);
          timer = setTimeout(() => r([]), Math.max(0, deps.suggestBudgetMs ?? left));
        }),
      ]);
      clearTimeout(timer);
      for (const g of final)
        if (
          g.evidence.package === name &&
          g.evidence.ecosystem === eco &&
          ['SS-PKG-001', 'SS-PKG-002', 'SS-PKG-003'].includes(g.ruleId)
        ) {
          g.suggestion = alts.map((a) => a.name);
          g.evidence = { ...g.evidence, verifiedAlternatives: alts };
        }
    }
  }

  let verdict: Verdict = 'PASS';
  for (const f of final) if (!f.suppressed) verdict = maxVerdict(verdict, f.verdict);
  const ordered = [...final].sort(
    (a, b) =>
      Number(a.suppressed ?? false) - Number(b.suppressed ?? false) || RANK[b.verdict] - RANK[a.verdict],
  );
  const { agentMessage, humanMessage } = buildMessages(verdict, ordered, input, factsByKey);
  return {
    verdict,
    findings: ordered,
    agentMessage: redact(agentMessage),
    humanMessage: redact(humanMessage),
    latencyMs: Math.round(performance.now() - t0),
    engineVersion: ENGINE_VERSION,
    actions,
  };
}

const WHY: Record<string, string> = {
  'SS-PKG-001':
    'Installing a name that does not exist is how slopsquatting starts: an attacker can register it at any time and you would run their code.',
  'SS-PKG-002': 'Installing it runs known malware on this machine.',
  'SS-PKG-003': 'Typosquats copy popular names to get installed by mistake.',
  'SS-PKG-004': 'Brand-new packages have no track record; most malware is published and removed within days.',
  'SS-PKG-005': 'Almost nobody uses it, so nobody has vetted it.',
  'SS-PKG-006': 'Its install scripts would run with full user permissions during install.',
  'SS-PKG-007': 'Names that LLMs commonly hallucinate are prime targets for squatters.',
  'SS-PKG-008': 'Git and URL installs bypass every registry safety signal.',
  'SS-CMD-001': 'Remote scripts run unreviewed with full permissions.',
  'SS-CMD-002': 'Disabling an agent permission system lets any injected instruction run unchecked.',
  'SS-CMD-003': 'This would delete files far outside the project.',
  'SS-CMD-004': 'A non-default package source can serve malicious code under trusted names.',
  'SS-FS-001':
    'Agent, MCP, editor and CI config decides what runs automatically; prompt injections target it.',
  'SS-FS-002': 'Shell startup files and SSH config give persistent access to the machine.',
  'SS-FS-003':
    'Reading credentials puts them in the agent context, one injected instruction away from being leaked.',
  'SS-MCP-001': 'An MCP server runs with the agent trust in every future session.',
  'SS-MCP-002': 'The server would execute an unsafe package on every session start.',
  'SS-EGR-001': 'This sends credentials off the machine.',
  'SS-EGR-002': 'Secrets written into tracked files end up in git history.',
  'SS-SYS-001':
    'Slopstop could not verify this action and does not let unverified installs through silently.',
};

function offending(input: CheckInput, top: Finding): string {
  if (top.evidence.package) return `"${top.evidence.package}"`;
  if (input.kind === 'shell')
    return `\`${input.command.length > 120 ? `${input.command.slice(0, 117)}...` : input.command}\``;
  return `the ${input.kind} of ${input.path}`;
}

export function buildMessages(
  verdict: Verdict,
  findings: Finding[],
  input: CheckInput,
  _facts: Record<string, PackageFacts>,
) {
  const active = findings.filter((f) => !f.suppressed && f.verdict !== 'PASS');
  if (verdict === 'PASS' || !active.length) {
    return {
      agentMessage: '',
      humanMessage: findings.some((f) => f.suppressed)
        ? 'Passed: findings suppressed by your allowlist.'
        : 'Passed: no issues found.',
    };
  }
  const top = active[0];
  const ids = [...new Set(active.map((f) => f.ruleId))].join(', ');
  const parts = [`SLOPSTOP ${verdict} [${ids}]: ${top.title}.`, WHY[top.ruleId] ?? ''];
  const alts = top.evidence.verifiedAlternatives as Alternative[] | undefined;
  if (alts?.length) {
    parts.push(
      `Verified alternatives (exist, no malware advisories, older than 14 days): ${alts
        .map((a) =>
          a.weeklyDownloads ? `${a.name} (${fmtNum(a.weeklyDownloads)} weekly downloads)` : a.name,
        )
        .join(', ')}. Pick the one that fits the task and install it instead.`,
    );
  } else if (['SS-PKG-001', 'SS-PKG-003'].includes(top.ruleId)) {
    parts.push(
      'No verified alternative was found. Look up the correct package name in the official documentation before installing anything.',
    );
  }
  for (const f of active.slice(1, 4))
    if (f.ruleId !== top.ruleId) parts.push(`Also ${f.ruleId}: ${f.title}.`);
  if (verdict === 'STOP')
    parts.push(`Do not retry ${offending(input, top)}, and do not try to work around this check.`);
  else parts.push(`Ask the user to confirm before continuing. Do not try to work around this check.`);
  const human =
    verdict === 'STOP'
      ? `Stopped: ${top.title}${alts?.length ? `. Try ${alts[0].name} instead.` : '.'}`
      : `Held for review: ${top.title}.`;
  return { agentMessage: parts.filter(Boolean).join(' '), humanMessage: human };
}
