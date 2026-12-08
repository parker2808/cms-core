import { defineBlock } from '../contracts';
import {
  ctaBandPropsSchema,
  pageHeaderPropsSchema,
  prosePropsSchema,
  slotPropsSchema,
} from './schemas';

const emptyLocalized = { en: '', vi: '' };

export const pageHeaderBlock = defineBlock({
  type: 'page-header',
  version: 1,
  props: pageHeaderPropsSchema,
  defaults: {
    eyebrow: emptyLocalized,
    title: { en: 'Title', vi: 'Title' },
    intro: emptyLocalized,
  },
  pages: [],
  customPage: true,
  layouts: ['ONE'],
  role: 'optional',
});

export const proseBlock = defineBlock({
  type: 'prose',
  version: 1,
  props: prosePropsSchema,
  defaults: { markdown: emptyLocalized },
  pages: [],
  customPage: true,
  layouts: ['ONE'],
  role: 'optional',
});

export const ctaBandBlock = defineBlock({
  type: 'cta-band',
  version: 1,
  props: ctaBandPropsSchema,
  defaults: {
    title: { en: 'Get in touch', vi: 'Get in touch' },
    intro: emptyLocalized,
    showEmail: false,
    showSocial: false,
  },
  pages: [],
  customPage: true,
  layouts: ['ONE', 'TWO'],
  role: 'optional',
});

export const slotBlock = defineBlock({
  type: 'slot',
  version: 1,
  props: slotPropsSchema,
  defaults: {
    name: 'content',
    required: false,
    providesH1: false,
    minHeight: 'md',
  },
  pages: [],
  customPage: true,
  layouts: ['ONE'],
  role: 'optional',
});

export const GENERIC_BLOCK_DEFINITIONS = [
  pageHeaderBlock,
  proseBlock,
  ctaBandBlock,
  slotBlock,
] as const;