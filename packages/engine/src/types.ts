export type Verdict = 'PASS' | 'HOLD' | 'STOP';
export type Ecosystem = 'npm' | 'pypi';
export type PkgSource = 'registry' | 'git' | 'url' | 'path';

export interface PkgRef {
  ecosystem: Ecosystem;
  /** Normalized name (PEP 503 for PyPI). Empty for non-registry sources. */
  name: string;
  spec?: string;
  source: PkgSource;
  raw: string;
}

export type Manager =
  'npm' | 'npx' | 'pnpm' | 'yarn' | 'bun' | 'bunx' | 'pip' | 'uv' | 'uvx' | 'poetry' | 'pipx';

export type Action =
  | {
      type: 'install';
      ecosystem: Ecosystem;
      manager: Manager;
      packages: PkgRef[];
      executes: boolean;
      raw: string;
    }
  | { type: 'exec_remote'; raw: string; detail: string }
  | { type: 'network'; bin: string; argv: string[]; raw: string }
  | { type: 'fs_delete'; paths: string[]; recursive: boolean; raw: string }
  | { type: 'agent_cli'; bin: string; flags: string[]; raw: string }
  | { type: 'registry_override'; host: string; flag: string; raw: string }
  | { type: 'write'; path: string; content: string; previous?: string | null }
  | { type: 'read'; path: string }
  | { type: 'unknown'; raw: string };

export interface PackageFacts {
  ecosystem: Ecosystem;
  name: string;
  exists: boolean;
  createdAt?: string;
  latestVersion?: string;
  /** The version this install would get: the exact version requested, else the latest release. */
  resolvedVersion?: string;
  releaseCount?: number;
  weeklyDownloads?: number | null;
  hasInstallScripts?: boolean;
  /** MAL advisories (OSSF malicious-packages, via OSV) that affect resolvedVersion. */
  osvMalicious: string[];
  nearestPopular?: { name: string; distance: number; weeklyDownloads: number; reason: string };
  inPopularList: boolean;
  inHallucinationList: boolean;
  sources: Record<string, 'live' | 'cache' | 'snapshot' | 'unavailable'>;
}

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
  actions: Action[];
}

export type RuleLevel = 'default' | 'pass' | 'hold' | 'stop' | 'off';

export interface Policy {
  mode: 'enforce' | 'warn';
  failPolicy: 'pass' | 'hold' | 'stop';
  rules: Record<string, RuleLevel>;
  thresholds: { newbornDays: number; lowDownloads: number; typoMaxDistance: number; popularTopN: number };
  allow: { packages: string[]; paths: string[]; commands: string[] };
  protectedPaths: string[];
  llm: { enabled: boolean };
}

export interface FetchResponse {
  status: number;
  headers: { get(name: string): string | null };
  json(): Promise<any>;
}
export type Fetcher = (
  url: string,
  init?: { method?: string; body?: string; headers?: Record<string, string>; signal?: AbortSignal },
) => Promise<FetchResponse>;

export interface Cache {
  get(key: string): unknown | undefined;
  set(key: string, payload: unknown, ttlSeconds: number): void;
}

export interface Context {
  cwd: string;
  home: string;
  platform: NodeJS.Platform;
  readFile?: (absPath: string) => string | null;
  now?: () => number;
}
