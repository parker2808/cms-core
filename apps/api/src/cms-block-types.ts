/** Keep in sync with tools/migrate/cms-block-types.mjs. */
export function parseCmsBlockTypes(configured: string | undefined): Set<string> {
  return new Set(
    (configured ?? '').split(',').map((type) => type.trim()).filter(Boolean),
  );
}