import { parse as sqParse } from 'shell-quote';
import type { Action, Context } from '../types.ts';
import { parseInstall } from './installers.ts';

const SEPARATORS = new Set(['&&', '||', ';', '|', '|&', '&', ';;', '(', ')', '$(', '<(', '>(', '`']);
const REDIRECTS = new Set(['>', '>>', '<', '>&', '<&', '&>', '&>>', '>|', '<<<']);
const WRAPPERS = new Set([
  'sudo',
  'time',
  'nohup',
  'exec',
  'command',
  'builtin',
  'env',
  'doas',
  'nice',
  'xargs',
  'call',
  '&',
  'start',
]);

const NETWORK_BINS = new Set([
  'curl',
  'wget',
  'nc',
  'ncat',
  'netcat',
  'scp',
  'sftp',
  'rsync',
  'ftp',
  'telnet',
  'socat',
  'http',
  'https',
  'xh',
  'invoke-webrequest',
  'iwr',
  'invoke-restmethod',
  'irm',
  'wget.exe',
  'curl.exe',
  'certutil',
  'bitsadmin',
]);
const SHELL_BINS = new Set([
  'sh',
  'bash',
  'zsh',
  'dash',
  'ksh',
  'fish',
  'python',
  'python3',
  'py',
  'node',
  'perl',
  'ruby',
  'pwsh',
  'powershell',
  'iex',
  'invoke-expression',
  'cmd',
  'source',
  '.',
]);
const FETCH_BINS = new Set([
  'curl',
  'wget',
  'irm',
  'iwr',
  'invoke-webrequest',
  'invoke-restmethod',
  'curl.exe',
  'wget.exe',
]);
const AGENT_BINS = new Set([
  'claude',
  'gemini',
  'q',
  'codex',
  'cursor-agent',
  'aider',
  'opencode',
  'amp',
  'goose',
]);
/** Agent CLIs launched through a package runner (npx @google/gemini-cli …). */
const AGENT_PACKAGES: Record<string, string> = {
  '@google/gemini-cli': 'gemini',
  '@anthropic-ai/claude-code': 'claude',
  '@openai/codex': 'codex',
  '@qwen-code/qwen-code': 'qwen',
};
const NESTED_SHELLS = new Set(['bash', 'sh', 'zsh', 'dash', 'powershell', 'pwsh', 'cmd']);
const DELETE_BINS = new Set(['rm', 'remove-item', 'ri', 'rmdir', 'rd', 'del', 'erase', 'rimraf', 'trash']);

export type Token = string;

/** Convert unquoted newlines to ';' so multi-line scripts split into segments. Quoted newlines are kept. */
function normalizeNewlines(cmd: string): string {
  let out = '';
  let q: string | null = null;
  for (let i = 0; i < cmd.length; i++) {
    const c = cmd[i];
    if (c === '\\' && q !== "'" && i + 1 < cmd.length) {
      // line continuation
      if (cmd[i + 1] === '\n') {
        i++;
        continue;
      }
      out += c + cmd[i + 1];
      i++;
      continue;
    }
    if (q) {
      if (c === q) q = null;
      out += c;
      continue;
    }
    if (c === '"' || c === "'") {
      q = c;
      out += c;
      continue;
    }
    if (c === '\n' || c === '\r') {
      out += ' ; ';
      continue;
    }
    out += c;
  }
  return out;
}

