/**
 * The /preview frame shell (S5 V1; design S5-publish-design.md V1; Part 8 P8-R17 and P8-R18). It is a route, not a page:
 * a Next page injects inline scripts for hydration, and the frame needs neither a nonce nor hydration, so the fixed
 * HTML below has no inline script and no inline style. It reads no request input, no session and no cookie, and it
 * writes nothing. Its headers (sandboxed CSP with frame-ancestors 'self', no-store) are set in next.config.ts.
 * The only script is public/preview-frame.js, loaded under script-src 'self'.
 */

const PREVIEW_SHELL = [
  '<!doctype html>',
  '<html lang="en">',
  '<head>',
  '<meta charset="utf-8">',
  '<meta name="viewport" content="width=device-width, initial-scale=1">',
  '<meta name="robots" content="noindex">',
  '<title>Studio preview</title>',
  '</head>',
  '<body>',
  '<main id="sample" class="cms-core studio-token-preview" aria-label="Preview">',
  '<div class="sample-stack" inert>',
  '<p class="sample-eyebrow">Eyebrow</p>',
  '<p class="sample-heading">Sample heading</p>',
  '<p class="sample-muted">Muted text for secondary copy.</p>',
  '<p>Body text uses the text colour. Buttons follow the accent.</p>',
  '<p class="sample-mono">Mono line: builder-font-mono</p>',
  '<div class="sample-row">',
  '<button type="button" class="sample-primary">Primary</button>',
  '<button type="button" class="sample-default">Default</button>',
  '</div>',
  '<div>',
  '<label for="sample-field" class="sample-label">Sample field</label>',
  '<input id="sample-field" class="sample-input" type="text" value="Sample value">',
  '</div>',
  '<div class="sample-panel">Panel with radius and shadow.</div>',
  '<span class="sample-focus">Focus outline sample</span>',
  '<div class="sample-row">',
  '<span class="sample-chip sample-success">Success</span>',
  '<span class="sample-chip sample-warning">Warning</span>',
  '<span class="sample-chip sample-danger">Danger</span>',
  '<span class="sample-chip sample-info">Info</span>',
  '</div>',
  '</div>',
  '</main>',
  '<script src="/preview-frame.js"></script>',
  '</body>',
  '</html>',
].join('\n');

export function GET(): Response {
  return new Response(PREVIEW_SHELL, {
    status: 200,
    headers: { 'Content-Type': 'text/html; charset=utf-8' },
  });
}
