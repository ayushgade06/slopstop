import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { ENGINE_VERSION } from '@slopstop/engine';
import { CONFIG_FILE, defaultConfigFile, slopstopHome } from '../config.ts';

export const HOOK_MATCHER = 'Bash|PowerShell|Write|Edit|MultiEdit|Read|mcp__.*';
const MARKER = 'slopstop';

/** npx runs us from a cache that npm may clean; pin a copy under ~/.slopstop/app so the hook keeps working. */
export function stableEntry(entry: string): string {
  if (!/[\\/]_npx[\\/]/.test(entry)) return entry;
  const dir = dirname(entry);
  const target = join(slopstopHome(), 'app', ENGINE_VERSION);
  cpSync(dir, target, { recursive: true });
  return join(target, basename(entry));
}

/** Absolute command for the hook: node + this CLI's own entry file, so there is no npx cold start. */
export function hookCommand(): string {
  const entry = stableEntry(resolve(process.env.SLOPSTOP_ENTRY || process.argv[1]));
  const q = (s: string) => (/[\s"]/.test(s) ? `"${s.replace(/"/g, '\\"')}"` : s);
  // Forward slashes: Claude Code may run hook commands through Git Bash on Windows, where backslashes are escapes.
  const fwd = (s: string) => s.replace(/\\/g, '/');
  return `${q(fwd(process.execPath))} ${q(fwd(entry))} hook claude`;
}

export interface InitResult {
  settingsFile: string;
  backup: string | null;
  changed: boolean;
  configFile: string | null;
}

/** Merge the Slopstop PreToolUse hook into a Claude Code settings file without touching other hooks. Idempotent. */
export function installClaudeHook(
  settingsFile: string,
  command = hookCommand(),
): Omit<InitResult, 'configFile'> {
  let doc: any = {};
  if (existsSync(settingsFile)) {
    const text = readFileSync(settingsFile, 'utf8');
    try {
      doc = text.trim() ? JSON.parse(text) : {};
    } catch {
      throw new Error(`${settingsFile} is not valid JSON; fix it first (Slopstop will not overwrite it).`);
    }
  }
  doc.hooks ??= {};
  doc.hooks.PreToolUse ??= [];
  const groups: any[] = doc.hooks.PreToolUse;
  // Drop earlier Slopstop entries (e.g. an older path), keep everything else.
  let found = false;
  for (const g of groups) {
    if (!Array.isArray(g.hooks)) continue;
    const before = g.hooks.length;
    g.hooks = g.hooks.filter(
      (h: any) =>
        !(typeof h.command === 'string' && h.command.includes(MARKER) && h.command.includes('hook claude')),
    );
    if (g.hooks.length !== before) found = true;
  }
  const cleaned = groups.filter((g) => !Array.isArray(g.hooks) || g.hooks.length > 0);
  const entry = { matcher: HOOK_MATCHER, hooks: [{ type: 'command', command, timeout: 10 }] };
  const nextGroups = [...cleaned, entry];
  const changed = !found || JSON.stringify(groups) !== JSON.stringify(nextGroups);
  doc.hooks.PreToolUse = nextGroups;
  const prevText = existsSync(settingsFile) ? readFileSync(settingsFile, 'utf8') : null;
  const nextText = `${JSON.stringify(doc, null, 2)}\n`;
  if (prevText === nextText) return { settingsFile, backup: null, changed: false };
  let backup: string | null = null;
  if (prevText !== null) {
    backup = `${settingsFile}.slopstop.bak`;
    if (!existsSync(backup)) copyFileSync(settingsFile, backup);
  }
  mkdirSync(dirname(settingsFile), { recursive: true });
  writeFileSync(settingsFile, nextText);
  return { settingsFile, backup, changed };
}

export function init(opts: { cwd: string; user?: boolean; noConfig?: boolean }): InitResult {
  const settingsFile = opts.user
    ? join(homedir(), '.claude', 'settings.json')
    : join(resolve(opts.cwd), '.claude', 'settings.json');
  const r = installClaudeHook(settingsFile);
  let configFile: string | null = null;
  if (!opts.noConfig && !opts.user) {
    configFile = join(resolve(opts.cwd), CONFIG_FILE);
    if (!existsSync(configFile))
      writeFileSync(configFile, `${JSON.stringify(defaultConfigFile(), null, 2)}\n`);
  }
  return { ...r, configFile };
}
