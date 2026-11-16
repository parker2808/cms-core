import '../style.css';

import type { Metadata } from 'next';

export const metadata: Metadata = { title: 'CMS Admin', robots: { index: false, follow: false, nocache: true } };

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="en"><body>{children}</body></html>;
}
