# Studio mutation grid (how to run)

`pnpm studio:proof:grid` applies each mutant in `apps/studio/test/proof-matrix.json` to a
temporary copy of `apps/studio` and requires a named killer test to fail by assertion.
It is a manual local gate. It is not in per-push CI and never writes the repo.

## Run

```sh
pnpm studio:proof:grid
```

The script first runs `prisma generate` and `pnpm build` (ignored output), then
`apps/studio/scripts/mutation-grid.mjs`. The run stops at once if the K2 validator
(`check-proof-matrix.mjs`) or the unmutated baseline is red. The whole grid has a 300 s budget;
each child run has at most 60 s.

## Read the output

- One line per matrix row: `R01 KILLED  R01a=KILLED ...`.
- `KILLED` for a row means every mutant in it was killed. Otherwise the row shows its worst mutant.
- `NOT-PROVEN` (lane `none`) and `NOT-IN-GRID(lane)` (`tsc-traps`, `tidb-integration`) are
  not failures and are not run by the grid.
- Any `SURVIVED` or `ERROR` line gives the reason below the row. The exit code is non-zero.
- The footer gives `head`, `dirty`, mutant counts and measured seconds.

## Verdicts

- **KILLED**: a named killer failed with `ERR_ASSERTION`.
- **SURVIVED**: every named killer ran and passed.
- **ERROR**: timeout, load failure, missing or duplicate or skipped killer, non-assertion failure, anchor not found exactly once, or budget exhausted.

## Do not

- Do not edit `proof-matrix.json`, the tests or production code to make a row green. Report the verdict instead.
- The grid reads no `.env` file: the sandbox copy excludes every `.env*` file and the child environment is an allowlist.
