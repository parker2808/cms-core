'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';

import { Chrome } from '@/components/Chrome';
import { cms } from '@/lib/client';
import { copy, type Locale } from '@/lib/copy';

export function Pages({ locale }: { locale: Locale }) {
  const text = copy[locale]; const [pages, setPages] = useState<{ key: string }[]>([]); const [error, setError] = useState('');
  useEffect(() => { void cms('admin/pages').then(async response => {
    if (response.status === 401) { location.assign(`/${locale}/login`); return; }
    if (!response.ok) throw new Error('Unavailable');
    const result: unknown = await response.json();
    if (!Array.isArray(result) || !result.every(item => item && typeof item === 'object' && 'key' in item && typeof item.key === 'string')) throw new Error('Invalid pages');
    setPages(result as { key: string }[]);
  }).catch(() => setError(text.unavailable)); }, [locale, text.unavailable]);
  return <Chrome locale={locale}><h1>{text.pages}</h1><p role="alert">{error}</p>
    {!error && pages.length === 0 ? <p>{text.empty}</p> : <ul>{pages.map(page => <li key={page.key}><Link href={`/${locale}/pages/${page.key}`}>{page.key}</Link></li>)}</ul>}
  </Chrome>;
}
