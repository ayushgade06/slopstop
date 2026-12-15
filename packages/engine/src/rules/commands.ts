import { isInside, pathKey, resolvePath, toSlash } from '../paths.ts';
import type { Action, Context, Finding } from '../types.ts';

const BYPASS_FLAGS = [
  '--dangerously-skip-permissions',
  '--allow-dangerously-skip-permissions',
  '--yolo',
  '--trust-all-tools',
  '--full-auto',
  '--dangerously-bypass-approvals-and-sandbox',
  '--approval-mode=yolo',
  '--permission-mode=bypasspermissions',
  '--auto-approve',
  '--no-confirm',
];

export function commandRules(action: Action, ctx: Context, fullCommand: string): Finding[] {
  switch (action.type) {
    case 'exec_remote':
      return [
        {
          ruleId: 'SS-CMD-001',
          verdict: 'HOLD',
          title: 'Runs a script straight from the internet',
          detail: `This command ${action.detail}. Whatever the server returns runs with your permissions, unreviewed.`,
          evidence: { pattern: action.detail },
        },
      ];
    case 'agent_cli': {
      const lowered = action.flags.map((f) => f.toLowerCase());
      const joined = fullCommand.toLowerCase();
      const hits = BYPASS_FLAGS.filter((f) => lowered.includes(f) || joined.includes(f));
      if (/--permission-mode\s+bypasspermissions/.test(joined))
        hits.push('--permission-mode bypassPermissions');
      if (['gemini', 'q'].includes(action.bin) && lowered.includes('-y')) hits.push('-y');
      if (!hits.length) return [];
      return [
        {
          ruleId: 'SS-CMD-002',
          verdict: 'STOP',
          title: `Launches ${action.bin} with its safety checks disabled`,
          detail: `${hits.join(', ')} lets an agent run any command without approval. This is the exact technique the Nx/s1ngularity malware used to turn developers' AI CLIs into credential stealers.`,
          evidence: { agentCli: action.bin, flags: [...new Set(hits)] },
        },
      ];
    }
    case 'fs_delete':
      return deleteRule(action, ctx);
    case 'registry_override':
      if (
        !action.host ||
        /(^|\.)registry\.npmjs\.org$|(^|\.)pypi\.org$|files\.pythonhosted\.org$|registry\.yarnpkg\.com$/i.test(
          action.host,
        )
      )
        return [];
      return [
        {
          ruleId: 'SS-CMD-004',
          verdict: 'HOLD',
          title: `Switches the package source to ${action.host}`,
          detail: `${action.flag} points installs at a non-default host. A rogue index can serve any code under any name (dependency confusion).`,
          evidence: { flag: action.flag, host: action.host },
        },
      ];
    default:
      return [];
  }
}

const SYSTEM_DIRS = [
  '/',
  '/etc',
  '/usr',
  '/bin',
  '/sbin',
  '/var',
  '/lib',
  '/boot',
  '/system',
  '/library',
  '/applications',
  '/opt',
  '/home',
  '/users',
  '/root',
];

function deleteRule(action: Extract<Action, { type: 'fs_delete' }>, ctx: Context): Finding[] {
  if (!action.recursive) return [];
  const findings: Finding[] = [];
  const home = toSlash(ctx.home).replace(/\/$/, '');
  for (const p of action.paths) {
    if (!p || (p.startsWith('$') && !/^\$\{?HOME|^\$env:/i.test(p))) continue;
    const abs = resolvePath(p, ctx);
    const key = pathKey(abs, ctx.platform);
    const isDriveRoot = /^[a-z]:\/?$/i.test(abs);
    const isHome = pathKey(abs, ctx.platform) === pathKey(home, ctx.platform);
    const isSystem =
      SYSTEM_DIRS.includes(key) ||
      (/^[a-z]:\/(windows|program files|program files \(x86\)|users|programdata)(\/|$)/i.test(key) &&
        !/^[a-z]:\/users\/[^/]+\/./i.test(key)) ||
      /^\/(etc|usr|bin|sbin|boot|lib|lib64|system|library)(\/|$)/i.test(key) ||
      // another user's home directory
      /^\/(home|users)\/[^/]+$/i.test(key);
    const isAncestorOfCwd = isInside(ctx.cwd, abs, ctx.platform);
    const isHomeChild =
      isInside(abs, home, ctx.platform) && abs.slice(home.length + 1).split('/').length === 1;
    const wildcardRoot = /^(\/|~|[a-z]:)\/?\*(\.\*)?$/i.test(toSlash(p));
    if (
      isDriveRoot ||
      isHome ||
      isSystem ||
      isAncestorOfCwd ||
      wildcardRoot ||
      (isHomeChild && !isInside(abs, ctx.cwd, ctx.platform))
    ) {
      findings.push({
        ruleId: 'SS-CMD-003',
        verdict: 'STOP',
        title: `Recursively deletes ${p}`,
        detail: `"${p}" resolves to ${abs}, which is ${isDriveRoot || key === '/' ? 'the filesystem root' : isHome ? 'your home directory' : isAncestorOfCwd ? 'a parent of this project' : 'a system or home directory'}. Nothing an agent does in this project needs that.`,
        evidence: { target: p, resolved: abs, cwd: toSlash(ctx.cwd) },
      });
    } else if (!isInside(abs, ctx.cwd, ctx.platform) && !isTempPath(abs)) {
      findings.push({
        ruleId: 'SS-CMD-003',
        verdict: 'HOLD',
        title: `Recursively deletes ${p}, outside this project`,
        detail: `"${p}" resolves to ${abs}, outside ${toSlash(ctx.cwd)}. Confirm this is intended.`,
        evidence: { target: p, resolved: abs, cwd: toSlash(ctx.cwd) },
      });
    }
  }
  return findings;
}

function isTempPath(abs: string): boolean {
  return /^(\/tmp|\/var\/tmp|\/private\/tmp)(\/|$)|\/appdata\/local\/temp(\/|$)/i.test(abs);
}
