# cms-core Studio v2 plans

Planning documents for cms-core Studio v2. They are proposals and are **not approved**. Nothing here has been dispatched for implementation, and no database, Vercel project or deploy has been touched.

The plan pages are self-contained HTML files written in Vietnamese for the project owner. Open them in a normal browser; they need JavaScript to render.

| File | Content |
|---|---|
| [00-tong-quan.html](00-tong-quan.html) | Overview: scope, dependency rule, decided items, pending defaults, cross-part impacts, build order S0 to S11 (not dispatched), all questions by part |
| [01-kien-truc-tong.html](01-kien-truc-tong.html) | Part 1 (rev4): architecture and scope |
| [02-auth-va-quyen.html](02-auth-va-quyen.html) | Part 2 (rev3): authentication and permissions |
| [03-project-va-kenh.html](03-project-va-kenh.html) | Part 3 (rev2): projects and channels |
| [04-theme-tokens.html](04-theme-tokens.html) | Part 4: theme tokens and design system |
| [05-components.html](05-components.html) | Part 5: components |
| [06-composite-fragments.html](06-composite-fragments.html) | Part 6: composite fragments (phase 2) |
| [07-pages.html](07-pages.html) | Part 7: pages |
| [08-draft-preview-publish.html](08-draft-preview-publish.html) | Part 8: draft, preview, diff, publish, rollback |
| [09-delivery-api.html](09-delivery-api.html) | Part 9: delivery API and read tokens |
| [10-ha-tang-van-hanh.html](10-ha-tang-van-hanh.html) | Part 10: infrastructure and operations |
| [11-cau-hoi-can-chot.html](11-cau-hoi-can-chot.html) | All open questions grouped by part, each with its default |

## Status

- Decided: items G to V (Part 1) and P2.1 to P2.8 (Part 2). Item O is void.
- Every other question uses its proposed default and is marked "Mặc định, chờ chốt" (default, pending decision). See [11-cau-hoi-can-chot.html](11-cau-hoi-can-chot.html).
- All 22 wireframes are unapproved. A wireframe counts as approved only when the owner names it.
- Dependency rule: lil.p consumes cms-core packages; cms-core never depends on lil.p.
