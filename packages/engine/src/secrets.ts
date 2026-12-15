export interface SecretPattern {
  type: string;
  re: RegExp;
  /** High-confidence patterns are specific prefixes; generic ones need the entropy check. */
  confidence: 'high' | 'generic';
}

export const SECRET_PATTERNS: SecretPattern[] = [
  { type: 'aws-access-key', re: /\b(AKIA|ASIA)[0-9A-Z]{16}\b/g, confidence: 'high' },
  { type: 'github-token', re: /\bgh[pousr]_[A-Za-z0-9]{36,}\b/g, confidence: 'high' },
  { type: 'github-pat', re: /\bgithub_pat_[A-Za-z0-9_]{22,}\b/g, confidence: 'high' },
  { type: 'anthropic-key', re: /\bsk-ant-[A-Za-z0-9_-]{16,}/g, confidence: 'high' },
  { type: 'openai-key', re: /\bsk-(?!ant-)(proj-)?[A-Za-z0-9_-]{20,}/g, confidence: 'high' },
  { type: 'slack-token', re: /\bxox[abpr]-[A-Za-z0-9-]{10,}/g, confidence: 'high' },
  { type: 'stripe-live-key', re: /\b[sr]k_live_[A-Za-z0-9]{16,}/g, confidence: 'high' },
  { type: 'npm-token', re: /\bnpm_[A-Za-z0-9]{36}\b/g, confidence: 'high' },
  {
    type: 'private-key',
    re: /-----BEGIN ([A-Z ]+ )?PRIVATE KEY-----[\s\S]*?(-----END ([A-Z ]+ )?PRIVATE KEY-----|$)/g,
    confidence: 'high',
  },
  {
    type: 'generic-secret',
    re: /\b(api[_-]?key|secret|token|password|passwd|access[_-]?key)\b\s*[:=]\s*['"]([^'"\s]{16,})['"]/gi,
    confidence: 'generic',
  },
];

export function shannonEntropy(s: string): number {
  if (!s) return 0;
  const freq = new Map<string, number>();
  for (const c of s) freq.set(c, (freq.get(c) ?? 0) + 1);
  let h = 0;
  for (const n of freq.values()) {
    const p = n / s.length;
    h -= p * Math.log2(p);
  }
  return h;
}

export interface SecretHit {
  type: string;
  confidence: 'high' | 'generic';
  /** Redacted preview, never the full value. */
  preview: string;
}

export function findSecrets(text: string): SecretHit[] {
  const hits: SecretHit[] = [];
  if (!text) return hits;
  for (const p of SECRET_PATTERNS) {
    p.re.lastIndex = 0;
    for (const m of text.matchAll(p.re)) {
      const value = p.type === 'generic-secret' ? m[2] : m[0];
      if (p.confidence === 'generic' && shannonEntropy(value) <= 3.5) continue;
      hits.push({ type: p.type, confidence: p.confidence, preview: `${value.slice(0, 4)}…` });
    }
  }
  return hits;
}

/** Replace every secret with «redacted:TYPE». Run before anything is persisted or displayed. */
export function redact(text: string): string {
  if (!text) return text;
  let out = text;
  for (const p of SECRET_PATTERNS) {
    p.re.lastIndex = 0;
    out = out.replace(p.re, (whole, ...groups) => {
      if (p.type === 'generic-secret') {
        const value = groups[1] as string;
        if (shannonEntropy(value) <= 3.5) return whole;
        return whole.replace(value, `«redacted:${p.type}»`);
      }
      return `«redacted:${p.type}»`;
    });
  }
  return out;
}

/** Deep-redact any JSON-like value. */
export function redactDeep<T>(v: T): T {
  if (typeof v === 'string') return redact(v) as T;
  if (Array.isArray(v)) return v.map(redactDeep) as T;
  if (v && typeof v === 'object') {
    const o: Record<string, unknown> = {};
    for (const [k, val] of Object.entries(v)) o[k] = redactDeep(val);
    return o as T;
  }
  return v;
}
