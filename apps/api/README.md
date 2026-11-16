# CMS API (B2 draft)

NestJS/Prisma 7 API for a **new, isolated** CMS database. This is not a deployed
service and is not authorized to connect to, migrate, or copy any lil.p database.
Only `CMS_DATABASE_URL` whose database name exactly matches `CMS_DATABASE_NAME`
and begins with `cms_` is accepted. Never use a production URL in local tests.

## Browser contract (draft until disposable-DB CI and independent review)

Global prefix: `/api/cms`. Admin routes require a new CMS session cookie;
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
| GET | `/public/pages/:key?locale=en\|vi` | none | published-only `{key,seo,tree}` or `{key,seo,blocks}`; 404 without publication |
| GET | `/health` | none | `{status:'ok'}` |

All revisions are **decimal strings**. A stale revision is HTTP 409; invalid
payload is 400, missing private session is 401, untrusted mutation origin or
missing CSRF is 403. Public reads do not include draft or session data. The
standalone lil.p public adapter and host-specific legacy block definitions are
not yet implemented; do not treat the generic legacy-block fallback as verified
DTO compatibility. B0 must approve lossless author provenance and media asset
retention before any import. Keep B3 mock-only until this contract is reviewed.

## Local verification

`pnpm --filter @parker2808/cms-api typecheck` and `test` require no database.
The API CI workflow creates only a disposable MySQL service named `cms_ci`,
deploys fresh target-only migrations and runs `test:e2e`. No production
provisioning, deployment, migration, or data export is part of this PR.
