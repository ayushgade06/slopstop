import { type CheckInput, type Decision, evaluate, gatherFacts, popularIndex } from '@slopstop/engine';
import { loadConfig } from '../config.ts';
import { makeContext, nodeFetcher, summarize } from '../runtime.ts';
import { SqliteCache, Store } from '../store.ts';

export async function check(input: CheckInput, cwd: string, offline = false): Promise<Decision> {
  const { policy, warnings } = loadConfig(cwd);
  for (const w of warnings) console.error(`warning: ${w}`);
  const store = new Store();
  try {
    const d = await evaluate(input, {
      fetcher: nodeFetcher,
      cache: new SqliteCache(store),
      policy,
      ctx: makeContext(cwd),
      offline,
    });
    store.insertEvent({
      agent: 'cli',
      sessionId: `cli-${process.ppid}`,
      cwd,
      tool: 'check',
      kind: input.kind,
      summary: summarize(input),
      decision: d,
    });
    return d;
  } finally {
    store.close();
  }
}

/** Fill the cache with OSV results for the most popular packages, so first installs are warm. */
export async function warm(n = 300): Promise<number> {
  const store = new Store();
  const deps = { fetcher: nodeFetcher, cache: new SqliteCache(store), timeoutMs: 5000 };
  let done = 0;
  for (const eco of ['npm', 'pypi'] as const) {
    const names = popularIndex(eco).names.slice(0, n);
    for (let i = 0; i < names.length; i += 8) {
      await Promise.all(names.slice(i, i + 8).map((name) => gatherFacts(eco, name, deps)));
      done += Math.min(8, names.length - i);
      process.stdout.write(`\rwarmed ${done}/${n * 2}`);
    }
  }
  store.close();
  console.log('\n✓ cache warm');
  return 0;
}
