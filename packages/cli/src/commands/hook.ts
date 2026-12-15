import { DEFAULT_POLICY, type Decision, type Policy } from '@slopstop/engine';
import { ClaudeHookInput, toCheckInput, toHookOutput } from '../adapters/claude.ts';
import { loadConfig } from '../config.ts';
import {
  evaluateWithDeadline,
  failDecision,
  logError,
  makeContext,
  nodeFetcher,
  summarize,
} from '../runtime.ts';
import { SqliteCache, Store } from '../store.ts';

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const c of process.stdin) chunks.push(c as Buffer);
  return Buffer.concat(chunks).toString('utf8');
}

/** `slopstop hook claude`: reads one PreToolUse JSON from stdin, writes the decision JSON to stdout. Never throws. */
export async function hookClaude(): Promise<number> {
  let policy: Policy = DEFAULT_POLICY;
  let store: Store | undefined;
  let decision: Decision;
  let meta: { session?: string; cwd?: string; tool?: string; kind: string; summary: string } = {
    kind: 'unknown',
    summary: '(unreadable hook input)',
  };
  try {
    const raw = await readStdin();
    let parsed: ClaudeHookInput;
    try {
      parsed = ClaudeHookInput.parse(JSON.parse(raw));
    } catch (e) {
      logError('hook:stdin', e);
      decision = failDecision(policy, 'malformed hook input');
      process.stdout.write(toHookOutput(decision));
      return 0;
    }
    const cwd = parsed.cwd || process.cwd();
    const cfg = loadConfig(cwd);
    policy = cfg.policy;
    for (const w of cfg.warnings) logError('config', w);
    const input = toCheckInput(parsed);
    try {
      store = new Store();
    } catch (e) {
      logError('hook:store', e);
    }
    if (!input) {
      meta = {
        session: parsed.session_id,
        cwd,
        tool: parsed.tool_name,
        kind: 'unhandled_tool',
        summary: `${parsed.tool_name} (not inspected)`,
      };
      decision = {
        verdict: 'PASS',
        findings: [],
        agentMessage: '',
        humanMessage: 'Passed: tool not inspected.',
        latencyMs: 0,
        engineVersion: '',
        actions: [],
      };
    } else {
      meta = {
        session: parsed.session_id,
        cwd,
        tool: parsed.tool_name,
        kind: input.kind,
        summary: summarize(input),
      };
      decision = await evaluateWithDeadline(input, {
        fetcher: nodeFetcher,
        cache: store ? new SqliteCache(store) : { get: () => undefined, set: () => {} },
        policy,
        ctx: makeContext(cwd),
      });
    }
  } catch (e) {
    logError('hook', e);
    decision = failDecision(policy, 'internal error');
  }
  const event = {
    agent: 'claude-code',
    sessionId: meta.session,
    cwd: meta.cwd,
    tool: meta.tool,
    kind: meta.kind,
    summary: meta.summary,
    decision,
  };
  try {
    try {
      store ??= new Store();
      store.insertEvent(event);
    } catch {
      // One retry: a burst of parallel hooks can contend for the database lock on first use.
      await new Promise((r) => setTimeout(r, 50 + Math.random() * 150));
      store ??= new Store();
      store.insertEvent(event);
    }
  } catch (e) {
    logError('hook:insert', e);
  } finally {
    try {
      store?.close();
    } catch {
      /* ignore */
    }
  }
  // Exit as soon as the answer is flushed: background lookups must not keep the agent waiting.
  await new Promise<void>((r) => process.stdout.write(toHookOutput(decision), () => r()));
  process.exit(0);
}
