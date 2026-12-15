import { createHash } from 'node:crypto';
import hallucinated from '../data/hallucinated.json' with { type: 'json' };
import npmData from '../data/popular-npm.json' with { type: 'json' };
import pypiData from '../data/popular-pypi.json' with { type: 'json' };
import type { Ecosystem } from '../types.ts';
import { buildIndex, type PopularIndex } from './similarity.ts';

interface PopularFile {
  source: string;
  snapshotDate: string;
  downloadsUnit: string;
  packages: [string, number][];
}

const indexes = new Map<string, PopularIndex>();

export function popularIndex(eco: Ecosystem, topN = 5000): PopularIndex {
  const key = `${eco}:${topN}`;
  let idx = indexes.get(key);
  if (!idx) {
    const data = (eco === 'npm' ? npmData : pypiData) as PopularFile;
    idx = buildIndex(data.packages.slice(0, topN));
    indexes.set(key, idx);
  }
  return idx;
}

export function popularMeta(eco: Ecosystem) {
  const d = (eco === 'npm' ? npmData : pypiData) as PopularFile;
  return {
    source: d.source,
    snapshotDate: d.snapshotDate,
    downloadsUnit: d.downloadsUnit,
    count: d.packages.length,
  };
}

const H = hallucinated as { salt: string; npm: string[]; pypi: string[] };
const hallSets = { npm: new Set(H.npm), pypi: new Set(H.pypi) };

/** Names are stored as salted hashes so the repo never publishes a list of squattable names. */
export function hallucinationHash(eco: Ecosystem, name: string): string {
  return createHash('sha256').update(`${H.salt}:${eco}:${name}`).digest('hex').slice(0, 20);
}

export function inHallucinationList(eco: Ecosystem, name: string): boolean {
  return hallSets[eco].has(hallucinationHash(eco, name));
}
