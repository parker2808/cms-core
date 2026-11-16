'use client';

import {
  commitTreeHistory, createTreeHistory, type TreeDocument, type TreeHistory, type TreeNode,
  undoTreeHistory, validateTreeForPublish,
} from '@parker2808/cms-core/tree';
import { useCallback, useEffect, useRef, useState } from 'react';

import { Chrome } from '@/components/Chrome';
import { hostBlocks, validHostTree } from '@/lib/blocks';
import { cms } from '@/lib/client';
import { copy, type Locale } from '@/lib/copy';

type SeoTitles = { en: string; vi: string };
type PageDraft = { draftTree: TreeDocument | null; draftTreeRevision: string; seoTitleEn: string | null; seoTitleVi: string | null };
function validDraft(value: unknown): value is PageDraft {
  if (!value || typeof value !== 'object') return false;
  const record = value as Record<string, unknown>;
  return typeof record.draftTreeRevision === 'string' && /^\d+$/.test(record.draftTreeRevision) &&
    (record.seoTitleEn === null || typeof record.seoTitleEn === 'string') &&
    (record.seoTitleVi === null || typeof record.seoTitleVi === 'string') &&
    (record.draftTree === null || validHostTree(record.draftTree));
}

type SavedDraft = { mode: 'tree'; revision: string; tree: TreeDocument };
function validSavedDraft(value: unknown): value is SavedDraft {
  if (!value || typeof value !== 'object') return false;
  const record = value as Record<string, unknown>;
  return record.mode === 'tree' && typeof record.revision === 'string' && /^\d+$/.test(record.revision) &&
    validHostTree(record.tree);
}

function validPublish(value: unknown): value is { key: string; version: number; revision: string } {
  if (!value || typeof value !== 'object') return false;
  const record = value as Record<string, unknown>;
  return typeof record.key === 'string' && Number.isSafeInteger(record.version) &&
    typeof record.revision === 'string' && /^\d+$/.test(record.revision);
}

function components(root: TreeNode): Extract<TreeNode, { type: 'component' }>[] {
  const found: Extract<TreeNode, { type: 'component' }>[] = [];
  const visit = (node: TreeNode) => {
    if (node.type === 'component') found.push(node);
    if (node.type === 'page') node.sections.forEach(visit);
    if (node.type === 'section' || node.type === 'column') node.content.forEach(visit);
    if (node.type === 'row') node.columns.forEach(visit);
    if (node.type === 'grid') node.items.forEach(visit);
  };
  visit(root);
  return found;
}

type Component = Extract<TreeNode, { type: 'component' }>;
function editableProperty(block: Component): 'title' | 'body' | null {
  if (block.componentType === 'page-header') return 'title';
  if (block.componentType === 'prose') return 'body';
  return null;
}
function localizedText(value: unknown, locale: Locale, fallback = false): string {
  if (!value || typeof value !== 'object') return '';
  const record = value as Record<string, unknown>;
  return String(record[locale] || (fallback ? record.en : '') || '');
}
function blockLabel(block: Component, locale: Locale): string {
  const props = block.responsive.base;
  if (block.componentType === 'page-header') return localizedText(props.title, locale, true);
  if (block.componentType === 'prose') return localizedText(props.body, locale, true);
  if (block.componentType === 'hero' && props.primaryCta && typeof props.primaryCta === 'object')
    return localizedText((props.primaryCta as Record<string, unknown>).label, locale, true);
  return block.componentType;
}

