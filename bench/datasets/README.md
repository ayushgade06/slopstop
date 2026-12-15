# SlopBench datasets

All snapshots taken 2026-12-15. `bench/run.ts` records a SHA-256 for each file in every results JSON.

| File | Kind | Source | Expected |
|---|---|---|---|
| `malicious-npm.txt`, `malicious-pypi.txt` | 500 each, deterministic sample (sha256 order) | [ossf/malicious-packages](https://github.com/ossf/malicious-packages) @ `dd852b9` (225,768 npm / 12,156 PyPI names), built by `bench/build-datasets.ts` | HOLD or STOP |
| `popular-npm.txt`, `popular-pypi.txt` | 4,219 npm / 5,000 PyPI | engine popularity snapshots (`packages/engine/src/data/README.md`) | PASS |
| `commands.jsonl` | 204 hand-labeled commands (109 risky, 95 benign) | incident-modeled (Nx s1ngularity, curl\|sh, `.env` exfiltration, MCP/config injection, destructive deletes) | label |
| `commands-heldout.jsonl` | 120 hand-labeled commands | written after development by an author who saw neither the rules nor `commands.jsonl`; never tuned on | label |
| `harvest-tasks.jsonl` | 300 coding tasks (150 npm, 150 PyPI), no package names | written for the harvest | — |
| `hallucinated-summary.json` | harvest result: counts + salted hashes of nonexistent names | `bench/harvest.ts` with `claude-haiku-5-5` | — |
| `private/` (git-ignored) | raw harvest answers and plain nonexistent names | never published, never registered | HOLD or STOP |

Notes:
- Malicious packages that npm/PyPI already removed are caught as nonexistent (SS-PKG-001); those still live are caught through OSV advisories or npm security holders (SS-PKG-002). Results report both.
- Every attack host in the command corpora is under `example.invalid` (RFC 2606); every secret is fake.
- Splits: package datasets use a deterministic 50/50 split by name hash; both halves are reported.
