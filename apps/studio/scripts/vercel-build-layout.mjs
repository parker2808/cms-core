import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * @param {string | URL} scriptUrl
 */
export function resolveVercelBuildLayout(scriptUrl) {
  const studioDir = join(dirname(fileURLToPath(scriptUrl)), '..');
  const repoRoot = join(studioDir, '..', '..');
  return { repoRoot, studioDir };
}