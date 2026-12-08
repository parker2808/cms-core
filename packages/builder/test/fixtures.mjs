import { z } from 'zod';

import { mergeBuilderRegistry } from '../dist/core.js';

/** Host component kind names used by fixture catalog tests (not imported from any host repo). */
export const HOST_COMPONENT_KINDS = Object.freeze([
  'hero',
  'page-header',
  'cta-band',
  'stat-band',
  'tech-marquee',
  'featured-case',
  'domain-grid',
  'case-grid',
  'process',
  'skill-groups',
  'post-list',
  'about-intro',
  'timeline',
  'principle-list',
  'education-list',
  'cv-download',
  'prose',
  'projects-browser',
  'notes-browser',
  'contact-form',
]);

function isZodSchema(value) {
  return value !== null && typeof value === 'object' && typeof value.safeParse === 'function';
}

function deepFreezePlain(value) {
  if (value === null || typeof value !== 'object' || isZodSchema(value)) {
    return value;
  }
  if (!Object.isFrozen(value)) {
    Object.freeze(value);
  }
  for (const key of Reflect.ownKeys(value)) {
    deepFreezePlain(value[key]);
  }
  return value;
}

const hostDefaultsMap = deepFreezePlain(
  Object.fromEntries(
    HOST_COMPONENT_KINDS.map((kind) => [kind, deepFreezePlain({ title: `Fixture ${kind}` })]),
  ),
);

export const testCatalog = deepFreezePlain({
  hostComponentKinds: HOST_COMPONENT_KINDS,
  hostDefaults(componentType) {
    return hostDefaultsMap[componentType];
  },
});

const hostRegistryEntries = Object.fromEntries(
  HOST_COMPONENT_KINDS.map((kind) => [
    kind,
    {
      props: z.strictObject({
        title: z.string().min(1).max(200),
      }),
    },
  ]),
);

export const testRegistry = mergeBuilderRegistry(hostRegistryEntries);

export function createMemoryStorage() {
  const map = new Map();
  return {
    getItem(key) {
      return map.has(key) ? map.get(key) : null;
    },
    setItem(key, value) {
      map.set(key, value);
    },
    removeItem(key) {
      map.delete(key);
    },
  };
}

export const emptyDocument = deepFreezePlain({
  schemaVersion: 1,
  root: {
    id: 'page',
    type: 'page',
    responsive: { base: {} },
    sections: [],
  },
});