import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_POLICY, type Policy, RULE_IDS } from '@slopstop/engine';
import { z } from 'zod';

export const CONFIG_FILE = 'slopstop.config.json';

export function slopstopHome(): string {
  return process.env.SLOPSTOP_HOME || join(homedir(), '.slopstop');
}

export function ensureHome(): string {
  const h = slopstopHome();
  mkdirSync(h, { recursive: true });
  return h;
}

const level = z.enum(['default', 'pass', 'hold', 'stop', 'off']);

export const PolicySchema = z
  .object({
    mode: z.enum(['enforce', 'warn']),
    failPolicy: z.enum(['pass', 'hold', 'stop']),
    rules: z.record(z.string().regex(/^SS-[A-Z]+-\d{3}$/), level),
    thresholds: z
      .object({
        newbornDays: z.number().int().min(0).max(3650),
        lowDownloads: z.number().int().min(0),
        typoMaxDistance: z.number().int().min(0).max(4),
        popularTopN: z.number().int().min(100).max(5000),
      })
      .partial(),
    allow: z
      .object({ packages: z.array(z.string()), paths: z.array(z.string()), commands: z.array(z.string()) })
      .partial(),
    protectedPaths: z.array(z.string()),
    llm: z.object({ enabled: z.boolean() }).partial(),
  })
  .partial();

export type PartialPolicy = z.infer<typeof PolicySchema>;

export interface LoadedConfig {
  policy: Policy;
  /** Where each top-level value came from. */
  provenance: Record<string, 'default' | 'user' | 'repo'>;
  files: { user: string; repo: string | null };
  warnings: string[];
}

function readPartial(file: string, warnings: string[]): PartialPolicy | undefined {
  if (!existsSync(file)) return undefined;
  try {
    const parsed = PolicySchema.safeParse(JSON.parse(readFileSync(file, 'utf8')));
    if (!parsed.success) {
      warnings.push(
        `${file} is invalid and was ignored: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`,
      );
      return undefined;
    }
    return parsed.data;
  } catch (e) {
    warnings.push(`${file} could not be parsed and was ignored: ${(e as Error).message}`);
    return undefined;
  }
}

function merge(
  base: Policy,
  p: PartialPolicy | undefined,
  tag: 'user' | 'repo',
  prov: LoadedConfig['provenance'],
): Policy {
  if (!p) return base;
  const out: Policy = structuredClone(base);
  if (p.mode) {
    out.mode = p.mode;
    prov.mode = tag;
  }
  if (p.failPolicy) {
    out.failPolicy = p.failPolicy;
    prov.failPolicy = tag;
  }
  if (p.rules)
    for (const [k, v] of Object.entries(p.rules)) {
      out.rules[k] = v;
      prov[`rules.${k}`] = tag;
    }
  if (p.thresholds)
    for (const [k, v] of Object.entries(p.thresholds))
      if (v !== undefined) {
        (out.thresholds as any)[k] = v;
        prov[`thresholds.${k}`] = tag;
      }
  if (p.allow) {
    for (const k of ['packages', 'paths', 'commands'] as const) {
      if (p.allow[k]) {
        out.allow[k] = [...new Set([...out.allow[k], ...p.allow[k]!])];
        prov[`allow.${k}`] = tag;
      }
    }
  }
  if (p.protectedPaths) {
    out.protectedPaths = [...new Set([...out.protectedPaths, ...p.protectedPaths])];
    prov.protectedPaths = tag;
  }
  if (p.llm?.enabled !== undefined) {
    out.llm.enabled = p.llm.enabled;
    prov['llm.enabled'] = tag;
  }
  return out;
}

/** Resolution: repo slopstop.config.json > ~/.slopstop/config.json > defaults. Invalid files fall back loudly. */
export function loadConfig(cwd: string): LoadedConfig {
  const warnings: string[] = [];
  const userFile = join(slopstopHome(), 'config.json');
  const repoFile = cwd ? join(cwd, CONFIG_FILE) : '';
  const prov: LoadedConfig['provenance'] = {};
  let policy = structuredClone(DEFAULT_POLICY);
  policy = merge(policy, readPartial(userFile, warnings), 'user', prov);
  const repoExists = repoFile && existsSync(repoFile);
  policy = merge(policy, repoExists ? readPartial(repoFile, warnings) : undefined, 'repo', prov);
  return {
    policy,
    provenance: prov,
    files: { user: userFile, repo: repoExists ? repoFile : null },
    warnings,
  };
}

/** Writable target: the repo config if one exists, otherwise the user config. */
export function editTarget(cwd: string): string {
  const repo = join(cwd, CONFIG_FILE);
  return existsSync(repo) ? repo : join(ensureHome(), 'config.json');
}

export function updateConfigFile(file: string, fn: (p: PartialPolicy) => PartialPolicy): PartialPolicy {
  let current: PartialPolicy = {};
  if (existsSync(file)) {
    const parsed = PolicySchema.safeParse(JSON.parse(readFileSync(file, 'utf8')));
    if (!parsed.success) throw new Error(`Refusing to edit invalid config ${file}`);
    current = parsed.data;
  }
  const next = fn(structuredClone(current));
  PolicySchema.parse(next);
  writeFileSync(file, `${JSON.stringify(next, null, 2)}\n`);
  return next;
}

export function defaultConfigFile(): PartialPolicy {
  return {
    mode: 'enforce',
    failPolicy: 'hold',
    rules: {},
    thresholds: { ...DEFAULT_POLICY.thresholds },
    allow: { packages: [], paths: [], commands: [] },
    protectedPaths: [],
    llm: { enabled: false },
  };
}

export function isKnownRule(id: string) {
  return RULE_IDS.includes(id);
}
