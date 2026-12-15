import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { delimiter, join, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import type { Decision } from '@slopstop/engine';
import { loadConfig, slopstopHome } from '../config.ts';
import { evaluateWithDeadline, failDecision, logError, makeContext, nodeFetcher } from '../runtime.ts';
import { SqliteCache, Store } from '../store.ts';

export const SHIM_TOOLS = [
  'npm',
  'npx',
  'pnpm',
  'yarn',
  'bun',
  'bunx',
  'pip',
  'pip3',
  'uv',
  'uvx',
  'poetry',
  'pipx',
];
export const EXIT_BLOCKED = 126;

export function shimDir() {
  return join(slopstopHome(), 'bin');
}

export function installShims(entry = resolve(process.env.SLOPSTOP_ENTRY || process.argv[1])): {
  dir: string;
  files: string[];
  pathLine: string;
} {
  const dir = shimDir();
  mkdirSync(dir, { recursive: true });
  const node = process.execPath;
  const files: string[] = [];
  for (const tool of SHIM_TOOLS) {
    const sh = join(dir, tool);
    writeFileSync(sh, `#!/bin/sh\n# slopstop shim\nexec "${node}" "${entry}" gate --tool ${tool} -- "$@"\n`);
    chmodSync(sh, 0o755);
    files.push(sh);
    if (process.platform === 'win32') {
      const cmd = join(dir, `${tool}.cmd`);
      writeFileSync(
        cmd,
        `@echo off\r\nrem slopstop shim\r\n"${node}" "${entry}" gate --tool ${tool} -- %*\r\nexit /b %ERRORLEVEL%\r\n`,
      );
      const ps1 = join(dir, `${tool}.ps1`);
      writeFileSync(
        ps1,
        `# slopstop shim\n& "${node}" "${entry}" gate --tool ${tool} -- @args\nexit $LASTEXITCODE\n`,
      );
      files.push(cmd, ps1);
    }
  }
  const pathLine =
    process.platform === 'win32'
      ? `PowerShell:  $env:Path = "${dir};$env:Path"    (persist: [Environment]::SetEnvironmentVariable("Path", "${dir};" + [Environment]::GetEnvironmentVariable("Path","User"), "User"))`
      : `export PATH="${dir}:$PATH"   # add this line to your shell profile yourself; Slopstop never edits it (rule SS-FS-002)`;
  return { dir, files, pathLine };
}

export function uninstallShims() {
  const dir = shimDir();
  if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
}

export function shimsActive(): boolean {
  const dir = shimDir();
  if (!existsSync(dir)) return false;
  return (process.env.PATH ?? '').split(delimiter).some((p) => resolve(p) === resolve(dir));
}

/** Find the real binary on PATH, skipping the shim directory. */
export function resolveReal(tool: string): string | null {
  const shim = resolve(shimDir()).toLowerCase();
  const exts =
    process.platform === 'win32'
      ? (process.env.PATHEXT ?? '.EXE;.CMD;.BAT').split(';').map((e) => e.toLowerCase())
      : [''];
  for (const d of (process.env.PATH ?? '').split(delimiter)) {
    if (!d || resolve(d).toLowerCase() === shim) continue;
    for (const ext of exts) {
      const f = join(d, tool + ext);
      try {
        if (statSync(f).isFile()) return f;
      } catch {
        /* not here */
      }
    }
  }
  return null;
}

function quoteArg(a: string) {
  return /^[\w@./:=+,-]+$/.test(a) ? a : `'${a.replace(/'/g, `'\\''`)}'`;
}

/** `slopstop gate --tool npm -- install x`: evaluate, then exec the real tool on PASS. */
export async function gate(tool: string, args: string[]): Promise<number> {
  const cwd = process.cwd();
  const { policy } = loadConfig(cwd);
  const command = [tool, ...args.map(quoteArg)].join(' ');
  let store: Store | undefined;
  let decision: Decision;
  try {
    store = new Store();
    decision = await evaluateWithDeadline(
      { kind: 'shell', command },
      { fetcher: nodeFetcher, cache: new SqliteCache(store), policy, ctx: makeContext(cwd) },
    );
  } catch (e) {
    logError('gate', e);
    decision = failDecision(policy, 'internal error', { kind: 'shell', command });
  }
  try {
    store?.insertEvent({
      agent: 'shim',
      sessionId: `shim-${process.ppid}`,
      cwd,
      tool,
      kind: 'shell',
      summary: command,
      decision,
    });
  } catch (e) {
    logError('gate:insert', e);
  } finally {
    store?.close();
  }
  if (decision.verdict === 'STOP') {
    process.stderr.write(`\n⬣ ${decision.agentMessage || decision.humanMessage}\n\n`);
    return EXIT_BLOCKED;
  }
  if (decision.verdict === 'HOLD') {
    process.stderr.write(`\n△ ${decision.agentMessage || decision.humanMessage}\n`);
    if (process.env.SLOPSTOP_HOLD === 'allow') {
      process.stderr.write('SLOPSTOP_HOLD=allow: continuing.\n');
    } else if (process.stdin.isTTY) {
      const rl = createInterface({ input: process.stdin, output: process.stderr });
      const ans = (await rl.question('Continue anyway? [y/N] ')).trim().toLowerCase();
      rl.close();
      if (ans !== 'y' && ans !== 'yes') return EXIT_BLOCKED;
    } else {
      process.stderr.write(
        'Not a terminal, so the HOLD blocks. Set SLOPSTOP_HOLD=allow to let HOLDs through.\n',
      );
      return EXIT_BLOCKED;
    }
  }
  const real = resolveReal(tool);
  if (!real) {
    process.stderr.write(`slopstop: could not find the real "${tool}" on PATH (outside ${shimDir()}).\n`);
    return 127;
  }
  // argv array, no shell string: arguments are passed through exactly.
  const isCmd = process.platform === 'win32' && /\.(cmd|bat)$/i.test(real);
  const r = spawnSync(real, args, { stdio: 'inherit', shell: isCmd });
  return r.status ?? 1;
}

export function listShims(): string[] {
  const d = shimDir();
  return existsSync(d) ? readdirSync(d) : [];
}
