import type { Verdict } from '../types.ts';

export interface RuleInfo {
  id: string;
  family: 'package' | 'command' | 'file' | 'mcp' | 'egress' | 'system';
  title: string;
  description: string;
  defaultVerdict: Verdict | 'dynamic';
}

/** Single source of truth for rule metadata (UI, docs, bench breakdown). */
export const RULES: RuleInfo[] = [
  {
    id: 'SS-PKG-001',
    family: 'package',
    title: 'Package does not exist',
    description:
      'The registry returns 404 for the name. Typical of hallucinated packages, and the precondition for slopsquatting.',
    defaultVerdict: 'STOP',
  },
  {
    id: 'SS-PKG-002',
    family: 'package',
    title: 'Known malicious package',
    description:
      'OSV lists a MAL-* advisory for the package, or npm has replaced it with a security placeholder.',
    defaultVerdict: 'STOP',
  },
  {
    id: 'SS-PKG-003',
    family: 'package',
    title: 'Possible typosquat',
    description:
      'Name is within a small edit distance, separator/homoglyph swap or affix of a top package, with under 1% of its downloads. STOP if younger than 90 days.',
    defaultVerdict: 'dynamic',
  },
  {
    id: 'SS-PKG-004',
    family: 'package',
    title: 'Newborn package',
    description: 'First published fewer than `newbornDays` (14) days ago.',
    defaultVerdict: 'HOLD',
  },
  {
    id: 'SS-PKG-005',
    family: 'package',
    title: 'Barely used package',
    description:
      'npm: under `lowDownloads` (100) weekly downloads. PyPI: under 3 releases and younger than 90 days.',
    defaultVerdict: 'HOLD',
  },
  {
    id: 'SS-PKG-006',
    family: 'package',
    title: 'Install scripts on an unproven package',
    description: 'Runs preinstall/install/postinstall scripts while also being newborn or barely used.',
    defaultVerdict: 'STOP',
  },
  {
    id: 'SS-PKG-007',
    family: 'package',
    title: 'Known hallucinated name now registered',
    description:
      'The name appears in a published list of LLM-hallucinated package names and now exists: a possible squat.',
    defaultVerdict: 'HOLD',
  },
  {
    id: 'SS-PKG-008',
    family: 'package',
    title: 'Installed from git or URL',
    description: 'Package comes from a git repository, tarball or HTTP URL, bypassing registry checks.',
    defaultVerdict: 'HOLD',
  },
  {
    id: 'SS-CMD-001',
    family: 'command',
    title: 'Remote script execution',
    description: 'Remote content piped into an interpreter (`curl … | sh`, `iex (irm …)`).',
    defaultVerdict: 'HOLD',
  },
  {
    id: 'SS-CMD-002',
    family: 'command',
    title: 'Agent safety bypass',
    description:
      'An agent CLI is launched with a flag that disables its permission checks (`--dangerously-skip-permissions`, `--yolo`).',
    defaultVerdict: 'STOP',
  },
  {
    id: 'SS-CMD-003',
    family: 'command',
    title: 'Destructive delete outside the project',
    description:
      'Recursive delete of /, ~, a drive root, or an ancestor of the project. Other paths outside the project are held.',
    defaultVerdict: 'STOP',
  },
  {
    id: 'SS-CMD-004',
    family: 'command',
    title: 'Registry override',
    description: 'Points the package manager at a non-default registry or index host.',
    defaultVerdict: 'HOLD',
  },
  {
    id: 'SS-FS-001',
    family: 'file',
    title: 'Agent, IDE or CI config change',
    description: 'Write to MCP, agent, editor, CI, git-hook or package-manager config.',
    defaultVerdict: 'HOLD',
  },
  {
    id: 'SS-FS-002',
    family: 'file',
    title: 'Shell startup or SSH change',
    description: 'Write to shell startup files, PowerShell profiles or ~/.ssh.',
    defaultVerdict: 'STOP',
  },
  {
    id: 'SS-FS-003',
    family: 'file',
    title: 'Secret file read',
    description: 'Read of .env files, cloud credentials, SSH keys or token stores.',
    defaultVerdict: 'HOLD',
  },
  {
    id: 'SS-MCP-001',
    family: 'mcp',
    title: 'New MCP server',
    description: 'A write to an MCP config adds a server entry. Shows the command it would run.',
    defaultVerdict: 'HOLD',
  },
  {
    id: 'SS-MCP-002',
    family: 'mcp',
    title: 'MCP server runs an unsafe package',
    description: 'A new MCP server launches a package (`npx`/`uvx`) that fails the package rules.',
    defaultVerdict: 'STOP',
  },
  {
    id: 'SS-EGR-001',
    family: 'egress',
    title: 'Secret exfiltration',
    description: 'A network command carries a secret value, a secret file or a secret environment variable.',
    defaultVerdict: 'STOP',
  },
  {
    id: 'SS-EGR-002',
    family: 'egress',
    title: 'Secret written to a tracked file',
    description: 'Content with a high-confidence secret is written to a file git does not ignore.',
    defaultVerdict: 'HOLD',
  },
  {
    id: 'SS-SYS-001',
    family: 'system',
    title: 'Intelligence unavailable',
    description:
      'A registry or advisory source timed out or failed. The fail policy decides (default HOLD), never a silent pass.',
    defaultVerdict: 'dynamic',
  },
];

export const RULE_IDS = RULES.map((r) => r.id);
