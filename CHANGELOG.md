# Changelog

## Unreleased

- Rehearse the one-time Page export/import/verify path against a SELECT-only
  source fixture and B2 target schema, with host content validation and drift checks.
- Align the B2 public Page route/envelope and host tree subset with lil.p's
  strict reader; add shared EN/VI fixtures and reject nested unmapped media.
- Reject recognized media URLs embedded in localized Markdown or nested Page JSON before export/import; retain the separate asset-retention gate.
- Add draft SELECT-only consistent Page snapshot bundle and idempotent target import with checksums, tested only against synthetic disposable MySQL.
- Draft Page migration kit: strict three-table schema and unresolved author/media checks, plus synthetic import verification in an ephemeral MySQL CI service. No production migration runner.
- Stage inactive Free Render/Docker and Vercel admin configuration, with
  schema-only CI validation and explicit one-off migration/security gates.
- Document proposed free-tier independent CMS provisioning, Page-only cutover and signed published-content consumer contract; no infrastructure or runtime change.
- Specify durable cross-instance webhook delivery completion and retry gates; no runtime change.
- Add private API/admin workspace placeholders without changing the root library
  exports or standalone release gate.

## 0.1.0

- First private standalone extraction of the reviewed cms-core package from lil.p main `5ea13342e0e530399771586aed7d99a73986cc0d`.
- Add frozen-install CI gates for types, lint, dependency boundary, tests, packed subpaths and full retained-history secret scan.
- The package remains `UNLICENSED`, private and without a root export; no public registry publication or lil.p consumer switch is part of this release.
