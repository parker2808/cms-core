'use client';

import {
  commitTreeHistory, createTreeHistory, readTree, type TreeDocument, type TreeHistory, type TreeNode,
  undoTreeHistory, validateTreeForPublish,
} from '@parker2808/cms-core/tree';
import { useCallback, useEffect, useState } from 'react';

import { Chrome } from '@/components/Chrome';
import { hostBlocks, initialTree } from '@/lib/blocks';
import { cms } from '@/lib/client';
import { copy, type Locale } from '@/lib/copy';

type PageDraft = { draftTree: TreeDocument | null; draftTreeRevision: string };
function validDraft(value: unknown): value is PageDraft {
  if (!value || typeof value !== 'object') return false;
  const record = value as Record<string, unknown>;
  return typeof record.draftTreeRevision === 'string' && /^\d+$/.test(record.draftTreeRevision) &&
    (record.draftTree === null || readTree(record.draftTree, hostBlocks).ok);
}

type SavedDraft = { mode: 'tree'; revision: string; tree: TreeDocument };
function validSavedDraft(value: unknown): value is SavedDraft {
  if (!value || typeof value !== 'object') return false;
  const record = value as Record<string, unknown>;
  return record.mode === 'tree' && typeof record.revision === 'string' && /^\d+$/.test(record.revision) &&
    readTree(record.tree, hostBlocks).ok;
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

export function Builder({ locale, pageKey }: { locale: Locale; pageKey: string }) {
  const text = copy[locale];
  const [history, setHistory] = useState<TreeHistory | null>(null);
  const [revision, setRevision] = useState('0');
  const [selected, setSelected] = useState('heading');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [dirty, setDirty] = useState(false);
  const load = useCallback(async () => {
    const response = await cms(`admin/pages/${pageKey}`);
    if (response.status === 401) { window.location.assign(`/${locale}/login`); return; }
    if (!response.ok) throw new Error('Unavailable');
    const data: unknown = await response.json();
    if (!validDraft(data)) throw new Error('Invalid draft');
    setHistory(createTreeHistory(data.draftTree ?? initialTree()));
    setRevision(data.draftTreeRevision);
    setDirty(false);
  }, [locale, pageKey]);
  useEffect(() => { void load().catch(() => setMessage(text.unavailable)); }, [load, text.unavailable]);
  const blocks = history ? components(history.document.root) : [];
  const selectedBlock = blocks.find(block => block.id === selected);

  function edit(value: string) {
    if (!history || !selectedBlock) return;
    const result = commitTreeHistory(history, { kind: 'property', nodeId: selected, breakpoint: 'base', key: 'text', value }, { selectedId: selected, at: Date.now(), typing: true }, hostBlocks);
    if (!result.ok) { setMessage(result.code); return; }
    setHistory(result.value);
    setDirty(true);
    setMessage('');
  }
  function add(type: 'heading' | 'paragraph') {
    if (!history) return;
    const section = history.document.root.sections[0];
    if (!section) return;
    const id = `block-${crypto.randomUUID()}`;
    const node: Extract<TreeNode, { type: 'component' }> = { id, type: 'component', componentType: type, responsive: { base: { text: '' } } };
    const result = commitTreeHistory(history, { kind: 'insert', parentId: section.id, slot: 'content', index: section.content.length, node }, { selectedId: id, at: Date.now() }, hostBlocks);
    if (!result.ok) { setMessage(result.code); return; }
    setHistory(result.value); setSelected(id); setDirty(true);
  }
  async function save() {
    if (!history || busy) return;
    setBusy(true);
    try {
      const response = await cms(`admin/pages/${pageKey}/draft`, { method: 'PUT', headers: { 'if-match': revision },
        body: JSON.stringify({ tree: history.document, expectedRevision: revision }) });
      if (response.status === 409 || response.status === 412) { setMessage(text.conflict); return; }
      if (!response.ok) throw new Error('Save failed');
      const data: unknown = await response.json();
      if (!validSavedDraft(data)) throw new Error('Invalid save response');
      setHistory(createTreeHistory(data.tree)); setRevision(data.revision); setDirty(false); setMessage(text.saved);
    } catch { setMessage(text.unavailable); } finally { setBusy(false); }
  }
  async function publish() {
    if (!history || dirty || busy) return;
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
    <div className="toolbar"><button type="button" onClick={() => add('paragraph')} disabled={!history}>{text.add} {text.paragraph}</button>
      <button type="button" onClick={() => { if (history) { setHistory(undoTreeHistory(history)); setDirty(true); } }} disabled={!history?.past.length}>{locale === 'vi' ? 'Hoàn tác' : 'Undo'}</button>
      <button type="button" onClick={() => void load()}>{text.reload}</button>
      <button type="button" onClick={() => void save()} disabled={!dirty || busy}>{text.save}</button>
      <button type="button" onClick={() => void publish()} disabled={dirty || busy || !history}>{text.publish}</button></div>
    <p role="status" aria-live="polite">{message}</p>
    <div className="builder"><section aria-label={text.preview}><h2>{text.preview}</h2>
      <div className="canvas">{blocks.map(block => <button className="canvas-block" type="button" key={block.id} aria-pressed={selected === block.id} onClick={() => setSelected(block.id)}>
        {block.componentType === 'heading' ? <strong>{String(block.responsive.base.text ?? '')}</strong> : <span>{String(block.responsive.base.text ?? '')}</span>}
      </button>)}</div></section><aside aria-label={text.properties}><h2>{text.properties}</h2>
      {selectedBlock && <label htmlFor="block-text">{text.selected}: {selectedBlock.componentType === 'heading' ? text.title : text.content}
        <textarea id="block-text" value={String(selectedBlock.responsive.base.text ?? '')} onChange={event => edit(event.target.value)} /></label>}
    </aside></div></Chrome>;
}
