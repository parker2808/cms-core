import type { StudioComponentType } from './studio-components';
import { STUDIO_COMPONENTS } from './studio-components';

export type StudioLabelLocale = 'en' | 'vi';

export type StudioFieldLabel = {
  readonly en: string;
  readonly vi: string;
};

export type StudioFieldLabelMap = {
  readonly [Type in StudioComponentType]: Readonly<Record<string, StudioFieldLabel>>;
};

/** P5-R3: EN and VI labels for editable props on each Studio component. */
export const STUDIO_FIELD_LABELS = {
  heading: {
    text: { en: 'Text', vi: 'Văn bản' },
    level: { en: 'Heading level', vi: 'Cấp heading' },
  },
  paragraph: {
    text: { en: 'Text', vi: 'Văn bản' },
  },
  'rich-text': {
    text: { en: 'Plain text', vi: 'Văn bản thuần' },
  },
  image: {
    src: { en: 'Image URL', vi: 'URL ảnh' },
    alt: { en: 'Alt text', vi: 'Mô tả ảnh' },
  },
  button: {
    label: { en: 'Label', vi: 'Nhãn' },
    href: { en: 'Link URL', vi: 'URL liên kết' },
  },
  divider: {},
  spacer: {
    size: { en: 'Size', vi: 'Kích thước' },
  },
  'page-header': {
    eyebrow: { en: 'Eyebrow', vi: 'Dòng phụ' },
    title: { en: 'Title', vi: 'Tiêu đề' },
    intro: { en: 'Intro', vi: 'Giới thiệu' },
  },
  prose: {
    markdown: { en: 'Markdown', vi: 'Markdown' },
  },
  'cta-band': {
    title: { en: 'Title', vi: 'Tiêu đề' },
    intro: { en: 'Intro', vi: 'Giới thiệu' },
    showEmail: { en: 'Show email', vi: 'Hiện email' },
    showSocial: { en: 'Show social links', vi: 'Hiện liên kết mạng xã hội' },
  },
} as const satisfies StudioFieldLabelMap;

function resolveStudioLabelLocale(locale: string): StudioLabelLocale {
  const base = locale.trim().split(/[-_]/)[0]?.toLowerCase() ?? '';
  return base === 'vi' ? 'vi' : 'en';
}

function labelBucketForComponent(
  componentType: string,
): Readonly<Record<string, StudioFieldLabel>> | undefined {
  if (!Object.prototype.hasOwnProperty.call(STUDIO_FIELD_LABELS, componentType)) {
    return undefined;
  }
  return STUDIO_FIELD_LABELS[componentType as StudioComponentType];
}

/** Neutral lookup for Studio forms. Missing field returns the path. Unknown locale falls back to `en`. */
export function getStudioLabel(
  componentType: string,
  fieldPath: string,
  locale: string,
): string {
  const bucket = labelBucketForComponent(componentType);
  if (!bucket) return fieldPath;
  if (!Object.prototype.hasOwnProperty.call(bucket, fieldPath)) {
    return fieldPath;
  }
  const entry = bucket[fieldPath as keyof typeof bucket] as StudioFieldLabel;
  const loc = resolveStudioLabelLocale(locale);
  return entry[loc];
}

export function assertStudioFieldLabelKeysMatch(
  components: readonly string[],
  labels: Readonly<Record<string, unknown>>,
): void {
  const componentSet = new Set<string>(components);
  for (const key of Object.keys(labels)) {
    if (!componentSet.has(key)) {
      throw new Error(`labels without component ${key}`);
    }
  }
  for (const type of components) {
    if (!Object.prototype.hasOwnProperty.call(labels, type)) {
      throw new Error(`component without labels ${type}`);
    }
  }
}

export function assertStudioFieldLabelKeysMatchComponents(): void {
  assertStudioFieldLabelKeysMatch(STUDIO_COMPONENTS, STUDIO_FIELD_LABELS);
}

export function assertStudioFieldLabelsComplete(
  labels: Readonly<Record<string, StudioFieldLabel>>,
  type: string,
  fieldPaths: readonly string[],
): void {
  for (const path of fieldPaths) {
    if (!Object.prototype.hasOwnProperty.call(labels, path)) {
      throw new Error(`missing ${type}.${path}`);
    }
  }
}

export function studioComponentTypes(): readonly StudioComponentType[] {
  return STUDIO_COMPONENTS;
}