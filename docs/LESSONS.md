# Lessons

- 2026-11-16: Keep the release-gated root package in place when adding pnpm
  application workspaces; app placeholders must not enter its packed artifact.
- 2026-11-16: Keep a draft admin's API credentials and CMS mutations behind a
  same-origin, allowlisted proxy with canonical Origin + CSRF checks, host-only
  cookies and no-store. An isolated mock gate proves UI/security wiring, not
  integration with the separate B2 service or approval to deploy.
