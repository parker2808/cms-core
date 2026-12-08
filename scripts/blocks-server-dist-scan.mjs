import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/** Direct server deps plus transitive remark/rehype-family roots (P5-R6 dist scan). */
export const serverDependencyRoots = [
  'unified',
  'remark-parse',
  'remark-rehype',
  'rehype-sanitize',
  'rehype-stringify',
  'unist-util-visit',
];

export const serverDependencyPrefixes = [
  'remark-',
  'rehype-',
  'hast-',
  'mdast-',
  'micromark-',
  'unified',
  'unist-',
  'vfile',
];

export function isForbiddenBrowserServerImport(specifier) {
  const root = specifier.split('/')[0];
  if (serverDependencyRoots.includes(root) || serverDependencyRoots.includes(specifier)) {
    return true;
  }
  return serverDependencyPrefixes.some(
    (prefix) => root.startsWith(prefix) || specifier.startsWith(prefix),
  );
}

export function collectImportSpecifiers(code) {
  const specifiers = new Set();
  for (const match of code.matchAll(/from\s*["']([^"']+)["']/g)) specifiers.add(match[1]);
  for (const match of code.matchAll(/import\s*["']([^"']+)["']/g)) specifiers.add(match[1]);
  for (const match of code.matchAll(/import\s*\(\s*["']([^"']+)["']\s*\)/g)) specifiers.add(match[1]);
  for (const match of code.matchAll(/require\s*\(\s*["']([^"']+)["']\s*\)/g)) specifiers.add(match[1]);
  return specifiers;
}

export function scanFilesForForbiddenImports(files) {
  const hits = [];
  for (const file of files) {
    const code = readFileSync(file, 'utf8');
    for (const specifier of collectImportSpecifiers(code)) {
      if (isForbiddenBrowserServerImport(specifier)) {
        hits.push({ file, specifier });
      }
    }
  }
  return hits;
}

export function distFilesForEntry(distRoot, entry) {
  if (entry.includes('/')) {
    const [head, tail] = entry.split('/');
    return [join(distRoot, head, `${tail}.js`), join(distRoot, head, `${tail}.cjs`)];
  }
  return [join(distRoot, `${entry}.js`), join(distRoot, `${entry}.cjs`)];
}

export function entryImportsForbidden(distRoot, entry) {
  return scanFilesForForbiddenImports(distFilesForEntry(distRoot, entry));
}