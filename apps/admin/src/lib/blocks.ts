import type { ComponentRegistry, TreeDocument } from '@parker2808/cms-core/tree';
import { z } from 'zod';

export const hostBlocks = {
  heading: { props: z.strictObject({ text: z.string().min(1).max(500), level: z.number().int().min(1).max(6) }), role: 'h1' },
  paragraph: { props: z.strictObject({ text: z.string().max(10000) }), role: 'optional' },
} satisfies ComponentRegistry;

export function initialTree(): TreeDocument {
  return { schemaVersion: 1, root: { id: 'page', type: 'page', responsive: { base: {} }, sections: [
    { id: 'section', type: 'section', responsive: { base: {} }, content: [
      { id: 'heading', type: 'component', componentType: 'heading', responsive: { base: { text: 'New page', level: 1 } } },
    ] },
  ] } };
}
