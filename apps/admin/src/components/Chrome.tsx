'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';

import { cms } from '@/lib/client';
import { copy, type Locale } from '@/lib/copy';

export function Chrome({ locale, children }: { locale: Locale; children: React.ReactNode }) {
  const [dark, setDark] = useState(false);
  const text = copy[locale];
  useEffect(() => { setDark(localStorage.getItem('cms-theme') === 'dark'); }, []);
  useEffect(() => { document.documentElement.dataset.theme = dark ? 'dark' : 'light'; }, [dark]);
  return <><a className="skip" href="#main">{locale === 'vi' ? 'Đến nội dung' : 'Skip to content'}</a><header>
    <Link href={`/${locale}/pages`}>CMS · {text.pages}</Link><nav aria-label="Navigation">
      <button type="button" aria-label={text.theme} onClick={() => { setDark(!dark); localStorage.setItem('cms-theme', !dark ? 'dark' : 'light'); }}>{dark ? '☀' : '☾'}</button>
      <Link href={`/${locale === 'en' ? 'vi' : 'en'}/pages`}>{text.language}</Link>
      <button type="button" onClick={async () => { await cms('auth/logout', { method: 'POST' }); location.assign(`/${locale}/login`); }}>{text.logout}</button>
    </nav></header><main id="main">{children}</main></>;
}
