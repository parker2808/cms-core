import type { NextConfig } from 'next';

const config: NextConfig = {
  transpilePackages: ['@parker2808/cms-core'],
  async headers() {
    return [{ source: '/:path*', headers: [
      { key: 'X-Robots-Tag', value: 'noindex, nofollow' },
      { key: 'Cache-Control', value: 'private, no-store' },
      { key: 'Referrer-Policy', value: 'same-origin' },
      { key: 'X-Content-Type-Options', value: 'nosniff' },
    ] }];
  },
};

export default config;
