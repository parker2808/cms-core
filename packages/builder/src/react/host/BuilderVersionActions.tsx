'use client';

import { useEffect, useRef, useState } from 'react';

import {
  useBuilderI18n,
  useBuilderPermissions,
  useBuilderPorts,
  useBuilderUi,
} from '../context/builder-context';

export function BuilderVersionActions({
  pageKey,
  canPublish,
  canRestore,
  pending,
  restoreError,
  onPublish,
  onRestore,
}: {
  pageKey: string;
  canPublish: boolean;
  canRestore: boolean;
  pending: boolean;
  restoreError: string | null;
  onPublish: () => Promise<boolean>;
  onRestore: (version: number) => Promise<boolean>;
}) {
  const { locale, t } = useBuilderI18n();
  const { canPublish: showPublish, canRestore: showRestore } = useBuilderPermissions();
  const { listVersions } = useBuilderPorts();
  const {
    Button,
    Sheet,
    SheetTrigger,
    SheetContent,
    SheetTitle,
    AlertDialog,
    AlertDialogContent,
    AlertDialogHeader,
    AlertDialogTitle,
    AlertDialogDescription,
    AlertDialogFooter,
  } = useBuilderUi();

  const [open, setOpen] = useState(false);
  const [restoreVersion, setRestoreVersion] = useState<number | null>(null);
  const [restoreFailed, setRestoreFailed] = useState(false);
  const [versions, setVersions] = useState<
    Awaited<ReturnType<NonNullable<typeof listVersions>>>
  >([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const historyRef = useRef<HTMLButtonElement>(null);
  const restoreTriggerRef = useRef<HTMLButtonElement | null>(null);
  const listVersionsRef = useRef(listVersions);
  listVersionsRef.current = listVersions;

  useEffect(() => {
    if (restoreFailed && !pending) cancelRef.current?.focus();
  }, [restoreFailed, pending]);

  useEffect(() => {
    if (!open) return;
    const fetchVersions = listVersionsRef.current;
    if (!fetchVersions) {
      setError(true);
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    fetchVersions(pageKey)
      .then((rows) => {
        if (!cancelled) {
          setVersions(rows);
          setError(false);
        }
      })
      .catch(() => {
        if (!cancelled) setError(true);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, pageKey, refresh]);

  return (
    <>
      {showPublish && (
        <Button
          type="button"
          disabled={!canPublish || pending}
          onClick={() => {
            void onPublish().then((success) => {
              if (success) setRefresh((value) => value + 1);
            });
          }}
        >
          {pending ? t('versions.pending') : t('versions.publish')}
        </Button>
      )}
      <Sheet
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (next) setLoading(true);
        }}
      >
        <SheetTrigger asChild>
          <Button ref={historyRef} type="button" variant="outline">
            {t('versions.history')}
          </Button>
        </SheetTrigger>
        <SheetContent aria-label={t('versions.history')}>
          <SheetTitle>{t('versions.history')}</SheetTitle>
          {loading && <p role="status">{t('versions.loading')}</p>}
          {error && !loading && (
            <div role="alert">
              {t('versions.failed')}{' '}
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  setLoading(true);
                  setRefresh((value) => value + 1);
                }}
              >
                {t('versions.retry')}
              </Button>
            </div>
          )}
          {!loading && !error && !versions.length && <p>{t('versions.empty')}</p>}
          {!loading && !error && (
            <ul className="cms-builder-version-list">
              {versions.map((row) => (
                <li key={row.version} className="cms-builder-version-item">
                  <strong>
                    {t('versions.version')} {row.version}
                  </strong>
                  <p className="cms-builder-version-meta">
                    {row.label ?? new Date(row.publishedAt).toLocaleString(locale)}
                  </p>
                  {showRestore && (
                    <Button
                      type="button"
                      variant="outline"
                      className="cms-builder-version-restore"
                      disabled={!canRestore || pending}
                      onClick={(event) => {
                        restoreTriggerRef.current = event.currentTarget;
                        setRestoreFailed(false);
                        setRestoreVersion(row.version);
                      }}
                    >
                      {t('versions.restore')} {row.version}
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </SheetContent>
      </Sheet>
      <AlertDialog
        open={restoreVersion !== null}
        onOpenChange={(next) => {
          if (!next && !pending) {
            setRestoreVersion(null);
            setRestoreFailed(false);
          }
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('versions.confirm')}</AlertDialogTitle>
            <AlertDialogDescription>{t('versions.warning')}</AlertDialogDescription>
          </AlertDialogHeader>
          {restoreFailed && (
            <p role="alert" aria-live="assertive">
              {restoreError ?? t('versions.restoreFailed')}
            </p>
          )}
          <AlertDialogFooter>
            <Button
              ref={cancelRef}
              type="button"
              variant="outline"
              disabled={pending}
              onClick={() => {
                if (!pending) {
                  setRestoreVersion(null);
                  setRestoreFailed(false);
                  restoreTriggerRef.current?.focus();
                }
              }}
            >
              {t('versions.cancel')}
            </Button>
            <Button
              type="button"
              disabled={!canRestore || pending}
              onClick={() => {
                if (restoreVersion === null) return;
                void onRestore(restoreVersion).then((success) => {
                  if (success) {
                    setRestoreVersion(null);
                    setOpen(false);
                    historyRef.current?.focus();
                  } else setRestoreFailed(true);
                });
              }}
            >
              {t('versions.restore')}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}