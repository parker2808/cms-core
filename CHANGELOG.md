# Changelog

## Unreleased

- Align the B2 public Page route/envelope and host tree subset with lil.p's
  strict reader; add shared EN/VI fixtures and reject nested unmapped media.
- Document proposed free-tier independent CMS provisioning, Page-only cutover and signed published-content consumer contract; no infrastructure or runtime change.
- Specify durable cross-instance webhook delivery completion and retry gates; no runtime change.
- Add private API/admin workspace placeholders without changing the root library
  exports or standalone release gate.

## 0.1.0

- First private standalone extraction of the reviewed cms-core package from lil.p main `5ea13342e0e530399771586aed7d99a73986cc0d`.
- Add frozen-install CI gates for types, lint, dependency boundary, tests, packed subpaths and full retained-history secret scan.
- The package remains `UNLICENSED`, private and without a root export; no public registry publication or lil.p consumer switch is part of this release.
