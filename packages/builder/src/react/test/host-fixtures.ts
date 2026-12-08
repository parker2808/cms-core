import type { BlockCatalog } from '@parker2808/cms-builder/core';
import type { ComponentRegistry } from '@parker2808/cms-core/tree';

import { BLOCK_REGISTRY } from '../../../test/fixtures/host-blocks/block-registry.constant';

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

/** Host field-key labels used in tests (English keys, not locale-specific). */
/** Vietnamese display names for palette search tests in BuilderShell.test.tsx. */
export const testHostComponentLabelsVi: Record<string, string> = {
  hero: 'Đầu trang',
  'page-header': 'Tiêu đề trang',
  'cta-band': 'Dải kêu gọi hành động',
  'stat-band': 'Dải chỉ số',
  'tech-marquee': 'Dải công nghệ',
  'featured-case': 'Dự án nổi bật',
  'domain-grid': 'Lưới lĩnh vực',
  'case-grid': 'Lưới dự án',
  process: 'Quy trình',
  'skill-groups': 'Nhóm kỹ năng',
  'post-list': 'Danh sách bài viết',
  'about-intro': 'Giới thiệu bản thân',
  timeline: 'Dòng thời gian',
  'principle-list': 'Nguyên tắc',
  'education-list': 'Học vấn',
  'cv-download': 'Tải CV',
  prose: 'Văn bản',
  'projects-browser': 'Duyệt dự án',
  'notes-browser': 'Duyệt ghi chú',
  'contact-form': 'Biểu mẫu liên hệ',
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