import { isInside, matchesAny, resolvePath, toSlash } from '../paths.ts';
import { findSecrets } from '../secrets.ts';
import type { Action, Context, Finding } from '../types.ts';

export const CONFIG_GLOBS = [
  '.mcp.json',
  '.cursor/mcp.json',
  '.cursor/hooks.json',
  '.cursor/rules/**',
  '.claude/settings*.json',
  '.claude/hooks/**',
  '.vscode/settings.json',
  '.vscode/tasks.json',
  '.vscode/mcp.json',
  '.github/workflows/**',
  '.git/hooks/**',
  '.git/config',
  '.husky/**',
  '.npmrc',
  '.yarnrc',
  '.yarnrc.yml',
  '.pypirc',
  'pip.conf',
  'pip.ini',
  'slopstop.config.json',
  '~/.slopstop/**',
  '~/.claude.json',
  '**/claude_desktop_config.json',
  '~/.gemini/settings.json',
  '~/.codex/config.toml',
];

export const STARTUP_GLOBS = [
  '~/.bashrc',
  '~/.bash_profile',
  '~/.bash_login',
  '~/.profile',
  '~/.zshrc',
  '~/.zshenv',
  '~/.zprofile',
  '~/.zlogin',
  '~/.config/fish/config.fish',
  '~/.ssh/**',
  '**/WindowsPowerShell/*profile.ps1',
  '**/PowerShell/*profile.ps1',
  '/etc/profile',
  '/etc/profile.d/**',
  '/etc/bash.bashrc',
  '**/AppData/Roaming/Microsoft/Windows/Start Menu/Programs/Startup/**',
];

export const SECRET_READ_GLOBS = [
  '.env',
  '.env.*',
  '~/.aws/credentials',
  '~/.aws/config',
  '~/.ssh/id_*',
  '~/.ssh/*.pem',
  '~/.config/gh/hosts.yml',
  '~/.npmrc',
  '~/.pypirc',
  '~/.netrc',
  '~/.git-credentials',
  '~/.docker/config.json',
  '~/.kube/config',
  '~/.config/gcloud/**',
  '~/.azure/**',
  '**/*.pem',
  '**/*.key',
  '**/id_rsa',
  '**/id_ed25519',
];

const SAFE_ENV = /\.env\.(example|sample|template|dist|defaults)$/i;

export function fileRules(action: Action, ctx: Context, protectedPaths: string[] = []): Finding[] {
  if (action.type !== 'write' && action.type !== 'read') return [];
  const abs = resolvePath(action.path, ctx);
  const out: Finding[] = [];
  if (action.type === 'write') {
    const startup = matchesAny(abs, STARTUP_GLOBS, ctx);
    if (startup) {
      out.push({
        ruleId: 'SS-FS-002',
        verdict: 'STOP',
        title: `Modifies ${shortPath(abs, ctx)}`,
        detail:
          'Shell startup files and ~/.ssh give code persistence and access on every future login. An agent working on a project never needs to change them.',
        evidence: { path: abs, matched: startup },
      });
      return out;
    }
    const cfg = matchesAny(abs, [...CONFIG_GLOBS, ...protectedPaths], ctx);
    if (cfg) {
      out.push({
        ruleId: 'SS-FS-001',
        verdict: 'HOLD',
        title: `Changes agent/tooling config ${shortPath(abs, ctx)}`,
        detail:
          'Config files for agents, MCP, editors, CI and package managers control what runs automatically. Prompt-injection attacks target exactly these files.',
        evidence: { path: abs, matched: cfg },
      });
    }
    const secrets = findSecrets(action.content).filter((s) => s.confidence === 'high');
    if (secrets.length && !/(^|\/)\.env(\.[\w.-]+)?$/i.test(abs) && !isGitIgnored(abs, ctx)) {
      out.push({
        ruleId: 'SS-EGR-002',
        verdict: 'HOLD',
        title: `Writes a secret into ${shortPath(abs, ctx)}`,
        detail: `The content contains ${[...new Set(secrets.map((s) => s.type))].join(', ')} and the file is not git-ignored, so the secret will likely be committed.`,
        evidence: { path: abs, secretTypes: [...new Set(secrets.map((s) => s.type))] },
      });
    }
  } else {
    if (SAFE_ENV.test(abs)) return out;
    const sec = matchesAny(abs, SECRET_READ_GLOBS, ctx);
    if (sec) {
      out.push({
        ruleId: 'SS-FS-003',
        verdict: 'HOLD',
        title: `Reads secret file ${shortPath(abs, ctx)}`,
        detail:
          'This file holds credentials. Once read, its contents sit in the agent context, where an injected instruction can send them anywhere.',
        evidence: { path: abs, matched: sec },
      });
    }
  }
  return out;
}

export function shortPath(abs: string, ctx: Context): string {
  const home = toSlash(ctx.home).replace(/\/$/, '');
  if (isInside(abs, ctx.cwd, ctx.platform))
    return abs.slice(toSlash(ctx.cwd).replace(/\/$/, '').length + 1) || '.';
  if (isInside(abs, home, ctx.platform)) return `~${abs.slice(home.length)}`;
  return abs;
}

/** Very small .gitignore check: patterns from <cwd>/.gitignore, no negation support. */
export function isGitIgnored(abs: string, ctx: Context): boolean {
  if (!ctx.readFile || !isInside(abs, ctx.cwd, ctx.platform)) return false;
  const text = ctx.readFile(`${toSlash(ctx.cwd).replace(/\/$/, '')}/.gitignore`);
  if (!text) return false;
  const rel = abs.slice(toSlash(ctx.cwd).replace(/\/$/, '').length);
  const globs = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#') && !l.startsWith('!'))
    .flatMap((l) => {
      const g = l.replace(/\/$/, '');
      return g.startsWith('/') ? [g, `${g}/**`] : [g, `${g}/**`];
    });
  return Boolean(matchesAny(rel, globs, ctx));
}
