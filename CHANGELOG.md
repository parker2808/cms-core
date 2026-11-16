# Changelog

## Unreleased

- Draft isolated Next 16 CMS admin with EN/VI, light/dark, core tree editing,
  host-only CMS Page proxy and mock-backed unit/axe/keyboard CI. No deployment.
- B3 draft admin: prevent implicit legacy-tree overwrite, handle concurrent
  saves safely, save required bilingual SEO titles via CAS, and SSR locale lang.
- Align the admin proxy allowlist with B2's version restore route.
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
