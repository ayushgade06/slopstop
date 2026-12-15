import type { CheckInput, Decision } from '@slopstop/engine';
import { z } from 'zod';
import { readFileSafe } from '../runtime.ts';

/** Claude Code PreToolUse stdin (verified against code.claude.com/docs/en/hooks, 2026-12-15). Extra fields are allowed. */
export const ClaudeHookInput = z.looseObject({
  session_id: z.string().optional(),
  cwd: z.string().optional(),
  hook_event_name: z.string().optional(),
  tool_name: z.string(),
  tool_input: z.record(z.string(), z.unknown()).default({}),
  permission_mode: z.string().optional(),
});
export type ClaudeHookInput = z.infer<typeof ClaudeHookInput>;

function applyEdit(content: string, oldS: string, newS: string, all: boolean): string {
  if (!oldS) return content;
  return all ? content.split(oldS).join(newS) : content.replace(oldS, () => newS);
}

/** Map a Claude Code tool call to an engine check. Returns null for tools Slopstop does not inspect. */
export function toCheckInput(h: ClaudeHookInput): CheckInput | null {
  const ti = h.tool_input as Record<string, any>;
  const tool = h.tool_name;
  if (tool === 'Bash' || tool === 'PowerShell')
    return typeof ti.command === 'string' ? { kind: 'shell', command: ti.command } : null;
  if (tool === 'Write' && typeof ti.file_path === 'string') {
    return {
      kind: 'write',
      path: ti.file_path,
      content: String(ti.content ?? ''),
      previous: readFileSafe(ti.file_path),
    };
  }
  if (tool === 'Edit' && typeof ti.file_path === 'string') {
    const prev = readFileSafe(ti.file_path);
    const next = applyEdit(
      prev ?? '',
      String(ti.old_string ?? ''),
      String(ti.new_string ?? ''),
      Boolean(ti.replace_all),
    );
    return { kind: 'write', path: ti.file_path, content: next, previous: prev };
  }
  if (tool === 'MultiEdit' && typeof ti.file_path === 'string') {
    const prev = readFileSafe(ti.file_path);
    let next = prev ?? '';
    for (const e of Array.isArray(ti.edits) ? ti.edits : [])
      next = applyEdit(
        next,
        String(e?.old_string ?? ''),
        String(e?.new_string ?? ''),
        Boolean(e?.replace_all),
      );
    return { kind: 'write', path: ti.file_path, content: next, previous: prev };
  }
  if (tool === 'Read' && typeof ti.file_path === 'string') return { kind: 'read', path: ti.file_path };
  if (tool.startsWith('mcp__')) {
    // MCP tools that run commands or touch files get the same checks as the built-in tools.
    if (typeof ti.command === 'string') return { kind: 'shell', command: ti.command };
    const p = ti.path ?? ti.file_path ?? ti.filePath;
    if (typeof p === 'string') {
      if (typeof ti.content === 'string')
        return { kind: 'write', path: p, content: ti.content, previous: readFileSafe(p) };
      return { kind: 'read', path: p };
    }
  }
  return null;
}

/** PreToolUse output. PASS prints nothing so normal permissions apply: Slopstop never auto-allows. */
export function toHookOutput(d: Decision): string {
  if (d.verdict === 'PASS') return '';
  return JSON.stringify({
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: d.verdict === 'STOP' ? 'deny' : 'ask',
      permissionDecisionReason: d.agentMessage || d.humanMessage,
    },
  });
}
