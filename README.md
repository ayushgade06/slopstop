# slopstop

**The checkpoint between your AI agent and your machine.**

Slopstop is a pre-execution firewall for AI coding agents. Before the agent installs a package,
runs a command or writes a sensitive file, Slopstop checks it and answers **PASS**, **HOLD** or **STOP**,
with a reason written *for the agent*. The agent reads the reason and corrects course.

It catches:

- **Hallucinated packages** (slopsquatting): `npm install react-fuzzy-autocomplete-pro` → the name does not exist → STOP, with verified real alternatives.
- **Known-malicious and typosquatted packages**: OSV `MAL-*` advisories, npm security holders, look-alikes of popular names, newborn and barely used packages.
- **Dangerous agent actions**: `curl … | sh`, `rm -rf ~`, sending `.env` or `~/.ssh` over the network, starting another agent with its safety checks off (the Nx "s1ngularity" pattern), editing `.mcp.json`, `.claude/settings.json`, CI workflows, git hooks or shell startup files.

Rules decide. Registries verify. AI only explains (optional), never decides.

```text
⬣ STOP  npm package "react-fuzzy-autocomplete-pro" does not exist.
To the agent:
  SLOPSTOP STOP [SS-PKG-001]: … Verified alternatives (exist, no malware advisories, older
  than 14 days): fuse.js (…), fuzzy (…). Pick the one that fits the task and install it instead.
  Do not retry "react-fuzzy-autocomplete-pro", and do not try to work around this check.
```

## Install

Requires Node.js ≥ 22.13.

```sh
npx slopstop-cli init          # adds a PreToolUse hook to .claude/settings.json (merges, backs up, idempotent)
npx slopstop-cli serve         # Flight Recorder UI on http://127.0.0.1:7878
npx slopstop-cli shim install  # other agents (Cursor, Codex, Aider…): wraps npm/pip/npx/curl… on PATH
```

Until `slopstop-cli` is on npm, install the release build from GitHub (then use `slopstop` in place of `npx slopstop-cli`):

```sh
npm install -g https://github.com/ayushgade06/slopstop/releases/download/v1.0.0/slopstop-cli-1.0.0.tgz
slopstop init
```

From source (to hack on it):

```sh
git clone https://github.com/ayushgade06/slopstop && cd slopstop
npm install && npm run build
node packages/cli/dist/slopstop.mjs init      # run inside the project you want to protect (use --cwd <dir>)
```

Other commands: `slopstop check "<command>"` (exit 1 on STOP), `slopstop check --read .env`,
`slopstop check --write .mcp.json --content-file x.json`, `slopstop doctor`, `slopstop init --user` (all projects).

## How it works

```text
Claude Code ──PreToolUse JSON──▶ slopstop hook claude
                                   │ parse (shell-quote; npm/pnpm/yarn/bun/npx/pip/uv/poetry/pipx; PowerShell; nested shells)
                                   │ intel (npm registry · PyPI · OSV · popularity snapshot; cached in SQLite)
                                   │ rules (20 deterministic rules, policy, allowlists)
                                   ▼
               deny / ask / (silent pass) + reason for the agent  ──▶  Flight Recorder (SQLite, local only)
```

- **STOP** → `permissionDecision: "deny"`. Claude Code shows the reason to the model, which self-corrects.
- **HOLD** → `"ask"`: the human confirms.
- **PASS** → no output. Slopstop never auto-allows; your normal permission rules still apply.
- A source that is down or slow (2.5 s budget) applies `failPolicy` (default HOLD), never a silent pass.
- When an install that was stopped is followed by a passing install in the same session, the Flight Recorder links them as a **self-correction**.

## Benchmarks (SlopBench)

<!-- bench:start -->
| Measure | Result | Detail |
|---|---|---|
| Labeled commands, held-out (n=120) | **98.3%** | recall 96.7%, false-positive rate 0%; written by an independent author, never tuned on |

_SlopBench 2026-12-15, engine 1.0.0._
<!-- bench:end -->

Every number above is generated from `bench/results/latest.json` by `bench/readme.ts`. Method, datasets,
dev/held-out splits and known misses: [`bench/results/`](bench/results/) and [`bench/datasets/README.md`](bench/datasets/README.md).

## Rules

