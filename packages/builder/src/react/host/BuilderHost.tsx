'use client';

import { useMemo } from 'react';

import { BuilderProvider } from '../context/builder-context';
import type { BuilderHostInputPorts, BuilderHostPorts } from '../ports';
import { PropertiesPanel } from '../PropertiesPanel';
import { BuilderShell } from '../shell/BuilderShell';
import { ShellChromeProvider } from '../shell/shell-chrome-context';
import { BuilderShellHostProvider } from '../shell/shell-host-context';
import { BuilderVersionActions } from './BuilderVersionActions';
import { useBuilderHostSession } from './use-builder-host-session';

export type BuilderHostProps = {
  pageKey: string;
  userId: number;
  ports: BuilderHostInputPorts;
  /** Skip remote load and autosave (default when `pageKey` is `home`). */
  localStudy?: boolean;
};

export function BuilderHost({ pageKey, userId, ports: inputPorts, localStudy }: BuilderHostProps) {
  const study = localStudy ?? pageKey === 'home';
  const { i18n } = inputPorts;
  const session = useBuilderHostSession({
    pageKey,
    userId,
    inputPorts,
    localStudy: study,
    t: i18n.t,
  });

  const ports: BuilderHostPorts = useMemo(
    () => ({ ...inputPorts, transport: session.transport }),
    [inputPorts, session.transport],
  );

  const { Button } = inputPorts.ui;

  if (session.mode === 'loading') {
    return (
      <div className="cms-builder-host-loading" role="status">
        {i18n.t('host.loading')}
      </div>
    );
  }

  return (
    <div className="cms-builder-host">
      <BuilderProvider
        state={session.state}
        actions={{ onEdit: session.onEdit, onEndTyping: session.onEndTyping }}
        meta={{ pageKey, propertyDrafts: session.propertyDrafts }}
        ports={ports}
      >
        <BuilderShellHostProvider
          value={{
            onDispatch: session.onDispatch,
            renderProperties: () => <PropertiesPanel />,
            status: session.versionMessage ?? session.shownStatus,
            versionPending: session.versionPending || session.versionBlocked,
            versionControls:
              !study ? (
                <BuilderVersionActions
                  pageKey={pageKey}
                  canPublish={session.canPublishVersion}
                  canRestore={session.canRestoreVersion}
                  pending={session.versionPending}
                  restoreError={session.versionMessage}
                  onPublish={() => session.changeVersion('publish')}
                  onRestore={(version) => session.changeVersion('restore', version)}
                />
              ) : undefined,
            historyControls: (
              <div className="cms-builder-host-actions">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => session.travel('undo')}
                  disabled={!session.historySize.past}
                  aria-label={i18n.t('host.undo')}
                >
                  {i18n.t('host.undo')}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => session.travel('redo')}
                  disabled={!session.historySize.future}
                  aria-label={i18n.t('host.redo')}
                >
                  {i18n.t('host.redo')}
                </Button>
                {session.mode === 'legacy' && (
                  <Button type="button" onClick={() => void session.activate()}>
                    {i18n.t('host.activate')}
                  </Button>
                )}
                {session.mode === 'active' &&
                  ['review', 'conflict', 'invalid', 'legacy'].includes(session.status) && (
                    <>
                      <Button type="button" variant="outline" onClick={() => void session.retry()}>
                        {i18n.t('host.retry')}
                      </Button>
                      <Button type="button" variant="outline" onClick={() => void session.review()}>
                        {i18n.t('host.reviewChanges')}
                      </Button>
                    </>
                  )}
              </div>
            ),
          }}
        >
          <ShellChromeProvider value={{ brandPreview: false }}>
            <BuilderShell.Root />
          </ShellChromeProvider>
        </BuilderShellHostProvider>
      </BuilderProvider>
      {session.recovery && (
        <div
          role="region"
          aria-label={i18n.t('host.restoreLocal')}
          className="cms-builder-host-recovery"
        >
          <p>{i18n.t('host.dirty')}</p>
          <Button type="button" onClick={() => session.applyRecovery(session.recovery!)}>
            {i18n.t('host.restoreLocal')}
          </Button>
          <Button type="button" variant="outline" onClick={session.dismissRecovery}>
            {i18n.t('host.dismissRecovery')}
          </Button>
        </div>
      )}
      {session.recoveryFailed && session.status !== 'saved' && (
        <div role="alert" className="cms-builder-host-recovery">
          <p>{i18n.t('host.recoveryFailed')}</p>
          <Button type="button" onClick={session.exportLocal}>
            {i18n.t('host.export')}
          </Button>
        </div>
      )}
      {session.reviewOpen && (
        <div
          role="region"
          aria-label={i18n.t('host.reviewChanges')}
          className="cms-builder-host-recovery"
        >
          <p>{session.shownStatus}</p>
          <Button type="button" variant="outline" onClick={session.closeReview}>
            {i18n.t('host.keepLocal')}
          </Button>
          <Button type="button" onClick={session.exportLocal}>
            {i18n.t('host.export')}
          </Button>
          <Button
            type="button"
            variant="outline"
            disabled={!session.remoteAvailable}
            onClick={session.reload}
          >
            {i18n.t('host.reload')}
          </Button>
          <Button type="button" variant="outline" onClick={() => void session.retry()}>
            {i18n.t('host.retry')}
          </Button>
        </div>
      )}
    </div>
  );
}