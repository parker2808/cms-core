import { notFound } from 'next/navigation';

import { Builder } from '@/components/Builder';
export default async function BuilderPage({ params }: { params: Promise<{ locale: string; key: string }> }) {
  const { locale, key } = await params;
  if ((locale !== 'en' && locale !== 'vi') || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(key)) notFound();
  return <Builder locale={locale} pageKey={key} />;
}
