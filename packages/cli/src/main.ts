#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { ENGINE_VERSION } from '@slopstop/engine';

// node:sqlite prints an ExperimentalWarning on some Node versions; it would pollute hook output.
const emit = process.emitWarning.bind(process);
process.emitWarning = ((w: string | Error, ...rest: unknown[]) => {
  const msg = typeof w === 'string' ? w : w?.message;
  if (/SQLite/i.test(msg ?? '')) return;
  return (emit as (...a: unknown[]) => void)(w, ...rest);
}) as typeof process.emitWarning;

export const VERSION = ENGINE_VERSION;

const HELP = `slopstop ${VERSION} — the checkpoint between your AI agent and your machine

Usage
  slopstop init [--user] [--no-config]     Install the Claude Code PreToolUse hook (+ slopstop.config.json)
  slopstop check "<command>" [--json]       Check a shell command
  slopstop check --write <path> --content-file <file> [--json]
  slopstop check --read <path> [--json]
  slopstop serve [--port 7878]              Open the Flight Recorder (http://127.0.0.1:7878)
  slopstop shim install|uninstall|status    PATH shims for npm, npx, pnpm, yarn, bun, pip, uv, poetry …
  slopstop doctor                           Show hook, shim, cache and config status
  slopstop warm                             Pre-fetch advisories for popular packages
  slopstop hook claude                      (called by Claude Code) read PreToolUse JSON from stdin
  slopstop gate --tool <bin> -- <args…>     (called by shims) check, then run the real tool

Verdicts: PASS ○  HOLD △ (ask)  STOP ⬣ (deny). Docs: https://github.com/ayushgade06/slopstop`;

const VCOLOR: Record<string, string> = { PASS: '\x1b[32m', HOLD: '\x1b[33m', STOP: '\x1b[31m' };
const SHAPE: Record<string, string> = { PASS: '○', HOLD: '△', STOP: '⬣' };

async function main(argv: string[]): Promise<number> {
  const [cmd, ...rest] = argv;
  switch (cmd) {
    case undefined:
    case '-h':
    case '--help':
    case 'help':
      console.log(HELP);
      return 0;
    case '-v':
    case '--version':
    case 'version':
      console.log(VERSION);
      return 0;
    case 'hook': {
      if (rest[0] !== 'claude') {
        console.error(
          'Only "slopstop hook claude" is supported. Other agents: use the PATH shims (slopstop shim install).',
        );
        return 2;
      }
      const { hookClaude } = await import('./commands/hook.ts');
      return hookClaude();
    }
    case 'gate': {
      const dd = rest.indexOf('--');
      const { values } = parseArgs({
        args: dd >= 0 ? rest.slice(0, dd) : rest,
        options: { tool: { type: 'string' } },
        strict: false,
      });
      const { gate } = await import('./commands/shim.ts');
      return gate(String(values.tool ?? ''), dd >= 0 ? rest.slice(dd + 1) : []);
    }
    case 'init': {
      const { values } = parseArgs({
        args: rest,
        options: { user: { type: 'boolean' }, 'no-config': { type: 'boolean' }, cwd: { type: 'string' } },
      });
      const { init } = await import('./commands/init.ts');
      const r = init({ cwd: values.cwd ?? process.cwd(), user: values.user, noConfig: values['no-config'] });
      console.log(
        `${r.changed ? '✓ Installed' : '✓ Already installed'}: Claude Code PreToolUse hook in ${r.settingsFile}`,
      );
      if (r.backup) console.log(`  backup of the original: ${r.backup}`);
      if (r.configFile) console.log(`  policy: ${r.configFile}`);
      console.log('\nNext: run your agent as usual. Open the Flight Recorder with: slopstop serve');
      console.log('Other agents (Cursor, Codex, Aider…): slopstop shim install');
      return 0;
    }
    case 'check': {
      const { values, positionals } = parseArgs({
        args: rest,
        allowPositionals: true,
        options: {
          json: { type: 'boolean' },
          write: { type: 'string' },
          'content-file': { type: 'string' },
          read: { type: 'string' },
          cwd: { type: 'string' },
          offline: { type: 'boolean' },
        },
      });
      const { check } = await import('./commands/check.ts');
      const input = values.write
        ? {
            kind: 'write' as const,
            path: values.write,
            content: values['content-file'] ? readFileSync(values['content-file'], 'utf8') : '',
          }
        : values.read
          ? { kind: 'read' as const, path: values.read }
          : { kind: 'shell' as const, command: positionals.join(' ') };
      if (input.kind === 'shell' && !input.command) {
        console.error('Usage: slopstop check "<command>"');
        return 2;
      }
      const d = await check(input, values.cwd ?? process.cwd(), Boolean(values.offline));
      if (values.json) console.log(JSON.stringify(d, null, 2));
      else {
        const c = process.stdout.isTTY ? VCOLOR[d.verdict] : '';
        const r = process.stdout.isTTY ? '\x1b[0m' : '';
        console.log(`${c}${SHAPE[d.verdict]} ${d.verdict}${r}  ${d.humanMessage}  (${d.latencyMs} ms)`);
        for (const f of d.findings)
          console.log(`  ${SHAPE[f.verdict]} ${f.ruleId}${f.suppressed ? ' (allowlisted)' : ''}: ${f.title}`);
        if (d.agentMessage) console.log(`\nTo the agent:\n  ${d.agentMessage}`);
      }
      return d.verdict === 'STOP' ? 1 : 0;
    }
    case 'serve': {
      const { values } = parseArgs({
        args: rest,
        options: { port: { type: 'string' }, public: { type: 'boolean' }, open: { type: 'boolean' } },
      });
      const { serve } = await import('./serve.ts');
      await serve({
        port: values.port ? Number(values.port) : undefined,
        mode: values.public ? 'public' : undefined,
      });
      return -1; // keep running
    }
    case 'shim': {
      const m = await import('./commands/shim.ts');
      if (rest[0] === 'install') {
        const r = m.installShims();
        console.log(
          `✓ Wrote ${r.files.length} shims to ${r.dir}\n\nPut them first on your PATH:\n  ${r.pathLine}`,
        );
        return 0;
      }
      if (rest[0] === 'uninstall') {
        m.uninstallShims();
        console.log('✓ Shims removed. Remove the PATH entry yourself if you added one.');
        return 0;
      }
      console.log(
        `Shim dir: ${m.shimDir()}\nInstalled: ${m.listShims().length ? m.listShims().join(', ') : 'none'}\nActive on PATH: ${m.shimsActive() ? 'yes' : 'no'}`,
      );
      return 0;
    }
    case 'doctor': {
      const { doctor } = await import('./commands/doctor.ts');
      return doctor(process.cwd());
    }
    case 'warm': {
      const { warm } = await import('./commands/check.ts');
      return warm();
    }
    default:
      console.error(`Unknown command "${cmd}".\n\n${HELP}`);
      return 2;
  }
}

main(process.argv.slice(2)).then(
  (code) => {
    if (code >= 0) process.exitCode = code;
  },
  (e) => {
    console.error(`slopstop: ${(e as Error)?.message ?? e}`);
    process.exitCode = 1;
  },
);
