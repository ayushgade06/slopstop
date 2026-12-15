export * from './types.ts';
export * from './decide.ts';
export * from './parse/shell.ts';
export * from './parse/installers.ts';
export * from './intel/clients.ts';
export * from './intel/facts.ts';
export * from './intel/popular.ts';
export * from './intel/similarity.ts';
export * from './rules/catalog.ts';
export { ageDays, fmtNum } from './rules/packages.ts';
export * from './secrets.ts';
export * from './paths.ts';
export { CONFIG_GLOBS, STARTUP_GLOBS, SECRET_READ_GLOBS } from './rules/files.ts';
export { MCP_CONFIG_GLOBS } from './rules/mcp.ts';

import type { Cache } from './types.ts';

export class MemoryCache implements Cache {
  private m = new Map<string, { v: unknown; exp: number }>();
  private now: () => number;
  constructor(now: () => number = Date.now) {
    this.now = now;
  }
  get(key: string) {
    const e = this.m.get(key);
    if (!e) return undefined;
    if (e.exp < this.now()) {
      this.m.delete(key);
      return undefined;
    }
    return e.v;
  }
  set(key: string, v: unknown, ttl: number) {
    this.m.set(key, { v, exp: this.now() + ttl * 1000 });
  }
}
