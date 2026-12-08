import type { DraftTransport } from '@parker2808/cms-core/tree';
import { vi } from 'vitest';

import { createBlockMetaPort } from '../block-meta';
import { createDefaultTranslate } from '../messages/default-messages';
import type { BuilderDraftPort, BuilderDraftResponse } from '../ports';
import type { BuilderHostInputPorts, BuilderLocale, BuilderPermissions } from '../ports';
import { defaultUiKit } from '../ui/default-ui-kit';
import { testHostCatalog, testHostRegistry } from './host-fixtures';

const sharedBlockMeta = createBlockMetaPort(testHostCatalog, { hostRegistry: testHostRegistry() });

export const emptyTree = {
  schemaVersion: 1 as const,
  root: { id: 'page', type: 'page' as const, responsive: { base: {} }, sections: [] },
};

export const viHostMessages = {
  'versions.history': 'Lịch sử phiên bản',
  'versions.restore': 'Khôi phục bản nháp',
  'versions.cancel': 'Hủy',
  'host.saved': 'Đã lưu bản nháp',
  'host.versionConflict': 'Bản nháp máy chủ đã thay đổi · tải lại trước khi thử lại',
  'host.legacy': 'Bản mẫu cục bộ · kích hoạt để lưu',
  'host.activate': 'Kích hoạt bản nháp cây',
  'host.conflict': 'Xung đột · thay đổi của bạn được giữ cục bộ',
  'host.legacyConflict': 'Bản nháp máy chủ đã được khôi phục · thay đổi của bạn vẫn được giữ cục bộ',
  'host.restoreLocal': 'Khôi phục thay đổi cục bộ',
  'host.dismissRecovery': 'Bỏ qua bản khôi phục',
  'host.recoveryFailed': 'Không thể khôi phục cục bộ. Hãy ở lại trang hoặc xuất các thay đổi.',
  'host.export': 'Xuất bản nháp cục bộ',
  'host.reviewChanges': 'Xem thay đổi',
  'host.reload': 'Bỏ thay đổi cục bộ và tải lại bản nháp máy chủ',
};

export function createHostTestDraft(): BuilderDraftPort {
  return {
    load: vi.fn(),
    activate: vi.fn(),
    save: vi.fn(),
    publish: vi.fn(),
    restore: vi.fn(),
  };
}

export function createHostTestPorts(options: {
  draft: BuilderDraftPort;
  locale?: BuilderLocale;
  permissions?: BuilderPermissions;
  listVersions?: BuilderHostInputPorts['listVersions'];
  transport?: DraftTransport;
  recoveryStorage?: BuilderHostInputPorts['recoveryStorage'];
  bootstrapDraft?: BuilderDraftResponse;
}): BuilderHostInputPorts {
  const locale = options.locale ?? 'en';
  const t = createDefaultTranslate(locale === 'vi' ? viHostMessages : {});
  return {
    i18n: { locale, t },
    ui: defaultUiKit,
    blockMeta: sharedBlockMeta,
    permissions: options.permissions ?? {
      canEdit: true,
      canPublish: true,
      canRestore: true,
    },
    draft: options.draft,
    recoveryStorage: options.recoveryStorage ?? {
      getItem: (key) => localStorage.getItem(key),
      setItem: (key, value) => localStorage.setItem(key, value),
      removeItem: (key) => localStorage.removeItem(key),
    },
    listVersions: options.listVersions,
    bootstrapDraft: options.bootstrapDraft,
  };
}