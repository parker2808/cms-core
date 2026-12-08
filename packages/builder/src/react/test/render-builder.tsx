import type { TreeOperation } from '@parker2808/cms-core/tree';
import type { DraftTransport } from '@parker2808/cms-core/tree';
import { render, type RenderOptions } from '@testing-library/react';
import type { ReactElement, ReactNode } from 'react';

import type { BuilderState } from '../../core/canvas/commands';
import { createBlockMetaPort } from '../block-meta';
import { BuilderProvider, type PropertyDraft } from '../context/builder-context';
import { createDefaultTranslate } from '../messages/default-messages';
import type {
  BuilderHostPorts,
  BuilderLocale,
  BuilderMessages,
  BuilderPermissions,
  BuilderUiKit,
} from '../ports';
import { defaultUiKit } from '../ui/default-ui-kit';
import {
  BLOCK_REGISTRY,
  testHostCatalog,
  testHostFieldLabelsEn,
  testHostRegistry,
} from './host-fixtures';

const noopTransport: DraftTransport = {
  read: async () => ({ tree: null, revision: '0' }),
  save: async () => ({ tree: null, revision: '1' }),
};

const defaultPermissions: BuilderPermissions = {
  canEdit: true,
  canPublish: true,
  canRestore: true,
};

const viMessageOverrides: Partial<BuilderMessages> = {
  'properties.title': 'Thuộc tính',
  'properties.base': 'Cơ bản',
  'properties.mobile': 'Di động',
  'properties.tablet': 'Máy tính bảng',
  'properties.desktop': 'Máy tính bàn',
  'properties.empty': 'Chọn thành phần để chỉnh sửa thuộc tính.',
  'properties.unavailable': 'Thành phần này không có thuộc tính chỉnh sửa.',
  'properties.invalid': 'Giá trị không hợp lệ; thay đổi được giữ tại đây và chưa được lưu.',
  'properties.inherited': 'Kế thừa từ cơ bản',
  'properties.override': 'Đã ghi đè ở đây',
  'properties.clear': 'Xóa ghi đè',
  'properties.add': 'Thêm',
  'properties.english': 'Tiếng Anh',
  'properties.vietnamese': 'Tiếng Việt',
  'properties.ids': 'ID dạng số, cách nhau bằng dấu phẩy',
  'properties.breakpoints': 'Điểm ngắt',
  'properties.addHeading': 'Thêm tiêu đề',
  'properties.sectionHeading': 'Tiêu đề mục',
  'spacing.sm': 'Nhỏ',
  'spacing.md': 'Vừa',
  'spacing.lg': 'Lớn',
};

export type RenderBuilderOptions = {
  state: BuilderState;
  locale?: BuilderLocale;
  onEdit?: (operation: TreeOperation, typing?: boolean) => string | undefined;
  onEndTyping?: () => void;
  pageKey?: string;
  propertyDrafts?: Map<string, PropertyDraft>;
  componentLabels?: Record<string, string>;
  hostFieldLabels?: Record<string, string>;
  permissions?: BuilderPermissions;
  messageOverrides?: Partial<BuilderMessages>;
  ui?: BuilderUiKit;
  listVersions?: BuilderHostPorts['listVersions'];
  wrapper?: ({ children }: { children: ReactNode }) => ReactElement;
} & Omit<RenderOptions, 'wrapper'>;

function builderTree(ui: ReactElement, options: RenderBuilderOptions) {
  const locale = options.locale ?? 'en';
  const t = createDefaultTranslate(
    locale === 'vi' ? { ...viMessageOverrides, ...options.messageOverrides } : options.messageOverrides,
  );
  const blockMeta = createBlockMetaPort(testHostCatalog, {
    hostRegistry: testHostRegistry(),
    componentLabels: options.componentLabels,
    hostFieldLabels: { ...testHostFieldLabelsEn, ...options.hostFieldLabels },
  });
  const ports: BuilderHostPorts = {
    i18n: { locale, t },
    ui: options.ui ?? defaultUiKit,
    blockMeta,
    permissions: options.permissions ?? defaultPermissions,
    transport: noopTransport,
    recoveryStorage: {
      getItem: () => null,
      setItem: () => {},
      removeItem: () => {},
    },
    listVersions: options.listVersions,
  };
  return (
    <BuilderProvider
      state={options.state}
      actions={{
        onEdit: options.onEdit ?? (() => undefined),
        onEndTyping: options.onEndTyping,
      }}
      meta={{ pageKey: options.pageKey, propertyDrafts: options.propertyDrafts }}
      ports={ports}
    >
      {ui}
    </BuilderProvider>
  );
}

export function renderBuilder(ui: ReactElement, options: RenderBuilderOptions) {
  const Wrapper = options.wrapper;
  const wrap = (state: BuilderState) => {
    const tree = builderTree(ui, { ...options, state });
    return Wrapper ? <Wrapper>{tree}</Wrapper> : tree;
  };
  const view = render(wrap(options.state), options);
  return {
    ...view,
    rerenderState: (state: BuilderState) => view.rerender(wrap(state)),
  };
}

export function hostState(type: string, base: Record<string, unknown>): BuilderState {
  return {
    selectedId: 'block',
    document: {
      schemaVersion: 1,
      root: {
        id: 'page',
        type: 'page',
        responsive: { base: {} },
        sections: [
          {
            id: 'section',
            type: 'section',
            responsive: { base: {} },
            content: [
              {
                id: 'block',
                type: 'component',
                componentType: type,
                responsive: { base: base },
              },
            ],
          },
        ],
      },
    },
  };
}

export const definitions = Object.values(BLOCK_REGISTRY);