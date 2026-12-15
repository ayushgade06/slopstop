import type { Context } from './types.ts';

export function toSlash(p: string): string {
  return p.replace(/\\/g, '/');
}

function normalizeSegments(p: string): string {
  const m = p.match(/^([A-Za-z]:)?(\/?)(.*)$/)!;
  const drive = m[1] ? `${m[1].toUpperCase()}` : '';
  const root = m[2];
  const parts: string[] = [];
  for (const seg of m[3].split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') {
      if (parts.length) parts.pop();
      continue;
    }
    parts.push(seg);
  }
  return `${drive}${root || drive ? '/' : ''}${parts.join('/')}`;
}

/** Expand ~, $HOME, %USERPROFILE%, $PROFILE etc. and resolve against cwd. Returns an absolute forward-slash path. */
export function resolvePath(input: string, ctx: Pick<Context, 'cwd' | 'home' | 'platform'>): string {
  let p = toSlash(input.trim().replace(/^["']|["']$/g, ''));
  const home = toSlash(ctx.home).replace(/\/$/, '');
  p = p
    .replace(/^\$\{?HOME\}?(?=\/|$)/, home)
    .replace(/^%USERPROFILE%(?=\/|$)/i, home)
    .replace(/^%HOMEPATH%(?=\/|$)/i, home)
    .replace(/^\$env:(USERPROFILE|HOME)(?=\/|$)/i, home)
    .replace(/^\$PROFILE(\.\w+)?$/i, `${home}/Documents/PowerShell/Microsoft.PowerShell_profile.ps1`)
    .replace(/^~(?=\/|$)/, home);
  if (ctx.platform === 'win32') {
    const gitBash = p.match(/^\/([a-zA-Z])(\/.*)?$/);
    if (gitBash) p = `${gitBash[1].toUpperCase()}:${gitBash[2] ?? '/'}`;
  }
  const isAbs = /^([A-Za-z]:)?\//.test(p);
  if (!isAbs) p = `${toSlash(ctx.cwd).replace(/\/$/, '')}/${p}`;
  return normalizeSegments(p);
}

export function pathKey(p: string, platform: NodeJS.Platform): string {
  const s = toSlash(p).replace(/\/$/, '');
  return platform === 'win32' || platform === 'darwin' ? s.toLowerCase() : s;
}

export function isInside(child: string, parent: string, platform: NodeJS.Platform): boolean {
  const c = pathKey(child, platform);
  const p = pathKey(parent, platform);
  return c === p || c.startsWith(`${p}/`);
}

const globCache = new Map<string, RegExp>();

/**
 * Minimal glob → RegExp. `**` matches any depth, `*` one segment. Patterns without a leading `/`, drive or `~`
 * match at any directory boundary (like .gitignore).
 */
export function globToRegex(glob: string, caseInsensitive: boolean): RegExp {
  const key = `${caseInsensitive ? 'i' : 's'}:${glob}`;
  let re = globCache.get(key);
  if (re) return re;
  const g = toSlash(glob);
  const anchored = /^([A-Za-z]:)?\//.test(g);
  let src = '';
  for (let i = 0; i < g.length; i++) {
    const c = g[i];
    if (c === '*') {
      if (g[i + 1] === '*') {
        src += '.*';
        i++;
        if (g[i + 1] === '/') i++;
      } else src += '[^/]*';
    } else if (c === '?') src += '[^/]';
    else src += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  re = new RegExp(`${anchored ? '^' : '(^|/)'}${src}$`, caseInsensitive ? 'i' : '');
  globCache.set(key, re);
  return re;
}

export function matchesAny(
  absPath: string,
  globs: string[],
  ctx: Pick<Context, 'home' | 'platform' | 'cwd'>,
): string | undefined {
  const ci = ctx.platform === 'win32' || ctx.platform === 'darwin';
  const home = toSlash(ctx.home).replace(/\/$/, '');
  for (const g of globs) {
    const expanded = g.startsWith('~/') ? `${home}${g.slice(1)}` : g;
    if (globToRegex(expanded, ci).test(absPath)) return g;
  }
  return undefined;
}
