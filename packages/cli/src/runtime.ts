import { appendFileSync, readFileSync, renameSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import {
  type CheckInput,
  type Context,
  type Decision,
  ENGINE_VERSION,
  type EngineDeps,
  evaluate,
  type Fetcher,
  type Policy,
  redact,
} from '@slopstop/engine';
import { ensureHome } from './config.ts';

export const HOOK_TIMEOUT_MS = 2500;

export const nodeFetcher: Fetcher = (url, init) =>
  fetch(url, {
    method: init?.method,
    body: init?.body,
    headers: {
      'user-agent': `slopstop/${ENGINE_VERSION} (+https://github.com/ayushgade06/slopstop)`,
      ...init?.headers,
    },
    signal: init?.signal,
  });

export function readFileSafe(p: string): string | null {
  try {
    const st = statSync(p);
    if (!st.isFile() || st.size > 1_000_000) return null;
    return readFileSync(p, 'utf8');
  } catch {
    return null;
  }
}

export function makeContext(cwd: string): Context {
  return { cwd: cwd || process.cwd(), home: homedir(), platform: process.platform, readFile: readFileSafe };
}

/** Decision used whenever Slopstop itself cannot decide: the fail policy applies, never a silent pass. */
export function failDecision(policy: Policy, reason: string, input?: CheckInput): Decision {
  const verdict = policy.failPolicy === 'stop' ? 'STOP' : policy.failPolicy === 'pass' ? 'PASS' : 'HOLD';
  const title = `Slopstop could not finish checking this action (${reason})`;
  return {
    verdict,
    findings: [
      {
        ruleId: 'SS-SYS-001',
        verdict,
        title,
        detail: `failPolicy=${policy.failPolicy} applies.`,
        evidence: { reason, failPolicy: policy.failPolicy },
      },
    ],
    agentMessage:
      verdict === 'PASS'
        ? ''
        : `SLOPSTOP ${verdict} [SS-SYS-001]: ${title}. Slopstop does not let unverified actions through silently. ${verdict === 'STOP' ? 'Do not retry this action.' : 'Ask the user to confirm before continuing.'}`,
    humanMessage:
      verdict === 'PASS'
        ? 'Passed (unverified, failPolicy=pass).'
        : `${verdict === 'STOP' ? 'Stopped' : 'Held'}: ${title}.`,
    latencyMs: HOOK_TIMEOUT_MS,
    engineVersion: ENGINE_VERSION,
    actions: input?.kind === 'shell' ? [{ type: 'unknown', raw: input.command }] : [],
  };
}

/** evaluate() with a hard deadline. */
export async function evaluateWithDeadline(
  input: CheckInput,
  deps: EngineDeps,
  ms = HOOK_TIMEOUT_MS,
): Promise<Decision> {
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<Decision>((resolve) => {
    timer = setTimeout(() => resolve(failDecision(deps.policy, `timed out after ${ms} ms`, input)), ms);
  });
  try {
    return await Promise.race([evaluate(input, { deadlineMs: ms, ...deps }), deadline]);
  } finally {
    clearTimeout(timer);
  }
}

export function logError(context: string, err: unknown) {
  try {
    const file = join(ensureHome(), 'error.log');
    try {
      if (statSync(file).size > 1_000_000) renameSync(file, `${file}.1`);
    } catch {
      /* no log yet */
    }
    const msg = err instanceof Error ? `${err.message}\n${err.stack ?? ''}` : String(err);
    appendFileSync(file, `${new Date().toISOString()} [${context}] ${redact(msg)}\n`);
  } catch {
    /* logging must never throw */
  }
}

export function summarize(input: CheckInput): string {
  if (input.kind === 'shell') return input.command;
  return `${input.kind} ${input.path}`;
}
