# Isolated CMS admin (B3, pre-production)

Next.js 16 / React 19, EN/VI page list, login and a minimal accessible Page-tree
editor. The host owns its block registry; tree validation/history comes from
`@parker2808/cms-core/tree`. Unlike lil.p, this app has **no access to its DB,
API write routes or credentials**. Only same-origin `/api/cms/*` calls reach the
separate CMS API. There is no deployment or production connection in this PR.

Set `ADMIN_ORIGIN` and `CMS_API_ORIGIN` **server-side only**; production requires
both HTTPS origins. Never use `NEXT_PUBLIC_*` for these values. Missing or
mismatched origins fail closed. `/api/cms/*` allowlists auth and CMS Page admin
routes only, forwards a host-only CMS session cookie, rejects mismatched
Origin and CSRF token on writes, denies upstream redirects and strips upstream
cookie Domain attributes. Login obtains the API's CSRF token and stores it in a
host-only HttpOnly cookie. No authenticated or preview response is cached.
Robots disallows all crawlers; metadata and response headers mark every route
noindex/nofollow. These controls are **not authentication**.

B2 and B3 are on main, pre-production and not deployed. Unit and browser CI still use a
**disposable mock** for `/api/cms/auth/*` and `/api/cms/admin/pages/*`. The separate
`B2 B3 real integration` Actions job exercises the production-built admin against the real
API and disposable MySQL (#9, `e945670`). Neither gate authorizes production deployment.
The editor accepts B2's `hero`,
`page-header` and `prose` subset; it edits localized page-header titles and
prose bodies through core tree validation/CAS. Hero settings are read-only, and
full visual builder parity is not implemented. Do not point this app at lil.p or deploy it until independent review and rollout gates pass.
The proxy allowlist includes B2's version list and
`/admin/pages/:key/versions/:version/restore`; the UI does not expose restore.

The mock now checks the login session and CSRF/Origin on draft and publish
mutations. Draft GET uses `draftTreeRevision`; draft PUT acknowledges
`{mode:'tree',revision,tree}` and publish acknowledges `{key,version,revision}`.
These are B2 draft shapes, not a frozen cross-app contract. A Page with a null
`draftTree` is **not** treated as empty: editing/publishing are disabled, since
it may contain legacy blocks and an implicit starter tree would destroy those
blocks. Tree writes return the canonical tree and revision; the editor blocks
input while a write is pending and preserves newer local edits if they raced
the response. SEO titles use a separate CAS PATCH and must both be saved before
publishing; no title is invented from the draft. The SSR document language
matches EN/VI. Descriptions, full legacy editing and real B2 integration remain
outside this app's current scope.

Run `pnpm --filter @parker2808/cms-core build`, then
`pnpm --filter @parker2808/cms-admin typecheck`, `test`, `build` and
`test:e2e` (browser install required). CI shards the mock-only browser gate.

## Real API integration gate

The `B2 B3 real integration` Actions job starts the built API and admin against
an isolated `cms_ci` MySQL service. The production build serves local HTTPS
directly; the API uses an ephemeral HTTPS test proxy. It seeds a synthetic user and unpublished
tree through the API, then runs `playwright.integration.config.ts` against the
built admin and its same-origin proxy. This gate checks that draft edits remain
private until publish, EN/VI public reads reflect the published snapshot,
logout revokes the session, foreign Origin is rejected and admin responses
have noindex headers. The versioned lil.p public reader is checked at the API
origin (`/api/public/pages/:key`, not through the admin `/api/cms` proxy).
Consumer-contract unit tests reject nested Markdown media references before
publish. The separate mock-only admin gate remains unchanged.
Passing this gate does not authorize production deployment, import, or cutover.
