import { z } from 'zod';

import canonicalKeys from '../../fixtures/public-host-registry-keys.json' with { type: 'json' };

const localized = (max) => z.object({
  en: z.string().min(1).max(max), vi: z.string().max(max).optional(),
});
const localizedMarkdown = z.object({ en: z.string().min(1), vi: z.string().optional() });
const cta = z.object({
  label: localized(48), href: z.enum(['/', '/about', '/projects', '/notes', '/contact']),
});

/** B2 public host tree subset; keep in sync with apps/api and apps/admin tree registries. */
export const hostRegistry = {
  hero: { role: 'h1', props: z.object({ primaryCta: cta, secondaryCta: cta.optional(),
    showDiagram: z.boolean(), showAvailability: z.boolean() }) },
  'page-header': { role: 'h1', props: z.object({ eyebrow: localized(48),
    title: localized(120), intro: localized(400).optional() }) },
  prose: { role: 'optional', props: z.object({ heading: z.object({ title: localized(120) }).optional(),
    body: localized(10000), aside: localized(10000).optional() }) },
};

// Mirror the public host's BLOCK_REGISTRY prop and layout contracts. Keep this
// explicit so a source block cannot be copied into a target that drops its body.
const heading = z.object({ eyebrow: localized(48).optional(), title: localized(120),
  intro: localized(400).optional(), iconKey: z.string().optional(),
  link: cta.optional() });
const withHeading = z.object({ heading: heading.optional() });

/** Legacy snapshot block registry used by the migration content gate. */
export const hostBlocks = {
  hero: { props: hostRegistry.hero.props, layouts: ['SPLIT_7_5', 'ONE'] },
  'page-header': { props: hostRegistry['page-header'].props, layouts: ['ONE'] },
  'cta-band': { props: z.object({ title: localized(120), intro: localized(400).optional(),
    showEmail: z.boolean(), showSocial: z.boolean() }), layouts: ['ONE'] },
  'stat-band': { props: withHeading.extend({ variant: z.enum(['default', 'compact']),
    statIds: z.array(z.number().int()) }), layouts: ['ONE'] },
  'tech-marquee': { props: withHeading, layouts: ['ONE'] },
  'featured-case': { props: withHeading.extend({ projectId: z.number().int().nullable() }), layouts: ['ONE'] },
  'domain-grid': { props: withHeading, layouts: ['FOUR', 'TWO'] },
  'case-grid': { props: withHeading.extend({ source: z.enum(['latest', 'featured', 'manual']),
    projectIds: z.array(z.number().int()), domainSlug: z.string().optional(),
    limit: z.number().int().min(1).max(6) }), layouts: ['THREE', 'TWO', 'ONE'] },
  process: { props: withHeading.extend({ showPrinciples: z.boolean() }), layouts: ['TWO', 'ONE'] },
  'skill-groups': { props: withHeading, layouts: ['THREE', 'ONE'] },
  'post-list': { props: withHeading.extend({ limit: z.number().int().min(1).max(6),
    tag: z.string().optional() }), layouts: ['ONE', 'TWO', 'THREE'] },
  'about-intro': { props: z.object({ eyebrow: localized(48), showCity: z.boolean(),
    showAvailability: z.boolean() }), layouts: ['SPLIT_4_8', 'ONE'] },
  timeline: { props: withHeading, layouts: ['ONE'] },
  'principle-list': { props: withHeading, layouts: ['TWO', 'ONE'] },
  'education-list': { props: withHeading, layouts: ['ONE', 'TWO'] },
  'cv-download': { props: withHeading, layouts: ['ONE'] },
  prose: { props: z.object({ heading: heading.optional(), body: localizedMarkdown,
    aside: localizedMarkdown.optional() }), layouts: ['ONE', 'SPLIT_8_4'] },
  'projects-browser': { props: z.object({ showFeatured: z.boolean(),
    pageSize: z.number().int().min(1).max(24) }), layouts: ['TWO', 'THREE'] },
  'notes-browser': { props: z.object({ showFeatured: z.boolean(),
    pageSize: z.number().int().min(1).max(24) }), layouts: ['ONE'] },
  'contact-form': { props: z.object({ eyebrow: localized(48), title: localized(120),
    intro: localized(400).optional() }), layouts: ['TWO', 'ONE'] },
};

function assertKeySet(label, actual, expected) {
  const left = [...actual].sort();
  const right = [...expected].sort();
  if (left.length !== right.length || left.some((key, index) => key !== right[index])) {
    throw new Error(`${label} registry drift (${left.join(',')} vs ${right.join(',')})`);
  }
}

assertKeySet('treeComponents', Object.keys(hostRegistry), canonicalKeys.treeComponents);
assertKeySet('legacyBlocks', Object.keys(hostBlocks), canonicalKeys.legacyBlocks);