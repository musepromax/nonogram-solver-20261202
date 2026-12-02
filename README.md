# Nonogram Solver

A deterministic nonogram (paint-by-numbers) solver for the make.fun bounty
`nonogram-solver-01-run-20261202`. One run answers all 10 instances of a set.

## How it works

- **Exact line solving.** Each row and column is solved exactly with a
  forward/backward dynamic program over a small block automaton. That gives
  every cell the line forces, plus the exact per-cell fill marginals.
- **Propagation.** Forced cells are pushed through rows and columns with a
  worklist until nothing moves. Each line's exact solve is cached and only
  recomputed when its cells change.
- **Search.** When propagation stalls, branch on the line with the fewest
  completions (up to 128), trying its completions best-first by their
  marginal score; otherwise branch on the single most ambiguous cell
  (combined row/column marginal closest to a coin flip).
- **Deterministic budgets.** Search is capped by a node budget that depends
  only on puzzle size (≤900 cells: 20,000 nodes; ≤2,600 cells: 3,000 nodes;
  larger: 1,000 nodes). The wall clock is never read, so two runs always
  take the same path.

## Files

- `main.ts` — entry point: `node main.ts` reads `/input/<id>/puzzle.txt` and
  writes `/output/<id>/solution.txt` (`#` filled, `.` empty, one line a row).
- `solver.ts` — the solver.
- `LICENSE` — MIT.

## Verification (practice set, kit `grade-local --driver process`)

- Score **500,000 / 1,000,000**: i001–i004 and i006 solved exactly;
  i005, i007–i010 unsolved within their node budgets (all 10 answered in
  the stated format).
- Runtime **28.3 s / 28.4 s** per execution, of the 60 s wall budget.
- Deterministic: two full runs produce byte-identical outputs
  (`diff -r` clean; the grader's regrade reproduced them byte for byte).
- Entry size 25,052 bytes over 5 files (limit 1 MiB).
