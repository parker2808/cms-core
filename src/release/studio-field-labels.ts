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
    intro: { en: 'Intro', vi: 'Đoạn mở đầu' },
    showEmail: { en: 'Show email', vi: 'Hiện email' },
    showSocial: { en: 'Show social links', vi: 'Hiện liên kết mạng xã hội' },
  },
} as const satisfies StudioFieldLabelMap;

const localeIsVi = (locale: string): locale is 'vi' => locale === 'vi';

/** Neutral lookup for Studio forms. Missing field returns the path. Unknown locale falls back to `en`. */
export function getStudioLabel(
  componentType: StudioComponentType,
  fieldPath: string,
  locale: string,
): string {
  const bucket = STUDIO_FIELD_LABELS[componentType];
  const entry = Object.prototype.hasOwnProperty.call(bucket, fieldPath)
    ? bucket[fieldPath as keyof typeof bucket]
    : undefined;
  if (!entry) return fieldPath;
  const loc: StudioLabelLocale = localeIsVi(locale) ? 'vi' : 'en';
  return entry[loc];
}

export function studioComponentTypes(): readonly StudioComponentType[] {
  return STUDIO_COMPONENTS;
}