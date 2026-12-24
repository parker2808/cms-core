---
name: cms-packed-exports
description: >-
  How pnpm test validates packed @parker2808/cms-core tarballs: pnpm pack, 38-file
  allowlist, installed ESM/CJS subpaths. Use when changing package.json exports or tsup.
---

# CMS packed exports

The standalone library ships as a **private tarball**, not a public registry
publish. CI and `pnpm test` enforce the same shape.

## What `pnpm test` does (root package)

From [package.json](../../../package.json):

1. `pnpm build`: `tsup` then `node scripts/measure-cms-core.mjs` (gzip budgets; `./release` 8 KiB, `./blocks` 8 KiB, `./blocks/server` 2448 B approved cap).
2. `node --test test/*.test.mjs scripts/*.test.mjs`

Packed export coverage lives in
[scripts/packed-exports.test.mjs](../../../scripts/packed-exports.test.mjs).

## Checks to expect after export changes

| Check | Location |
| --- | --- |
| `pnpm pack` produces one `.tgz` | `packed-exports.test.mjs` |
| Exactly **38** paths under `package/` | same |
| Only `package.json`, `README.md`, `LICENSE`, and `dist/**` (+ `react/server.*`, `blocks/server.*`) | regex allowlist in test |
| Installed consumer resolves each export subpath (ESM + CJS) | same |
| No unexpected root export | `package.json` has no `"."` export |

## When you change `exports`, `files`, or tsup

1. Update [package.json](../../../package.json) `exports` / `typesVersions` / `sideEffects`.
2. Align the repo tsup config (root build script) with new entry files.
3. If the tarball file count or paths change, update the **26-file** assertion and regex in `packed-exports.test.mjs` in the **same PR** with reviewer justification.
4. Run only the packed-exports test: `pnpm build`, then `node --test scripts/packed-exports.test.mjs`. Do not run `pnpm test` locally; the full suite is GitHub CI's job (`release-gate.yml` runs it on every pull request).

## `files` field

Root `files`: `dist/**`, `README.md`, `LICENSE` only — only library artifacts
enter the packed tarball ([docs/LESSONS.md](../../../docs/LESSONS.md)).