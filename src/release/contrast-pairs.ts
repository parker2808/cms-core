export type ContrastPairKind = 'text' | 'ui';

export type ContrastPair = {
  fg: string;
  bg: string;
  kind: ContrastPairKind;
};

export const CONTRAST_PAIRS: readonly ContrastPair[] = [
  { fg: 'builder-text', bg: 'builder-surface', kind: 'text' },
  { fg: 'builder-accent-text', bg: 'builder-accent', kind: 'text' },
  { fg: 'builder-accent', bg: 'builder-surface', kind: 'ui' },
  { fg: 'builder-focus', bg: 'builder-surface', kind: 'ui' },
];