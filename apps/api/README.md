# CMS API (B2, pre-production)

NestJS/Prisma 7 API for a **new, isolated** CMS database. This is not a deployed
service and is not authorized to connect to, migrate, or copy any lil.p database.
Only `CMS_DATABASE_URL` whose database name exactly matches `CMS_DATABASE_NAME`
and begins with `cms_` is accepted. Never use a production URL in local tests.

## Browser contract (pre-production; disposable-DB CI and B2+B3 integration gate)

Admin/auth prefix: `/api/cms`; public Page route: `/api/public/pages`.
Admin routes require a new CMS session cookie;
mutations require an exact `Origin` and `X-CMS-CSRF` header. Auth:

| Method | Route | Request | Response |
| --- | --- | --- | --- |
| POST | `/auth/login` | `{email,password}` | `{csrfToken}` plus `__Host-cms_session` Secure/HttpOnly cookie |
| GET | `/auth/session` | cookie | `{userId,csrfToken}`; recover the CSRF header after a page refresh, never persist it in local storage |
| POST | `/auth/logout` | cookie + CSRF | `{ok:true}` plus cleared cookie |
| GET | `/admin/pages` | cookie | array of `{key,draftTreeRevision,publishedAt}` |
| POST | `/admin/pages` | `{key,title?,locale:'en'|'vi'}` | `{key,draftTreeRevision}` |
| GET | `/admin/pages/:key` | cookie | `{key,title,locale,seoTitleEn,seoTitleVi,seoDescriptionEn,seoDescriptionVi,draftTree,draftTreeRevision,blocks,publishedVersion,publishedAt}` |
| PATCH | `/admin/pages/:key` | `{expectedRevision,seoTitleEn?,seoTitleVi?,seoDescriptionEn?,seoDescriptionVi?}` | updated draft DTO |
| PUT or PATCH | `/admin/pages/:key/draft` | `{expectedRevision,tree}` | `{mode:'tree',revision,tree}` |
| POST | `/admin/pages/:key/publish` | `{expectedRevision,note?}` | `{key,version,revision}` |
| GET | `/admin/pages/:key/versions` | cookie | immutable version metadata array |
| POST | `/admin/pages/:key/versions/:version/restore` | `{expectedRevision}` | `{key,revision,restoredFrom,publishedVersionId}` |
| GET | `/api/public/pages/:key?locale=en\|vi` | none | `{contractVersion:1,publishedVersion,page:{key,seo,tree\|blocks}}`; 404 without publication |
| GET | `/health` | none | `{status:'ok'}` |

All revisions are **decimal strings**. A stale revision is HTTP 409; invalid
payload is 400, missing private session is 401, untrusted mutation origin or
missing CSRF is 403. Public reads do not include draft or session data. The
four EN/VI tree/legacy examples are in `fixtures/public-pages/`. B2 accepts the
`hero`, `page-header` and `prose` tree subset of lil.p's host registry; starter
`heading`/`paragraph` components are rejected on draft write and publication.
Nested localized Markdown with unmapped media is rejected. The 5 Dec 2026
author and media policy is recorded. The offline migration runner implements
null-on-import `createdById`, `importSourceCreatedById` audit storage (not
exposed on public routes), and the Cloudinary/lil.p URL allowlist; the live API
draft path still rejects unmapped media. No import is authorized. B3 keeps
mock-backed unit and browser CI separate; the B2+B3 integration gate exercises
this route set against disposable MySQL. These shapes are not a frozen cross-app contract.

## Signed publish invalidation (sender)

After a committed publish, the API records a durable `revalidate_delivery` outbox
row in the same database transaction as the published-pointer update. An in-process
sender (off unless **both** `REVALIDATE_WEBHOOK_SECRET` and `CMS_REVALIDATE_URL` are
set; a missing name does not stop the API) POSTs signed UTF-8 JSON `{key,version,timestamp,deliveryId}` to the configured
absolute URL with header `x-cms-signature: sha256=<hex>` (HMAC-SHA256 over the exact
raw body bytes) and does not follow redirects. `CMS_REVALIDATE_URL` must be HTTPS in production; loopback `http` is
allowed only when `NODE_ENV` is `test`. An expired in-progress lease is claimed again and counts toward the attempt cap. Retries use bounded exponential backoff; identical bodies are
retried only within a 300-second timestamp window, then reconciled against the current
published pointer with a fresh `deliveryId`. Fixed redacted logs only; no secret,
signature, body, or response payload in logs.

## Local verification

`pnpm --filter @parker2808/cms-api typecheck` and `test` require no database.
The API CI workflow creates only a disposable MySQL service named `cms_ci`,
deploys fresh target-only migrations and runs `test:e2e`. No production
provisioning, deployment, migration, or data export is part of this PR.
