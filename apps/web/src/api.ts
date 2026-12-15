// API client + shared types. Types mirror packages/engine/src/types.ts and packages/cli/src/store.ts.
export type Verdict = 'PASS' | 'HOLD' | 'STOP';
export type Mode = 'local' | 'public';

export interface Finding {
  ruleId: string;
  verdict: Verdict;
  title: string;
  detail: string;
  evidence: Record<string, unknown>;
  suggestion?: string[];
  suppressed?: boolean;
}

export interface Decision {
  verdict: Verdict;
  findings: Finding[];
  agentMessage: string;
  humanMessage: string;
  latencyMs: number;
  engineVersion: string;
  input?: string;
  summary?: string;
}

export interface FollowedBy {
  id: number;
  ts: string;
  action_summary: string;
  verdict: Verdict;
  seconds: number;
}

export interface EventRow {
  id: number;
  ts: string;
  agent: string;
  session_id: string | null;
  cwd: string | null;
  tool: string | null;
  action_summary: string;
  verdict: Verdict;
  rule_ids: string[];
  findings: Finding[];
  agent_message: string | null;
  human_message: string | null;
  latency_ms: number;
  followup_of: number | null;
  kind: string;
  packages: string[];
  followed_by?: FollowedBy | null;
}

export interface Health {
  ok: boolean;
  version: string;
  mode: Mode;
  llm: boolean;
  hookInstalled?: boolean;
  hookFile?: string | null;
  shimActive?: boolean;
  policyMode?: 'enforce' | 'warn';
  failPolicy?: string;
  configWarnings?: string[];
  lastError?: unknown;
}

export interface Stats {
  counts: Record<Verdict, number>;
  selfCorrections: number;
  topRules: { id: string; n: number }[];
  p50LatencyMs: number | null;
  p95LatencyMs: number | null;
  totalEvents?: number;
  sinceHours?: number;
}

export interface RuleInfo {
  id: string;
  family: string;
  title: string;
  description: string;
  defaultVerdict: Verdict | 'dynamic';
}

export type RuleLevel = 'default' | 'pass' | 'hold' | 'stop' | 'off';

export interface Policy {
  mode: 'enforce' | 'warn';
  failPolicy: string;
  rules: Record<string, RuleLevel>;
  allow: { packages: string[]; paths: string[]; commands: string[] };
  [k: string]: unknown;
}

export interface ConfigResponse {
  policy: Policy;
  provenance: Record<string, unknown>;
  files?: unknown;
  warnings?: string[];
  editTarget?: string;
  rules: RuleInfo[];
}

function meta(name: string): string {
  if (typeof document === 'undefined') return '';
  return document.querySelector<HTMLMetaElement>(`meta[name="${name}"]`)?.content ?? '';
}

/** Server injects the mode; under `vite dev` the tag is empty, so fall back to ?mode= (default local). */
export function getMode(): Mode {
  const m = meta('slopstop-mode') || new URLSearchParams(location.search).get('mode') || 'local';
  return m === 'public' ? 'public' : 'local';
}

export const getToken = () => meta('slopstop-token');

export class ApiError extends Error {
  status: number;
  code: string;
  retryAfter?: number;
  constructor(status: number, code: string, message: string, retryAfter?: number) {
    super(message);
    this.status = status;
    this.code = code;
    this.retryAfter = retryAfter;
  }
}

export async function api<T>(
  path: string,
  init: { method?: string; body?: unknown; signal?: AbortSignal } = {},
): Promise<T> {
  const method = init.method ?? 'GET';
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (method !== 'GET') headers['X-Slopstop-Token'] = getToken();
  if (init.body !== undefined) headers['Content-Type'] = 'application/json';
  let res: Response;
  try {
    res = await fetch(path, {
      method,
      headers,
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      signal: init.signal,
    });
  } catch (e) {
    if ((e as Error).name === 'AbortError') throw e;
    throw new ApiError(0, 'NETWORK', 'Could not reach the slopstop server.');
  }
  const text = await res.text();
  let json: any = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    /* non-JSON body */
  }
  if (!res.ok) {
    const e = json?.error;
    const ra = e?.retryAfter ?? Number(res.headers.get('Retry-After') ?? '') ?? undefined;
    throw new ApiError(
      res.status,
      e?.code ?? `HTTP_${res.status}`,
      e?.message ?? res.statusText ?? 'Request failed',
      Number.isFinite(ra) && ra > 0 ? ra : undefined,
    );
  }
  return json as T;
}
