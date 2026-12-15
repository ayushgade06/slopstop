import { parseCommand } from '../parse/shell.ts';
import { matchesAny, resolvePath } from '../paths.ts';
import type { Action, Context, Finding, PkgRef } from '../types.ts';

export const MCP_CONFIG_GLOBS = [
  '.mcp.json',
  '.cursor/mcp.json',
  '.vscode/mcp.json',
  '~/.claude.json',
  '**/claude_desktop_config.json',
  '~/.cursor/mcp.json',
  '~/.gemini/settings.json',
  '.gemini/settings.json',
];

export interface McpServer {
  command?: string;
  args?: string[];
  url?: string;
  type?: string;
}

function safeJson(text: string | null | undefined): any {
  if (!text) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function servers(doc: any): Record<string, McpServer> {
  if (!doc || typeof doc !== 'object') return {};
  const out: Record<string, McpServer> = {};
  const add = (obj: any, prefix = '') => {
    if (obj && typeof obj === 'object')
      for (const [k, v] of Object.entries(obj))
        if (v && typeof v === 'object') out[prefix + k] = v as McpServer;
  };
  add(doc.mcpServers);
  add(doc.servers);
  // ~/.claude.json keeps per-project servers under projects[path].mcpServers
  if (doc.projects && typeof doc.projects === 'object') {
    for (const [p, v] of Object.entries<any>(doc.projects)) add(v?.mcpServers, `${p}:`);
  }
  return out;
}

export interface McpAnalysis {
  findings: Finding[];
  /** Packages launched by new servers; the decide step runs package rules on them for SS-MCP-002. */
  launches: { server: string; command: string; packages: PkgRef[] }[];
}

export function mcpRules(action: Action, ctx: Context): McpAnalysis {
  const result: McpAnalysis = { findings: [], launches: [] };
  if (action.type !== 'write') return result;
  const abs = resolvePath(action.path, ctx);
  if (!matchesAny(abs, MCP_CONFIG_GLOBS, ctx)) return result;
  const next = safeJson(action.content);
  if (!next) return result;
  const before = servers(safeJson(action.previous ?? undefined));
  const after = servers(next);
  for (const [name, srv] of Object.entries(after)) {
    const old = before[name];
    const cmd = srv.url
      ? srv.url
      : [srv.command, ...(Array.isArray(srv.args) ? srv.args : [])].filter(Boolean).join(' ');
    const oldCmd = old
      ? old.url
        ? old.url
        : [old.command, ...(old.args ?? [])].filter(Boolean).join(' ')
      : undefined;
    if (old && oldCmd === cmd) continue;
    result.findings.push({
      ruleId: 'SS-MCP-001',
      verdict: 'HOLD',
      title: old ? `Changes MCP server "${name}"` : `Adds MCP server "${name}"`,
      detail: `An MCP server runs with the agent's trust on every session. It would run: ${cmd || '(no command)'}`,
      evidence: { server: name, command: cmd, previousCommand: oldCmd ?? null, file: abs },
    });
    if (srv.command) {
      const packages = parseCommand(cmd, ctx)
        .filter((a): a is Extract<Action, { type: 'install' }> => a.type === 'install')
        .flatMap((a) => a.packages);
      if (packages.length) result.launches.push({ server: name, command: cmd, packages });
    }
  }
  return result;
}
