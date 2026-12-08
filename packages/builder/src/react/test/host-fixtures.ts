import type { ComponentRegistry } from '@parker2808/cms-core/tree';

import { BLOCK_REGISTRY } from '../../../test/fixtures/host-blocks/block-registry.constant';
import type { BlockCatalog } from '../../core/ports';

export { BLOCK_REGISTRY };

export const testHostCatalog: BlockCatalog = {
  hostComponentKinds: Object.keys(BLOCK_REGISTRY),
  hostDefaults(componentType: string) {
    const entry = BLOCK_REGISTRY[componentType as keyof typeof BLOCK_REGISTRY];
    return entry?.defaults as Record<string, unknown> | undefined;
  },
};

export function testHostRegistry(): ComponentRegistry {
  return Object.fromEntries(
    Object.values(BLOCK_REGISTRY).map((definition) => [
      definition.type,
      { props: definition.props },
    ]),
  );
}

/** Host field-key labels used in tests (not locale-specific; mirrors lil.p next-intl stub). */
/** Vietnamese display names aligned with lil.p admin.pages.types (palette search tests). */
export const testHostComponentLabelsVi: Record<string, string> = {
  hero: 'Đầu trang',
  pageHeader: 'Tiêu đề trang',
  ctaBand: 'Dải kêu gọi hành động',
  statBand: 'Dải chỉ số',
  techMarquee: 'Dải công nghệ',
  featuredCase: 'Dự án nổi bật',
  domainGrid: 'Lưới lĩnh vực',
  caseGrid: 'Lưới dự án',
  process: 'Quy trình',
  skillGroups: 'Nhóm kỹ năng',
  postList: 'Danh sách bài viết',
  aboutIntro: 'Giới thiệu bản thân',
  timeline: 'Dòng thời gian',
  principleList: 'Nguyên tắc',
  educationList: 'Học vấn',
  cvDownload: 'Tải CV',
  prose: 'Văn bản',
  projectsBrowser: 'Duyệt dự án',
  notesBrowser: 'Duyệt ghi chú',
  contactForm: 'Biểu mẫu liên hệ',
};

export const shellMessageOverridesVi: Partial<import('../ports').BuilderMessages> = {
  'shell.title': 'Trình dựng trang',
  'shell.components': 'Thành phần',
  'shell.layers': 'Lớp',
  'shell.search': 'Tìm thành phần',
  'properties.title': 'Thuộc tính',
};

export const testHostFieldLabelsStub: Record<string, string> = {
  'admin.blocks.hero.ctaLabel': 'CTA label',
  'admin.blocks.field.href': 'URL liên kết',
  'admin.blocks.heading.title': 'Tiêu đề',
};