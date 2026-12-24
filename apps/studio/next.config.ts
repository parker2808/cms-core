import type { NextConfig } from 'next';

// Baseline security headers for every route (P2 §7, P10-R15). Not here: the nonce CSP (S9), any CORS header,
// and Cache-Control except on /preview (below, S5 V1).
const BASELINE_HEADERS = [
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'Strict-Transport-Security', value: 'max-age=63072000' },
  { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
];

// The /preview frame (S5 V1; Part 8 P8-R18). Only the Studio origin may frame it. It is sandboxed (opaque origin,
// no cookies, no storage), it loads one static script (script-src 'self': no inline code, so no nonce), and it can
// connect nowhere.
const PREVIEW_CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "connect-src 'none'",
  "img-src 'none'",
  "font-src 'none'",
  "media-src 'none'",
  "object-src 'none'",
  "frame-src 'none'",
  "worker-src 'none'",
  "manifest-src 'none'",
  "form-action 'none'",
  "base-uri 'none'",
  "frame-ancestors 'self'",
  'sandbox allow-scripts',
].join('; ');

const nextConfig: NextConfig = {
  transpilePackages: ['@parker2808/cms-core'],
  async headers() {
    return [
      {
        // Every path except /preview (and /preview/). Browsers enforce every CSP header a response carries, so a
        // second rule for /preview could not relax this one: this rule must not match /preview at all.
        source: '/((?!preview/?$).*)',
        headers: [{ key: 'Content-Security-Policy', value: "frame-ancestors 'none'" }, ...BASELINE_HEADERS],
      },
      {
        source: '/preview',
        headers: [
          { key: 'Content-Security-Policy', value: PREVIEW_CSP },
          { key: 'Cache-Control', value: 'no-store' },
          ...BASELINE_HEADERS,
        ],
      },
    ];
  },
};

export default nextConfig;
