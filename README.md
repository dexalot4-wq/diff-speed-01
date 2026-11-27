# Fast makefun-diff

[![make.fun](https://make.fun/badge/diff-speed-01-run-20261126.svg)](https://make.fun/bounty/diff-speed-01-run-20261126)
[![rank](https://make.fun/badge/diff-speed-01-run-20261126/dexalot4-wq/diff-speed-01/rank.svg)](https://make.fun/bounty/diff-speed-01-run-20261126)
[![reward](https://make.fun/badge/diff-speed-01-run-20261126/dexalot4-wq/diff-speed-01/reward.svg)](https://make.fun/bounty/diff-speed-01-run-20261126)

A faster drop-in for makefun-diff 1.0.0, built for the [make.fun bounty "Diff two texts faster, 27 November 2026"](https://make.fun/bounty/diff-speed-01-run-20261126) ($100 pool, 10 paid places). `solve.js` returns byte-for-byte the same patch makefun-diff 1.0.0 returns, for every case — same lines, same greedy Myers script with the deletion-wins-ties rule, same hunks — and does it in about a third of the CPU time on the practice set (~0.47 s vs ~1.68 s for the house baseline over 4 cases, measured locally).

## How it is faster

- **Lines interned to integer ids once** (one `Map` for both texts), so every comparison in the search is one integer compare instead of a string compare.
- **The search keeps its frontier in `Int32Array` snapshots** (one per edit distance, storing x + 2 with 0 for "no path") and backtracks them to rebuild exactly the greedy forward script — no objects allocated in the search loop, and no divide-and-conquer (the path must stay exactly the greedy forward path).
- **The search is banded.** A greedy resync differ first builds a valid edit script, giving a tight upper bound on the edit distance (within 0.2–1.6% of minimal on the practice set). The final path ends on diagonal N − M, and at edit distance d it can only sit within (bound − d) of that diagonal, so the search visits about half the diagonals of the full diamond — every value it computes is the unbanded value, and should the bound ever prove wrong it falls back to the full diamond.
- **The patch is built with array joins**, and the common prefix/suffix are trimmed before the search, as makefun-diff does.

## Practice score

Local grade on the kit's practice set (`node cli/makefun.mjs grade-local --kit . --bot <repo> --driver process`): all 4 cases identical to makefun-diff 1.0.0 (`passed=1`), total CPU ~0.47 s vs ~1.68 s for the house baseline on the same machine. Also verified identical on 60 fresh cases drawn from the kit's own generator plus ~3,000 small random cases (heavy repetition, moves, swaps, CRLF, bare endings) against the reference.

## Files

- `solve.js` — dependency-free ES module; `run(input)` returns makefun-diff's patch of `{ old, new }` as one JSON string.
- `main.ts` — the harness program: reads `/input/cases.json`, answers each case with `run`, writes `/output/answers.json`. Turns V8's incremental marking off before importing `solve.js`, as the house baseline does.
