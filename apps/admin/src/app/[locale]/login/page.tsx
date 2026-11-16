import { notFound } from 'next/navigation';

import { Login } from '@/components/Login';
export default async function LoginPage({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params; if (locale !== 'en' && locale !== 'vi') notFound(); return <Login locale={locale} />;
}
