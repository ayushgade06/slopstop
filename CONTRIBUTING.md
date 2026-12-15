# Contributing

1. `npm install`, then `npm test`, `npm run typecheck`, `npm run lint` must pass.
2. Rule changes need at least 5 positive and 5 negative cases in `packages/engine/test/rules.test.ts`.
3. Parser changes need cases in `packages/engine/test/parse.test.ts`; the parser must never throw.
4. Bench numbers in docs come from `bench/results/latest.json` (`npm run bench`, then `node bench/readme.ts`). Never type them by hand.
5. Do not tune thresholds on `bench/datasets/commands-heldout.jsonl` or held-out splits.
6. Never put a real secret or a real attack host in a fixture: use `example.invalid` and obviously fake keys.
7. Never register a package name that appears in harvest output.