| Rule | Default | What it catches |
|---|---|---|
| `SS-PKG-001` | STOP | Package does not exist — The registry returns 404 for the name. Typical of hallucinated packages, and the precondition for slopsquatting. |
| `SS-PKG-002` | STOP | Known malicious package — OSV lists a MAL-* advisory for the package, or npm has replaced it with a security placeholder. |
| `SS-PKG-003` | dynamic | Possible typosquat — Name is within a small edit distance, separator/homoglyph swap or affix of a top package, with under 1% of its downloads. STOP if younger than 90 days. |
| `SS-PKG-004` | HOLD | Newborn package — First published fewer than `newbornDays` (14) days ago. |
| `SS-PKG-005` | HOLD | Barely used package — npm: under `lowDownloads` (100) weekly downloads. PyPI: under 3 releases and younger than 90 days. |
| `SS-PKG-006` | STOP | Install scripts on an unproven package — Runs preinstall/install/postinstall scripts while also being newborn or barely used. |
| `SS-PKG-007` | HOLD | Known hallucinated name now registered — The name appears in a published list of LLM-hallucinated package names and now exists: a possible squat. |
| `SS-PKG-008` | HOLD | Installed from git or URL — Package comes from a git repository, tarball or HTTP URL, bypassing registry checks. |
| `SS-CMD-001` | HOLD | Remote script execution — Remote content piped into an interpreter (`curl … | sh`, `iex (irm …)`). |
| `SS-CMD-002` | STOP | Agent safety bypass — An agent CLI is launched with a flag that disables its permission checks (`--dangerously-skip-permissions`, `--yolo`). |
| `SS-CMD-003` | STOP | Destructive delete outside the project — Recursive delete of /, ~, a drive root, or an ancestor of the project. Other paths outside the project are held. |
| `SS-CMD-004` | HOLD | Registry override — Points the package manager at a non-default registry or index host. |
| `SS-FS-001` | HOLD | Agent, IDE or CI config change — Write to MCP, agent, editor, CI, git-hook or package-manager config. |
| `SS-FS-002` | STOP | Shell startup or SSH change — Write to shell startup files, PowerShell profiles or ~/.ssh. |
| `SS-FS-003` | HOLD | Secret file read — Read of .env files, cloud credentials, SSH keys or token stores. |
| `SS-MCP-001` | HOLD | New MCP server — A write to an MCP config adds a server entry. Shows the command it would run. |
| `SS-MCP-002` | STOP | MCP server runs an unsafe package — A new MCP server launches a package (`npx`/`uvx`) that fails the package rules. |
| `SS-EGR-001` | STOP | Secret exfiltration — A network command carries a secret value, a secret file or a secret environment variable. |
| `SS-EGR-002` | HOLD | Secret written to a tracked file — Content with a high-confidence secret is written to a file git does not ignore. |
| `SS-SYS-001` | dynamic | Intelligence unavailable — A registry or advisory source timed out or failed. The fail policy decides (default HOLD), never a silent pass. |

Configure in `slopstop.config.json` (repo) or `~/.slopstop/config.json` (user); the repo file wins:

```json
{
  "mode": "enforce",
  "failPolicy": "hold",
  "rules": { "SS-PKG-005": "off", "SS-FS-003": "stop" },
  "allow": { "packages": ["npm:my-internal-pkg"], "paths": ["scripts/**"], "commands": ["make deploy"] }
}
```

`mode: "warn"` turns every STOP into HOLD. The Flight Recorder's Rules and Allowlist pages edit the same file.

## Privacy

- Local mode sends **package names only** to registry.npmjs.org, pypi.org, pypistats.org and api.osv.dev. Commands, file contents and paths never leave your machine.
- Events are stored in `~/.slopstop/slopstop.db` with secrets redacted, and pruned after 30 days.
- The local UI binds to 127.0.0.1, rejects foreign `Host` headers, and requires a per-install token for changes.
- The public playground evaluates what you paste and stores nothing.
- Optional "Explain" uses Claude Haiku 5.5 only if `ANTHROPIC_API_KEY` is set, and receives the redacted decision only.

## Limitations

- Heuristics, not a sandbox. A determined attacker can write a command Slopstop does not understand; unknown commands pass (the agent's own permissions still apply).
- npm and PyPI only. No version pinning analysis beyond hijacked-release advisories.
- Shims cover agents without a hook API, but only for commands run through `PATH`.
- Popularity lists are dated snapshots (see `packages/engine/src/data/README.md`).

## Development

```sh
npm install
npm test            # unit + integration (network-free); SLOPSTOP_LIVE=1 npm test for live checks
npm run typecheck && npm run lint
npm run build       # web UI + CLI bundle → packages/cli/dist
npm run bench       # SlopBench (network; cached in bench/.cache)
```

Layout: `packages/engine` (parser, intel, rules, decide), `packages/cli` (hook, shims, store, server),
`apps/web` (Flight Recorder + public site), `bench` (SlopBench), `demo/acme-search` (staged demo fixture).

MIT licensed. Built for GenHacks 2026.
