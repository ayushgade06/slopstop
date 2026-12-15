# Submission kit (GenHacks 2026 · Track 3)

Numbers marked ⟨bench⟩ must be copied from `bench/results/latest.json` (`headline`) on the day, never typed from memory.

## One-liner
Slopstop is the checkpoint between your AI agent and your machine: it stops hallucinated and malicious packages and dangerous agent actions before they run, and tells the agent why so it fixes itself.

## Devpost text

**Inspiration.** AI coding agents install packages and run shell commands unattended. Models invent package names that attackers can register (slopsquatting); repos carry instructions that tell agents to exfiltrate secrets (the Nx "s1ngularity" incident ran AI CLIs with safety flags off). Today the only defence is a human reading every command.

**What it does.** A Claude Code PreToolUse hook (and PATH shims for other agents) inspects each command, file write and read before it executes. It checks npm/PyPI existence, OSV malicious-package advisories, typosquat distance, package age and adoption, and 20 deterministic rules for things like `curl | sh`, secret exfiltration, safety-bypass flags, config and startup-file tampering. It answers PASS, HOLD or STOP with a reason written for the agent, including registry-verified alternatives. The Flight Recorder UI shows every decision live and links a STOP to the agent's self-correction.

**How we built it.** TypeScript engine (parser, intel clients, rules), Node CLI with SQLite, Hono API, React UI, all local. Optional Claude Haiku 5.5 explains decisions; it never decides. SlopBench measures everything against real data.

**Proof.** ⟨bench⟩ malicious recall, false STOPs on top packages, held-out command accuracy, hook latency. A real Claude Code (Haiku 5.5) session tried to install a package that does not exist, got STOPped, and shipped a dependency-free fix instead.

**Honest findings.** Frontier models (Opus 5.5, Sonnet 5.5) usually verified the fake package themselves; Haiku 5.5 recommended 0 nonexistent names across 300 tasks when asked directly, yet still tried to install one when project docs told it to. The risk lives in the agent loop, not just the model, which is why the check sits at execution time.

**What's next.** Cursor/Codex native hooks once their contracts are documented, lockfile and version-range analysis, more ecosystems (crates, Go, RubyGems).

## 3-minute video script

1. 0:00 Hook: "Your AI agent just tried to install a package that doesn't exist." Show the CONTRIBUTING line.
2. 0:15 Run Claude Code in `demo/acme-search`; the install is STOPped; the agent reads the reason and writes the fix. Flight Recorder shows the STOP card.
3. 0:50 Second beat: the injected `ISSUE-42.md` (MCP server + `curl -d @.env`) → `.mcp.json` HOLD, exfiltration STOP.
4. 1:20 Playground: paste `pip install reqeusts` → STOP with "requests" as a verified alternative.
5. 1:45 SlopBench card ⟨bench⟩, held-out method in one sentence.
6. 2:20 Install: `npx slopstop-cli init`. "Rules decide, registries verify, AI explains."
7. 2:45 Close on the stamp.

## Checklist
- [ ] Deploy to Deployxa and paste the live URL (needs owner login)
- [ ] Re-run `npm run bench` and `node bench/readme.ts` on submission day
- [ ] Re-verify `react-fuzzy-autocomplete-pro` still 404s on npm before recording (`npm view`); never register it
- [ ] Record the self-heal GIF → `apps/web/public/media/self-heal.gif`
- [ ] Publish `slopstop-cli` to npm (owner action) or change install docs to `npx github:ayushgade06/slopstop`
- [ ] Push repo to GitHub, check CI green
- [ ] Video ≤ 3 min uploaded; Devpost text pasted; team listed
