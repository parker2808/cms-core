# Lessons

- 2026-11-16: Keep the release-gated root package in place when adding pnpm
  application workspaces; app placeholders must not enter its packed artifact.
- 2026-11-16: Align B2 routes with the B3 same-origin mock before freezing DTOs;
  Prisma client generation must not require a live DB, while migration and
  runtime connections must check explicit new CMS target identity.
- 2026-11-16: Publish Page DTOs and tree components against the public host's
  strict reader and block registry, with shared EN/VI fixtures for both formats.
- 2026-11-17: Prove Page migration with a SELECT-only fixture user and the
  actual target migration SQL; verify a rerun and drift after import.
- 2026-11-16: Render Free cannot use `preDeployCommand`; schema-checked IaC
  must not silently trigger database migrations at startup. Keep a separately
  approved single-host, locked migration gate and disable auto-deploy until verified.
- 2026-11-16: Direct Vercel rewrites to an API would bypass the admin route's
  Origin/CSRF and cookie checks; use the protected server-side proxy instead.
- 2026-11-16: A schema-valid Blueprint does not prove its Docker image works;
  pin the reviewed API head and exercise build, migration, Page read and health
  with disposable MySQL before any service is created.
