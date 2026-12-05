/** Parse CMS_BLOCK_TYPES for migration gates and the B2 public reader. */
export function parseCmsBlockTypes(configured) {
  return new Set(
    (configured ?? '').split(',').map((type) => type.trim()).filter(Boolean),
  );
}