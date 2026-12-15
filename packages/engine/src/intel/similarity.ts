/** Optimal-string-alignment Damerau-Levenshtein distance with an early-exit bound. Returns max+1 if over `max`. */
export function damerau(a: string, b: string, max = Number.POSITIVE_INFINITY): number {
  if (a === b) return 0;
  const la = a.length;
  const lb = b.length;
  if (Math.abs(la - lb) > max) return max + 1;
  if (!la) return lb;
  if (!lb) return la;
  let prev2 = new Array<number>(lb + 1).fill(0);
  let prev = Array.from({ length: lb + 1 }, (_, j) => j);
  let cur = new Array<number>(lb + 1).fill(0);
  for (let i = 1; i <= la; i++) {
    cur[0] = i;
    let rowMin = cur[0];
    for (let j = 1; j <= lb; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let v = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, prev2[j - 2] + 1);
      cur[j] = v;
      if (v < rowMin) rowMin = v;
    }
    if (rowMin > max) return max + 1;
    [prev2, prev, cur] = [prev, cur, prev2];
  }
  return prev[lb];
}

export function stripScope(name: string): string {
  return name.replace(/^@[^/]+\//, '');
}

export function normalizeSeparators(name: string): string {
  return stripScope(name).toLowerCase().replace(/[-_.]/g, '');
}

const HOMOGLYPHS: [RegExp, string][] = [
  [/rn/g, 'm'],
  [/vv/g, 'w'],
  [/1/g, 'l'],
  [/0/g, 'o'],
  [/5/g, 's'],
  [/3/g, 'e'],
  [/\$/g, 's'],
];

export function deHomoglyph(name: string): string {
  let n = normalizeSeparators(name);
  for (const [re, to] of HOMOGLYPHS) n = n.replace(re, to);
  return n.replace(/i/g, 'l');
}

const AFFIXES = {
  prefix: ['node-', 'js-', 'py-', 'python-', 'pip-', 'npm-', 'the-', 'real-', 'official-'],
  suffix: [
    '-js',
    '.js',
    'js',
    '-node',
    '-py',
    '-python',
    '-dev',
    '-lib',
    '-official',
    '-pkg',
    '2',
    '-new',
    '-latest',
  ],
};

export function stripAffixes(name: string): string[] {
  const base = stripScope(name).toLowerCase();
  const out = new Set<string>();
  for (const p of AFFIXES.prefix)
    if (base.startsWith(p) && base.length > p.length + 1) out.add(base.slice(p.length));
  for (const s of AFFIXES.suffix)
    if (base.endsWith(s) && base.length > s.length + 1) out.add(base.slice(0, -s.length));
  return [...out];
}

export interface PopularHit {
  name: string;
  distance: number;
  weeklyDownloads: number;
  reason: 'scope' | 'separator' | 'homoglyph' | 'affix' | 'edit-distance';
}

export interface PopularIndex {
  names: string[];
  downloads: Map<string, number>;
  byNormalized: Map<string, string>;
  byHomoglyph: Map<string, string>;
}

export function buildIndex(entries: [string, number][]): PopularIndex {
  const names: string[] = [];
  const downloads = new Map<string, number>();
  const byNormalized = new Map<string, string>();
  const byHomoglyph = new Map<string, string>();
  for (const [n, d] of entries) {
    names.push(n);
    downloads.set(n, d);
    const norm = normalizeSeparators(n);
    if (!byNormalized.has(norm)) byNormalized.set(norm, n);
    const h = deHomoglyph(n);
    if (!byHomoglyph.has(h)) byHomoglyph.set(h, n);
  }
  return { names, downloads, byNormalized, byHomoglyph };
}

/** Find the popular package this name most plausibly imitates. Undefined if the name is itself popular. */
export function nearestPopular(name: string, idx: PopularIndex, maxDistance = 2): PopularHit | undefined {
  if (idx.downloads.has(name)) return undefined;
  const hit = (n: string, distance: number, reason: PopularHit['reason']): PopularHit => ({
    name: n,
    distance,
    weeklyDownloads: idx.downloads.get(n) ?? 0,
    reason,
  });
  const bare = stripScope(name);
  if (bare !== name && idx.downloads.has(bare)) return hit(bare, 0, 'scope');
  const norm = normalizeSeparators(name);
  const sep = idx.byNormalized.get(norm);
  if (sep && sep !== name) return hit(sep, damerau(name, sep), 'separator');
  const hg = idx.byHomoglyph.get(deHomoglyph(name));
  if (hg && hg !== name) return hit(hg, damerau(name, hg), 'homoglyph');
  for (const s of stripAffixes(name)) {
    if (idx.downloads.has(s)) return hit(s, damerau(name, s), 'affix');
  }
  const limit = bare.length >= 5 ? maxDistance : Math.min(1, maxDistance);
  if (bare.length < 3) return undefined;
  let best: PopularHit | undefined;
  for (const p of idx.names) {
    const pb = stripScope(p);
    if (Math.abs(pb.length - bare.length) > limit) continue;
    if (pb.length < 3) continue;
    const d = damerau(bare, pb, limit);
    if (d <= limit && d > 0 && (!best || d < best.distance)) best = hit(p, d, 'edit-distance');
    if (best?.distance === 1) break; // names are sorted by popularity: first distance-1 match wins
  }
  return best;
}

/** Popular names close to `name` (for alternative suggestions), sorted by distance then downloads. */
export function similarPopular(name: string, idx: PopularIndex, maxDistance = 3, limit = 5): PopularHit[] {
  const bare = stripScope(name);
  const tokens = bare.split(/[-_.]/).filter((t) => t.length >= 3);
  const out: PopularHit[] = [];
  for (const p of idx.names) {
    if (p === name) continue;
    const pb = stripScope(p);
    const d = damerau(bare, pb, maxDistance);
    if (d <= maxDistance) {
      out.push({ name: p, distance: d, weeklyDownloads: idx.downloads.get(p) ?? 0, reason: 'edit-distance' });
      continue;
    }
    // token match: "fuzzy-search-turbo" → popular names that equal one of its distinctive tokens
    const ptoks = pb.split(/[-_.]/);
    const shared = tokens.filter((t) => ptoks.includes(t) || pb === t).length;
    if (shared && tokens.length) {
      out.push({
        name: p,
        distance: 10 - shared,
        weeklyDownloads: idx.downloads.get(p) ?? 0,
        reason: 'affix',
      });
    }
  }
  return out.sort((a, b) => a.distance - b.distance || b.weeklyDownloads - a.weeklyDownloads).slice(0, limit);
}
