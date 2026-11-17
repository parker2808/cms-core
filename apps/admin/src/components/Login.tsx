'use client';

import Link from 'next/link';
import { type FormEvent, useEffect, useState } from 'react';

import { cms } from '@/lib/client';
import { copy, type Locale } from '@/lib/copy';

export function Login({ locale }: { locale: Locale }) {
  const text = copy[locale]; const [error, setError] = useState(''); const [dark, setDark] = useState(false);
  useEffect(() => { setDark(localStorage.getItem('cms-theme') === 'dark'); }, []);
  useEffect(() => { document.documentElement.dataset.theme = dark ? 'dark' : 'light'; }, [dark]);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); const form = new FormData(event.currentTarget);
    try {
      const response = await cms('auth/login', { method: 'POST', body: JSON.stringify({ email: form.get('email'), password: form.get('password') }) });
      if (!response.ok) { setError(response.status === 401 ? text.unauthorized : text.unavailable); return; }
      location.assign(`/${locale}/pages`);
    } catch { setError(text.unavailable); }
  }
  return <main id="main" className="login"><h1>{text.login}</h1><Link href={`/${locale === 'en' ? 'vi' : 'en'}/login`}>{text.language}</Link>
    <button type="button" aria-label={text.theme} onClick={() => { setDark(!dark); localStorage.setItem('cms-theme', !dark ? 'dark' : 'light'); }}>{dark ? '☀' : '☾'}</button>
    <form onSubmit={submit}><label>{text.email}<input type="email" name="email" autoComplete="username" required /></label>
      <label>{text.password}<input type="password" name="password" autoComplete="current-password" required /></label>
      <button type="submit">{text.login}</button><p role="alert">{error}</p></form></main>;
}
