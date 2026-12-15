# Engine data snapshots

Regenerate with `node packages/engine/scripts/snapshot-popular.ts [npm|pypi|all]`.

| File                | What                                                                                                       | Source                                                                                                                                                   | Snapshot   |
| ------------------- | ---------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| `popular-npm.json`  | Top npm packages (4,219 of a 6,500-name seed resolved; rate limits dropped the rest) with weekly downloads | Seed names: [wooorm/npm-high-impact](https://github.com/wooorm/npm-high-impact) `lib/top-download.js`; counts: `api.npmjs.org/downloads/point/last-week` | 2026-12-15 |
| `popular-pypi.json` | Top 5,000 PyPI projects; weekly = 30-day count × 7/30                                                      | [hugovk/top-pypi-packages](https://hugovk.github.io/top-pypi-packages/) 30-day dump                                                                      | 2026-12-15 |
| `hallucinated.json` | Salted SHA-256 prefixes of package names LLMs invented (see `bench/`)                                      | Own harvest; the Spracklen et al. name list is not public                                                                                                | —          |

Why hashes for hallucinated names: publishing the plain list would hand squatters a
shopping list. Lookup is `sha256("slopstop-v1:" + eco + ":" + name)`, first 20 hex chars.

These lists are used for typosquat targets (SS-PKG-004) and for skipping network
lookups on very popular packages. They are snapshots: popularity drifts, and a
package that became popular after the snapshot is simply checked online.
