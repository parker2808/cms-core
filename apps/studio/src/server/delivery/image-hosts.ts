import { imageHostsSchema } from '../projects/project-validation.ts';

// S6 P6b (design section 4; Revision 1 R1.4): the project's image host list, checked again before it is served. The
// write path already checks each entry (projectUpdateBodySchema, the same imageHostSchema), so this guards the stored
// JSON itself. The list feeds a CSP img-src: `*`, spaces, semicolons, schemes, paths and IP literals must never reach
// a response. Pure: no database, no clock.

/** The served list, or null when the stored value is not a valid list. The caller answers 500 and serves nothing. */
export function servedImageHosts(stored: unknown): string[] | null {
  const parsed = imageHostsSchema.safeParse(stored);
  return parsed.success ? parsed.data : null;
}