export function Builder({ locale, pageKey }: { locale: Locale; pageKey: string }) {
  const text = copy[locale];
  const [history, setHistory] = useState<TreeHistory | null>(null);
  const [revision, setRevision] = useState('0');
  const [selected, setSelected] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [legacy, setLegacy] = useState(false);
  const [seo, setSeo] = useState<SeoTitles>({ en: '', vi: '' });
  const [savedSeo, setSavedSeo] = useState<SeoTitles>({ en: '', vi: '' });
  const treeGeneration = useRef(0);
  const seoDirty = seo.en !== savedSeo.en || seo.vi !== savedSeo.vi;
  const load = useCallback(async () => {
    setHistory(null);
    const response = await cms(`admin/pages/${pageKey}`);
    if (response.status === 401) { window.location.assign(`/${locale}/login`); return; }
    if (!response.ok) throw new Error('Unavailable');
    const data: unknown = await response.json();
    if (!validDraft(data)) throw new Error('Invalid draft');
    const titles = { en: data.seoTitleEn ?? '', vi: data.seoTitleVi ?? '' };
    setSeo(titles); setSavedSeo(titles);
    setLegacy(data.draftTree === null);
    setHistory(data.draftTree === null ? null : createTreeHistory(data.draftTree));
    if (data.draftTree) setSelected(components(data.draftTree.root)[0]?.id ?? '');
    setRevision(data.draftTreeRevision);
    setDirty(false);
    setMessage(data.draftTree === null ? text.legacy : '');
  }, [locale, pageKey, text.legacy]);
  useEffect(() => { void load().catch(() => setMessage(text.unavailable)); }, [load, text.unavailable]);
  const blocks = history ? components(history.document.root) : [];
  const selectedBlock = blocks.find(block => block.id === selected);
  const selectedProperty = selectedBlock ? editableProperty(selectedBlock) : null;

  function edit(value: string, language: Locale) {
    if (!history || !selectedBlock || !selectedProperty || busy) return;
    const previous = selectedBlock.responsive.base[selectedProperty];
    if (!previous || typeof previous !== 'object') return;
    const next = { ...previous, [language]: value };
    const result = commitTreeHistory(history, { kind: 'property', nodeId: selected, breakpoint: 'base', key: selectedProperty, value: next }, { selectedId: selected, at: Date.now(), typing: true }, hostBlocks);
    if (!result.ok) { setMessage(result.code); return; }
    setHistory(result.value);
    treeGeneration.current += 1;
    setDirty(true);
    setMessage('');
  }
  function addProse() {
    if (!history || busy) return;
    const section = history.document.root.sections[0];
    if (!section) return;
    const id = `block-${crypto.randomUUID()}`;
    const node: Component = { id, type: 'component', componentType: 'prose', responsive: { base: { body: { en: 'New paragraph', vi: '' } } } };
    const result = commitTreeHistory(history, { kind: 'insert', parentId: section.id, slot: 'content', index: section.content.length, node }, { selectedId: id, at: Date.now() }, hostBlocks);
    if (!result.ok) { setMessage(result.code); return; }
    setHistory(result.value); setSelected(id); setDirty(true);
    treeGeneration.current += 1;
  }
  async function save() {
    if (!history || busy) return;
    const generation = treeGeneration.current;
    setBusy(true);
    try {
      const response = await cms(`admin/pages/${pageKey}/draft`, { method: 'PUT', headers: { 'if-match': revision },
        body: JSON.stringify({ tree: history.document, expectedRevision: revision }) });
      if (response.status === 409 || response.status === 412) { setMessage(text.conflict); return; }
      if (!response.ok) throw new Error('Save failed');
      const data: unknown = await response.json();
      if (!validSavedDraft(data)) throw new Error('Invalid save response');
      setRevision(data.revision);
      if (treeGeneration.current === generation) {
        setHistory(createTreeHistory(data.tree)); setDirty(false); setMessage(text.saved);
      } else {
        setDirty(true); setMessage(text.moreChanges);
      }
    } catch { setMessage(text.unavailable); } finally { setBusy(false); }
  }
  async function saveSeo() {
    if (!history || !seoDirty || busy) return;
    const submitted = { en: seo.en.trim(), vi: seo.vi.trim() };
    setBusy(true);
    try {
      const response = await cms(`admin/pages/${pageKey}`, { method: 'PATCH',
        body: JSON.stringify({ expectedRevision: revision, seoTitleEn: submitted.en || null, seoTitleVi: submitted.vi || null }) });
      if (response.status === 409 || response.status === 412) { setMessage(text.conflict); return; }
      if (!response.ok) throw new Error('SEO save failed');
      const data: unknown = await response.json();
      if (!validDraft(data) || data.draftTree === null) throw new Error('Invalid SEO response');
      setRevision(data.draftTreeRevision);
      setSavedSeo({ en: data.seoTitleEn ?? '', vi: data.seoTitleVi ?? '' });
      setMessage(text.savedSeo);
    } catch { setMessage(text.unavailable); } finally { setBusy(false); }
  }
  async function publish() {
    if (!history || dirty || busy) return;
    if (seoDirty || !seo.en.trim() || !seo.vi.trim()) { setMessage(text.seoRequired); return; }
    if (!validHostTree(history.document)) { setMessage(text.required); return; }
    const valid = validateTreeForPublish(history.document, hostBlocks);
    if (!valid.ok) { setMessage(text.required); return; }
    setBusy(true);
    try {
      const response = await cms(`admin/pages/${pageKey}/publish`, { method: 'POST', headers: { 'if-match': revision }, body: JSON.stringify({ expectedRevision: revision }) });
      if (response.status === 409 || response.status === 412) { setMessage(text.conflict); return; }
      if (!response.ok) throw new Error('Publish failed');
      const data: unknown = await response.json();
      if (!validPublish(data) || data.key !== pageKey) throw new Error('Invalid publish response');
      setRevision(data.revision); setMessage(text.published);
    } catch { setMessage(text.unavailable); } finally { setBusy(false); }
  }
  return <Chrome locale={locale}><h1>{text.editor}: {pageKey}</h1><p>{text.version}: {revision} {dirty ? '· *' : ''}</p>
    {legacy && <p role="alert">{text.legacy}</p>}
    <div className="toolbar"><button type="button" onClick={addProse} disabled={!history || busy}>{text.add} {text.prose}</button>
      <button type="button" onClick={() => { if (history && !busy) { setHistory(undoTreeHistory(history)); treeGeneration.current += 1; setDirty(true); } }} disabled={!history?.past.length || busy}>{locale === 'vi' ? 'Hoàn tác' : 'Undo'}</button>
      <button type="button" onClick={() => void load()} disabled={busy}>{text.reload}</button>
      <button type="button" onClick={() => void save()} disabled={!dirty || busy}>{text.save}</button>
      <button type="button" onClick={() => void publish()} disabled={dirty || busy || !history}>{text.publish}</button></div>
    <p role="status" aria-live="polite">{message}</p>
    {history && <section aria-label={text.seo}><h2>{text.seo}</h2>
      <label htmlFor="seo-en">{text.seoEn}<input id="seo-en" value={seo.en} disabled={busy} onChange={event => setSeo(current => ({ ...current, en: event.target.value }))} /></label>
      <label htmlFor="seo-vi">{text.seoVi}<input id="seo-vi" value={seo.vi} disabled={busy} onChange={event => setSeo(current => ({ ...current, vi: event.target.value }))} /></label>
      <button type="button" onClick={() => void saveSeo()} disabled={!seoDirty || busy}>{text.saveSeo}</button>
    </section>}
    <div className="builder"><section aria-label={text.preview}><h2>{text.preview}</h2>
      <div className="canvas">{blocks.map(block => <button className="canvas-block" type="button" key={block.id} disabled={busy} aria-pressed={selected === block.id} onClick={() => setSelected(block.id)}>
        {block.componentType === 'page-header' || block.componentType === 'hero' ? <strong>{blockLabel(block, locale)}</strong> : <span>{blockLabel(block, locale)}</span>}
      </button>)}</div></section><aside aria-label={text.properties}><h2>{text.properties}</h2>
      {selectedBlock && selectedProperty && <>
        <label htmlFor="block-text">{text.selected}: {selectedProperty === 'title' ? text.title : text.content}
          <textarea id="block-text" disabled={busy} value={localizedText(selectedBlock.responsive.base[selectedProperty], 'en')} onChange={event => edit(event.target.value, 'en')} /></label>
        <label htmlFor="block-text-vi">{selectedProperty === 'title' ? text.titleVi : text.contentVi}
          <textarea id="block-text-vi" disabled={busy} value={localizedText(selectedBlock.responsive.base[selectedProperty], 'vi')} onChange={event => edit(event.target.value, 'vi')} /></label>
      </>}
      {selectedBlock && !selectedProperty && <p>{text.heroReadOnly}</p>}
    </aside></div></Chrome>;
}
