import type { BuilderState } from '@parker2808/cms-builder/core';
import type { DraftTransport, TreeNode, TreeOperation } from '@parker2808/cms-core/tree';
import { render, type RenderOptions } from '@testing-library/react';
import type { ReactElement, ReactNode } from 'react';

import { createBlockMetaPort } from '../block-meta';
import { BuilderProvider, type PropertyDraft } from '../context/builder-context';
import { createDefaultTranslate } from '../messages/default-messages';
import type {
  BuilderHostPorts,
  BuilderLocale,
  BuilderMessages,
  BuilderPermissions,
  BuilderUiKit,
  RecoveryStorage,
} from '../ports';
import { defaultUiKit } from '../ui/default-ui-kit';
import {
  BLOCK_REGISTRY,
  testHostCatalog,
  testHostFieldLabelsStub,
  testHostRegistry,
} from './host-fixtures';

const noopTransport: DraftTransport = {
  read: async () => ({ tree: null, revision: '0' }),
  save: async () => ({ tree: null, revision: '1' }),
};

const noopTree = {
  schemaVersion: 1 as const,
  root: { id: 'page', type: 'page' as const, responsive: { base: {} }, sections: [] },
};
const noopDraft = {
  load: async () => ({ mode: 'legacy' as const, revision: '0', tree: null }),
  activate: async () => ({ mode: 'tree' as const, revision: '1', tree: noopTree }),
  save: async () => ({ mode: 'tree' as const, revision: '1', tree: noopTree }),
  publish: async () => ({}),
  restore: async () => ({ mode: 'legacy' as const, revision: '0', tree: null }),
};

const defaultRecoveryStorage: RecoveryStorage = {
  getItem: () => null,
  setItem: () => {},
  removeItem: () => {},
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
  'choice.latest': 'Mới nhất',
  'choice.featured': 'Nổi bật',
  'choice.manual': 'Thủ công',
  'choice.default': 'Mặc định',
  'choice.compact': 'Thu gọn',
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
  transport?: DraftTransport;
  recoveryStorage?: RecoveryStorage;
  wrapper?: ({ children }: { children: ReactNode }) => ReactElement;
} & Omit<RenderOptions, 'wrapper'>;

export function buildBuilderTree(ui: ReactElement, options: RenderBuilderOptions): ReactElement {
  const locale = options.locale ?? 'en';
  const t = createDefaultTranslate(
    locale === 'vi' ? { ...viMessageOverrides, ...options.messageOverrides } : options.messageOverrides,
  );
  const blockMeta = createBlockMetaPort(testHostCatalog, {
    hostRegistry: testHostRegistry(),
    componentLabels: options.componentLabels,
    hostFieldLabels: { ...testHostFieldLabelsStub, ...options.hostFieldLabels },
  });
  const ports: BuilderHostPorts = {
    i18n: { locale, t },
    ui: options.ui ?? defaultUiKit,
    blockMeta,
    permissions: options.permissions ?? defaultPermissions,
    draft: noopDraft,
    transport: options.transport ?? noopTransport,
    recoveryStorage: options.recoveryStorage ?? defaultRecoveryStorage,
    listVersions: options.listVersions,
  };
  const Wrapper = options.wrapper;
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
      {Wrapper ? <Wrapper>{ui}</Wrapper> : ui}
    </BuilderProvider>
  );
}

export function renderBuilder(ui: ReactElement, options: RenderBuilderOptions) {
  let currentOptions = options;
  const wrap = (state: BuilderState) => buildBuilderTree(ui, { ...currentOptions, state });
  const view = render(wrap(options.state), options);
  return {
    ...view,
    rerenderState: (state: BuilderState) => view.rerender(wrap(state)),
    rerenderBuilder: (next: Partial<RenderBuilderOptions>) => {
      currentOptions = { ...currentOptions, ...next, state: next.state ?? currentOptions.state };
      view.rerender(wrap(currentOptions.state));
    },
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
                responsive: {
                  base: base as Extract<TreeNode, { type: 'component' }>['responsive']['base'],
                },
              },
            ],
          },
        ],
      },
    },
  };
}

export const definitions = Object.values(BLOCK_REGISTRY);