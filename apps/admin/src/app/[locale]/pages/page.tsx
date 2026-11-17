import { notFound } from 'next/navigation';

import { Pages } from '@/components/Pages';
export default async function PagesPage({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params; if (locale !== 'en' && locale !== 'vi') notFound(); return <Pages locale={locale} />;
}
