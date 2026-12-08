'use client';

import type { BuilderState } from '@parker2808/cms-builder/core';
import { findNode } from '@parker2808/cms-builder/core';
import {
  candidateProperty,
  initialValue,
  optionalGroups,
  propertyFields,
  propertyJson,
  propertyLabel,
  propertySchema,
  schemaAt,
  setAt,
  valueAt,
} from '@parker2808/cms-builder/core';
import type { SchemaField } from '@parker2808/cms-core/react';
import {
  type Breakpoint,
  resolveResponsive,
  type TreeNode,
  type TreeOperation,
} from '@parker2808/cms-core/tree';
import { useEffect, useState } from 'react';

import {
  type PropertyDraft,
  useBuilderActions,
  useBuilderBlockMeta,
  useBuilderI18n,
  useBuilderMeta,
  useBuilderPermissions,
  useBuilderState,
  useBuilderUi,
} from './context/builder-context';
import type { BuilderMessageKey } from './ports';

export type { PropertyDraft };

function Fields({
  node,
  breakpoint,
  onEdit,
  onEndTyping,
  drafts,
  draftKey,
  disabled,
}: {
  node: TreeNode;
  breakpoint: Breakpoint;
  onEdit: (operation: TreeOperation, typing?: boolean) => string | undefined;
  onEndTyping?: () => void;
  drafts: Map<string, PropertyDraft>;
  draftKey: string;
  disabled: boolean;
}) {
  const { t, locale } = useBuilderI18n();
  const blockMeta = useBuilderBlockMeta();
  const {
    Button,
    Input,
    Textarea,
    Select,
    SelectTrigger,
    SelectValue,
    SelectContent,
    SelectItem,
    Switch,
  } = useBuilderUi();

  const schema = propertySchema(node, blockMeta.registry);
  const isHost = node.type === 'component' && blockMeta.isHostComponent(node.componentType);
  const descriptors = schema
    ? propertyFields(
        schema,
        locale,
        isHost
          ? (key) => blockMeta.hostFieldLabel(key) ?? key
          : undefined,
      )
    : [];
  const json = schema && propertyJson(schema);
  const effective =
    breakpoint === 'base' ? node.responsive.base : resolveResponsive(node.responsive, breakpoint);
  const [pending, setPending] = useState<Record<string, unknown>>(
    () => drafts.get(draftKey)?.pending ?? {},
  );
  const [inputs, setInputs] = useState<Record<string, string>>(
    () => drafts.get(draftKey)?.inputs ?? {},
  );
  const [errors, setErrors] = useState<Record<string, boolean>>(
    () => drafts.get(draftKey)?.errors ?? {},
  );

  useEffect(() => {
    drafts.set(draftKey, { pending, inputs, errors });
  }, [drafts, draftKey, pending, inputs, errors]);

  function spacingLabel(option: string): string {
    const key = `spacing.${option}` as BuilderMessageKey;
    return option === 'sm' || option === 'md' || option === 'lg' ? t(key) : option;
  }

  function choiceLabel(option: string): string {
    const choices = ['latest', 'featured', 'manual', 'default', 'compact'] as const;
    if ((choices as readonly string[]).includes(option)) {
      return t(`choice.${option}` as BuilderMessageKey);
    }
    return option;
  }

  function edit(path: string, next: unknown, typing: boolean, leaf?: string, raw?: string) {
    if (disabled) return;
    const key = path.split('.')[0]!;
    const candidate = candidateProperty(node, breakpoint, path, next, pending[key]);
    if (leaf && raw !== undefined) setInputs((previous) => ({ ...previous, [leaf]: raw }));
    const parsed = schema!.safeParse({ ...effective, [key]: candidate.value });
    if (!parsed.success) {
      setPending((previous) => ({ ...previous, [key]: candidate.value }));
      setErrors((previous) => ({ ...previous, [leaf ?? path]: true }));
      return;
    }
    const failure = onEdit(
      {
        kind: 'property',
        nodeId: node.id,
        breakpoint,
        key,
        value: candidate.value as Extract<TreeOperation, { kind: 'property' }>['value'],
      },
      typing,
    );
    setPending((previous) => {
      const updated = { ...previous };
      if (failure) updated[key] = candidate.value;
      else delete updated[key];
      return updated;
    });
    setErrors((previous) => ({
      ...Object.fromEntries(
        Object.entries(previous).filter(
          ([entry]) => entry !== path && !entry.startsWith(`${path}.`),
        ),
      ),
      [leaf ?? path]: !!failure,
    }));
    if (!failure)
      setInputs((previous) =>
        Object.fromEntries(
          Object.entries(previous).filter(
            ([entry]) => entry !== path && !entry.startsWith(`${path}.`),
          ),
        ),
      );
  }

  function addGroup(path: string) {
    const key = path.split('.')[0]!;
    const initial = initialValue(schemaAt(json!, path)!);
    const value =
      path === key ? initial : setAt({ [key]: pending[key] ?? effective[key] }, path, initial);
    if (schema!.safeParse({ ...effective, [key]: value }).success) edit(path, initial, false);
    else setPending((previous) => ({ ...previous, [key]: value }));
  }

  function renderField(field: SchemaField) {
    const path = field.path;
    const key = path.split('.')[0]!;
    const current = {
      ...effective,
      ...(Object.hasOwn(pending, key) ? { [key]: pending[key] } : {}),
    };
    const missing = optionalGroups(json!, path).find(
      (group) => valueAt(current, group) === undefined,
    );
    if (missing)
      return {
        group: missing,
        element: (
          <Button
            key={missing}
            type="button"
            variant="outline"
            className="cms-builder-control"
            disabled={disabled}
            onClick={() => addGroup(missing)}
          >
            {isHost && missing === 'heading'
              ? t('properties.addHeading')
              : `${t('properties.add')} · ${propertyLabel(missing, locale)}`}
          </Button>
        ),
      };
    const overridden =
      breakpoint !== 'base' && Object.hasOwn(node.responsive[breakpoint] ?? {}, key);
    const value = valueAt(current, path);
    const localized = ['localized-text', 'localized-textarea', 'markdown'].includes(field.kind);
    const languages: ('en' | 'vi' | undefined)[] = localized ? ['en', 'vi'] : [undefined];
    const controls = languages.map((language) => {
      const leaf = language ? `${path}.${language}` : path;
      const languageLabel =
        language === 'en' ? t('properties.english') : t('properties.vietnamese');
      const label = language
        ? isHost
          ? path.startsWith('heading.')
            ? `${t('properties.sectionHeading')} · ${field.label} · ${languageLabel}`
            : `${field.label} (${language.toUpperCase()})`
          : `${field.label} · ${languageLabel}`
        : field.label;
      const id = `builder-field-${node.id}-${breakpoint}-${leaf}`;
      const content = language ? valueAt(current, leaf) : value;
      const input =
        inputs[leaf] ?? (Array.isArray(content) ? content.join(', ') : String(content ?? ''));
      const hasError = errors[leaf];
      function change(next: unknown, typing = false, raw?: string) {
        if (language) {
          const pair = value && typeof value === 'object' ? value : { en: '', vi: '' };
          edit(path, { ...(pair as Record<string, unknown>), [language]: next }, typing, leaf, raw);
        } else edit(path, next, typing, leaf, raw);
      }
      return (
        <div className="cms-builder-field" key={leaf}>
          <div className="cms-builder-field-head">
            <label htmlFor={id}>{label}</label>
            {breakpoint !== 'base' && (
              <span className="cms-builder-source">
                {overridden ? t('properties.override') : t('properties.inherited')}
              </span>
            )}
          </div>
          {field.kind === 'select' ? (
            <Select
              value={String(content ?? '')}
              disabled={disabled}
              onValueChange={(next) => change(next)}
            >
              <SelectTrigger id={id} aria-label={label} className="cms-builder-control" disabled={disabled}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {field.enum?.map((option) => (
                  <SelectItem key={option} value={option}>
                    {key === 'size' ? spacingLabel(option) : choiceLabel(option)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : field.kind === 'switch' ? (
            <Switch
              id={id}
              checked={Boolean(content)}
              disabled={disabled}
              onCheckedChange={(next) => change(next)}
              className="cms-builder-switch"
            />
          ) : field.kind === 'textarea' ||
            field.kind === 'markdown' ||
            field.kind === 'localized-textarea' ||
            (field.kind === 'text' && path === 'text') ? (
            <Textarea
              id={id}
              value={input}
              disabled={disabled}
              onChange={(event) => change(event.target.value, true, event.target.value)}
              onBlur={onEndTyping}
              aria-invalid={!!hasError}
              aria-describedby={hasError ? `${id}-error` : undefined}
              className="cms-builder-control"
            />
          ) : (
            <Input
              id={id}
              type={field.kind === 'number' ? 'number' : 'text'}
              min={field.min}
              max={field.max}
              value={input}
              disabled={disabled}
              onBlur={onEndTyping}
              onChange={(event) => {
                const raw = event.target.value;
                if (field.kind === 'array')
                  change(
                    raw.trim()
                      ? raw.split(',').map((part) => {
                          const token = part.trim();
                          return /^(0|[1-9]\d*)$/.test(token) ? Number(token) : NaN;
                        })
                      : [],
                    true,
                    raw,
                  );
                else if (field.kind === 'number')
                  change(
                    raw === '' && schemaAt(json!, path)?.anyOf?.some((item) => item.type === 'null')
                      ? null
                      : Number(raw),
                    true,
                    raw,
                  );
                else change(raw, true, raw);
              }}
              aria-invalid={!!hasError}
              aria-describedby={hasError ? `${id}-error` : undefined}
              placeholder={field.kind === 'array' ? t('properties.ids') : undefined}
              className="cms-builder-control"
            />
          )}
          {hasError && (
            <p className="cms-builder-error" id={`${id}-error`} role="alert">
              {t('properties.invalid')}
            </p>
          )}
        </div>
      );
    });
    return {
      group: undefined,
      element: (
        <div key={path} className="cms-builder-group">
          {controls}
          {overridden && (
            <Button
              type="button"
              variant="ghost"
              className="cms-builder-clear"
              disabled={disabled}
              onClick={() => {
                const failure = onEdit({
                  kind: 'clear-override',
                  nodeId: node.id,
                  breakpoint,
                  key,
                });
                if (failure) {
                  setErrors((previous) => ({ ...previous, [path]: true }));
                  return;
                }
                setPending((previous) => {
                  const updated = { ...previous };
                  delete updated[key];
                  return updated;
                });
                setInputs((previous) =>
                  Object.fromEntries(
                    Object.entries(previous).filter(
                      ([entry]) => entry !== key && !entry.startsWith(`${key}.`),
                    ),
                  ),
                );
                setErrors((previous) =>
                  Object.fromEntries(
                    Object.entries(previous).filter(
                      ([entry]) => entry !== key && !entry.startsWith(`${key}.`),
                    ),
                  ),
                );
              }}
            >
              {t('properties.clear')} · {field.label}
            </Button>
          )}
        </div>
      ),
    };
  }

  const seen = new Set<string>();
  return (
    <>
      {!descriptors.length && <p className="cms-builder-helper">{t('properties.unavailable')}</p>}
      {descriptors.map((field) => {
        const result = renderField(field);
        if (result.group) {
          if (seen.has(result.group)) return null;
          seen.add(result.group);
        }
        return result.element;
      })}
    </>
  );
}

export type PropertiesPanelProps = {
  state?: BuilderState;
};

export function PropertiesPanel({ state: stateOverride }: PropertiesPanelProps = {}) {
  const contextState = useBuilderState();
  const state = stateOverride ?? contextState;
  const { onEdit, onEndTyping } = useBuilderActions();
  const { pageKey = '', propertyDrafts } = useBuilderMeta();
  const { t, locale } = useBuilderI18n();
  const blockMeta = useBuilderBlockMeta();
  const { canEdit } = useBuilderPermissions();
  const { Button } = useBuilderUi();
  const [breakpoint, setBreakpoint] = useState<Breakpoint>('base');
  const [localDrafts] = useState(() => new Map<string, PropertyDraft>());
  const drafts = propertyDrafts ?? localDrafts;
  const node = findNode(state.document, state.selectedId);
  return (
    <div className="cms-builder-panel cms-builder-root" aria-label={t('properties.title')}>
      <div className="cms-builder-breakpoints" role="group" aria-label={t('properties.breakpoints')}>
        {(['base', 'mobile', 'tablet', 'desktop'] as const).map((size) => (
          <Button
            key={size}
            type="button"
            variant={breakpoint === size ? 'default' : 'outline'}
            aria-pressed={breakpoint === size}
            className="cms-builder-breakpoint"
            onClick={() => setBreakpoint(size)}
          >
            {t(`properties.${size}` as BuilderMessageKey)}
          </Button>
        ))}
      </div>
      <p className="cms-builder-heading">
        {node
          ? node.type === 'component'
            ? (blockMeta.componentLabel(node.componentType) ??
              propertyLabel(node.componentType, locale))
            : propertyLabel(node.type, locale)
          : t('properties.empty')}
      </p>
      {node ? (
        <Fields
          key={`${node.id}-${breakpoint}`}
          node={node}
          breakpoint={breakpoint}
          onEdit={onEdit}
          onEndTyping={onEndTyping}
          drafts={drafts}
          draftKey={`${pageKey}:${node.id}:${breakpoint}`}
          disabled={!canEdit}
        />
      ) : (
        <p className="cms-builder-helper">{t('properties.empty')}</p>
      )}
    </div>
  );
}