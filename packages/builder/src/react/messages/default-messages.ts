import type { BuilderMessageKey, BuilderMessages, BuilderTranslate } from '../ports';

export const defaultMessages: BuilderMessages = {
  'properties.title': 'Properties',
  'properties.base': 'Base',
  'properties.mobile': 'Mobile',
  'properties.tablet': 'Tablet',
  'properties.desktop': 'Desktop',
  'properties.empty': 'Select a component to edit its properties.',
  'properties.unavailable': 'This component has no editable properties.',
  'properties.invalid': 'Invalid value; your edit is kept here and has not been saved.',
  'properties.inherited': 'Inherited from base',
  'properties.override': 'Overridden here',
  'properties.clear': 'Clear override',
  'properties.add': 'Add',
  'properties.english': 'English',
  'properties.vietnamese': 'Vietnamese',
  'properties.ids': 'Numeric IDs separated by commas',
  'properties.breakpoints': 'Breakpoint',
  'properties.addHeading': 'Add heading',
  'properties.sectionHeading': 'Section heading',
  'spacing.sm': 'Small',
  'spacing.md': 'Medium',
  'spacing.lg': 'Large',
  'choice.latest': 'Latest',
  'choice.featured': 'Featured',
  'choice.manual': 'Manual',
  'choice.default': 'Default',
  'choice.compact': 'Compact',
  'versions.publish': 'Publish',
  'versions.history': 'Version history',
  'versions.loading': 'Loading versions…',
  'versions.empty': 'No published versions yet',
  'versions.failed': 'Could not load versions',
  'versions.retry': 'Retry',
  'versions.version': 'Version',
  'versions.restore': 'Restore draft',
  'versions.confirm': 'Restore this version to the draft?',
  'versions.warning':
    'This replaces the current server draft. It does not publish or delete any version.',
  'versions.restoreFailed': 'Could not restore the draft. Check the server draft before trying again.',
  'versions.cancel': 'Cancel',
  'versions.pending': 'Working…',
};

export function createDefaultTranslate(
  overrides: Partial<BuilderMessages> = {},
): BuilderTranslate {
  const table = { ...defaultMessages, ...overrides };
  return (key: BuilderMessageKey) => table[key];
}