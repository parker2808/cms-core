import type { NextConfig } from 'next';

// Baseline security headers for every route (P2 §7, P10-R15). Not here: the nonce CSP (S9),
// the /preview/* CSP override (S5), Cache-Control and any CORS header.
const nextConfig: NextConfig = {
  transpilePackages: ['@parker2808/cms-core'],
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'Content-Security-Policy', value: "frame-ancestors 'none'" },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          { key: 'Strict-Transport-Security', value: 'max-age=63072000' },
          { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
        ],
      },
    ];
  },
};

export default nextConfig;