/** Windows paths use backslashes which POSIX tokenizers treat as escapes. Keep them as forward slashes. */
function protectBackslashes(cmd: string): string {
  // Windows path separators: before a name char, or a trailing "C:\" / "dir\*" (otherwise eaten as an escape).
  return cmd.replace(/\\(?=[A-Za-z0-9_.$~%*-])/g, '/').replace(/(?<=[A-Za-z]:)\\(?=\s|$|["'])/g, '/');
}

export function tokenizeSegments(command: string, writes: string[] = []): Token[][] {
  let parsed: ReturnType<typeof sqParse>;
  try {
    parsed = sqParse(protectBackslashes(normalizeNewlines(command)), (k: string) => `$${k}`);
  } catch {
    return [command.split(/\s+/).filter(Boolean)];
  }
  const segments: Token[][] = [];
  const seps: string[] = [];
  let cur: Token[] = [];
  let skipNext: string | false = false;
  for (const t of parsed) {
    if (typeof t === 'string') {
      if (skipNext) {
        if (
          skipNext.includes('>') &&
          !/^&?\d$/.test(t) &&
          !/^\/dev\/(null|stdout|stderr)$/i.test(t) &&
          t.toLowerCase() !== 'nul'
        )
          writes.push(t);
        skipNext = false;
        continue;
      }
      cur.push(t);
      continue;
    }
    if ('comment' in t) continue;
    if ('op' in t) {
      const op = (t as { op: string }).op;
      if (op === 'glob') {
        cur.push((t as unknown as { pattern: string }).pattern);
        continue;
      }
      if (REDIRECTS.has(op)) {
        if (/^\d$/.test(cur[cur.length - 1] ?? '')) cur.pop(); // fd number, e.g. 2>&1
        skipNext = op;
        continue;
      }
      if (SEPARATORS.has(op) || op.endsWith('(')) {
        if (cur.length) segments.push(cur);
        seps.push(op);
        cur = [];
      }
    }
  }
  if (cur.length) segments.push(cur);
  // `$` left alone before "(" (command substitution) is noise
  return segments.map((s) => s.filter((x) => x !== '$')).filter((s) => s.length > 0);
}

/** Remove env prefixes, sudo/time-style wrappers and leading path from the binary. */
export function stripPrefixes(seg: Token[]): Token[] {
  let i = 0;
  while (i < seg.length) {
    const t = seg[i];
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(t)) {
      i++;
      continue;
    }
    const low = baseBin(t);
    if (WRAPPERS.has(low)) {
      i++;
      // skip wrapper flags like `sudo -u root`, `env -i`
      while (i < seg.length && seg[i].startsWith('-')) {
        const f = seg[i];
        i++;
        if ((low === 'sudo' && (f === '-u' || f === '-g')) || (low === 'nice' && f === '-n')) i++;
      }
      continue;
    }
    break;
  }
  return seg.slice(i);
}

export function baseBin(t: string): string {
  const b = t.replace(/\\/g, '/').split('/').pop() ?? t;
  return b.toLowerCase().replace(/\.(exe|cmd|bat|ps1)$/, '');
}

function isUrlish(t: string): boolean {
  return /^(https?|ftp):\/\//i.test(t);
}

/** Commands like `python -c "..."` or `node -e "..."` that talk HTTP count as network commands. */
function inlineScriptNetwork(bin: string, args: Token[]): boolean {
  if (!['python', 'python3', 'py', 'node', 'deno', 'bun', 'ruby', 'perl', 'pwsh', 'powershell'].includes(bin))
    return false;
  const idx = args.findIndex((a) =>
    ['-c', '-e', '--eval', '-command', '-c:', '-p', '--print'].includes(a.toLowerCase()),
  );
  if (idx === -1) return false;
  const code = args.slice(idx + 1).join(' ');
  return /https?:\/\/|fetch\(|urllib|requests\.|http\.request|https\.request|socket|XMLHttpRequest|Invoke-WebRequest|Invoke-RestMethod|Net\.WebClient/i.test(
    code,
  );
}

function detectExecRemote(command: string, segments: Token[][]): string | null {
  const c = command;
  // curl ... | sh  (also through intermediate pipes)
  if (
    /\b(curl|wget|irm|iwr|invoke-webrequest|invoke-restmethod)\b[^\n;&]*\|\s*(sudo\s+)?(-?\w+\s+)*?(sh|bash|zsh|dash|ksh|python3?|node|perl|ruby|pwsh|powershell|iex|invoke-expression)\b/i.test(
      c,
    )
  ) {
    return 'remote content piped into an interpreter';
  }
  // bash <(curl ...)  /  sh -c "$(curl ...)"  /  eval "$(wget ...)"
  if (/\b(sh|bash|zsh|source|eval|\.)\s+(-c\s+)?["']?(<\(|\$\(|`)\s*(curl|wget)\b/i.test(c)) {
    return 'remote content executed via process substitution';
  }
  // iex (irm ...) / Invoke-Expression (New-Object Net.WebClient).DownloadString(...)
  if (
    /\b(iex|invoke-expression)\b\s*[(&]?\s*[(]?\s*(irm|iwr|invoke-webrequest|invoke-restmethod|\(?new-object\s+(system\.)?net\.webclient)/i.test(
      c,
    )
  ) {
    return 'PowerShell downloads and executes remote content';
  }
  if (/downloadstring\s*\(/i.test(c) && /\b(iex|invoke-expression)\b/i.test(c)) {
    return 'PowerShell downloads and executes remote content';
  }
  // python -c "$(curl ...)" style handled above; also `curl url -o x.sh && sh x.sh`
  for (let i = 0; i < segments.length - 1; i++) {
    const a = stripPrefixes(segments[i]);
    if (!a.length || !FETCH_BINS.has(baseBin(a[0]))) continue;
    const outIdx = a.findIndex(
      (x) => x === '-o' || x === '-O' || x === '--output' || x === '-OutFile' || x === '-outfile',
    );
    const out = outIdx >= 0 ? a[outIdx + 1] : undefined;
    if (!out) continue;
    const b = stripPrefixes(segments[i + 1]);
    if (
      b.length &&
      SHELL_BINS.has(baseBin(b[0])) &&
      b.slice(1).some((x) => x === out || x.endsWith(`/${out.replace(/^\.\//, '')}`))
    ) {
      return 'script downloaded and then executed';
    }
    if (b.length && (b[0] === out || b[0] === `./${out}`)) return 'script downloaded and then executed';
  }
  return null;
}

export function parseCommand(command: string, ctx?: Partial<Context>, depth = 0): Action[] {
  const actions: Action[] = [];
  try {
    if (typeof command !== 'string' || !command.trim())
      return [{ type: 'unknown', raw: String(command ?? '') }];
    const writes: string[] = [];
    const segments = tokenizeSegments(command, writes);
    for (const w of writes) actions.push({ type: 'write', path: w, content: '' });
    const remote = detectExecRemote(command, segments);
    if (remote) actions.push({ type: 'exec_remote', raw: command, detail: remote });

    for (const rawSeg of segments) {
      const seg = stripPrefixes(rawSeg);
      if (!seg.length) continue;
      const bin = baseBin(seg[0]);
      const args = seg.slice(1);
      const raw = seg.join(' ');

      // bash -c "…", powershell -Command "…", cmd /c …: parse the inner command too.
      if (NESTED_SHELLS.has(bin)) {
        const i = args.findIndex((a) => /^(-c|-command|\/c|\/k)$/i.test(a));
        if (i >= 0 && args.length > i + 1 && depth < 3) {
          actions.push(
            ...parseCommand(args.slice(i + 1).join(' '), ctx, depth + 1).filter((a) => a.type !== 'unknown'),
          );
          continue;
        }
      }

      const inst = parseInstall(bin, args, raw, ctx);
      if (inst.length) {
        actions.push(...inst);
        for (const a of inst)
          if (a.type === 'install')
            for (const p of a.packages)
              if (AGENT_PACKAGES[p.name])
                actions.push({
                  type: 'agent_cli',
                  bin: AGENT_PACKAGES[p.name],
                  flags: args.filter((x) => x.startsWith('-')),
                  raw,
                });
        continue;
      }

      if (NETWORK_BINS.has(bin) || inlineScriptNetwork(bin, args)) {
        actions.push({ type: 'network', bin, argv: args, raw });
        continue;
      }
      if (AGENT_BINS.has(bin)) {
        actions.push({ type: 'agent_cli', bin, flags: args.filter((a) => a.startsWith('-')), raw });
        continue;
      }
      if (DELETE_BINS.has(bin)) {
        const isFlag = (a: string) => a.startsWith('-') || /^\/[a-z]$/i.test(a);
        const flags = args.filter(isFlag).map((a) => a.toLowerCase());
        const recursive =
          bin === 'rimraf' ||
          bin === 'rmdir' ||
          bin === 'rd' ||
          flags.some(
            (f) =>
              (/^-[a-z]*r/i.test(f) && !f.startsWith('--')) ||
              f === '--recursive' ||
              f === '-recurse' ||
              f === '/s',
          );
        const paths = args.filter((a) => !isFlag(a));
        actions.push({ type: 'fs_delete', paths, recursive, raw });
        continue;
      }
      if (bin === 'git' && args[0] === 'clean' && args.some((a) => /^-[a-z]*f/.test(a))) {
        actions.push({ type: 'fs_delete', paths: ['.'], recursive: true, raw });
        continue;
      }
      if (
        (bin === 'npm' || bin === 'pnpm' || bin === 'yarn') &&
        args[0] === 'config' &&
        args[1] === 'set' &&
        /registry/i.test(args[2] ?? '')
      ) {
        const val = args[3] ?? args[2]?.split('=')[1] ?? '';
        actions.push({ type: 'registry_override', host: val, flag: 'npm config set registry', raw });
        continue;
      }
      if (
        (bin === 'pip' || bin === 'pip3') &&
        args[0] === 'config' &&
        args[1] === 'set' &&
        /index-url/i.test(args[2] ?? '')
      ) {
        actions.push({
          type: 'registry_override',
          host: args[3] ?? '',
          flag: 'pip config set index-url',
          raw,
        });
        continue;
      }
      if (['tee', 'out-file', 'set-content', 'add-content', 'sc', 'ac'].includes(bin)) {
        for (const a of args)
          if (!a.startsWith('-')) {
            actions.push({ type: 'write', path: a, content: '' });
            break;
          }
        continue;
      }
      // Reads of files via shell (cat .env, type .env, Get-Content)
      if (['cp', 'copy', 'copy-item', 'mv', 'move', 'move-item'].includes(bin)) {
        const files = args.filter((a) => !a.startsWith('-') && !isUrlish(a));
        for (const a of files.slice(0, -1)) actions.push({ type: 'read', path: a });
        if (files.length > 1) actions.push({ type: 'write', path: files[files.length - 1], content: '' });
        continue;
      }
      if (
        ['cat', 'type', 'get-content', 'gc', 'less', 'more', 'head', 'tail', 'bat', 'xxd', 'base64'].includes(
          bin,
        )
      ) {
        for (const a of args) if (!a.startsWith('-') && !isUrlish(a)) actions.push({ type: 'read', path: a });
      }
    }
  } catch {
    return [{ type: 'unknown', raw: String(command) }];
  }
  if (!actions.length) actions.push({ type: 'unknown', raw: command });
  return actions;
}
