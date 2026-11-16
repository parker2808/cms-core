import '../style.css';

import type { Metadata } from 'next';
import { notFound } from 'next/navigation';

export const metadata: Metadata = { title: 'CMS Admin', robots: { index: false, follow: false, nocache: true } };

export default async function LocaleLayout({ children, params }: Readonly<{
  children: React.ReactNode; params: Promise<{ locale: string }>;
}>) {
  const { locale } = await params;
  if (locale !== 'en' && locale !== 'vi') notFound();
  return <html lang={locale}><body>{children}</body></html>;
}
