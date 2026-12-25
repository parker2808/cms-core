// Studio preview frame (S5 V1; design S5-publish-design.md V1, Revision 1 item 7; Part 8 P8-R17 and P8-R18).
//
// A classic script, not a module: a module script is fetched in CORS mode, which the opaque origin of a sandboxed
// frame cannot pass. It has no dependencies and no inline code, so /preview needs script-src 'self' and no nonce
// (next.config.ts). The message shapes are the zod schemas in src/client/preview-message.ts; this file checks the
// same shapes by hand, and test/preview-frame-script.test.ts runs both over the same inputs.
//
// Accepted: a `render` message only from window.parent, only with the Studio origin, and only of the exact shape.
// Everything else is ignored. CSS goes in through a constructable stylesheet (CSSOM), not a <style> element.
/* global window, document, location, URL, CSSStyleSheet */
(function () {
  'use strict';

  var CHANNEL = 'cms-core-studio-preview';
  var MAX_CSS_LENGTH = 262144;
  var NONCE_PATTERN = /^[A-Za-z0-9_-]{16,64}$/;
  var MODES = { light: true, dark: true };
  var RENDER_KEYS = 'channel,css,mode,nonce,type';
  var SAMPLE_ID = 'sample';

  // Not framed: nothing to do.
  if (window.parent === window) return;

  // A sandboxed document has the opaque origin 'null', so the Studio origin comes from the frame's own URL.
  var studioOrigin = new URL(location.href).origin;
  if (studioOrigin === 'null') return;

  var parent = window.parent;

  // The package defaults and the sample rules are same-origin stylesheets, inserted as <link> elements from this
  // script (style-src 'self'; the static shell carries no <link>). The token CSS from the parent is applied after
  // them, as a constructable stylesheet, so it wins over the defaults.
  function loadStylesheet(href) {
    var link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = href;
    document.head.appendChild(link);
  }
  loadStylesheet('/preview-theme.css');
  loadStylesheet('/preview-sample.css');

  function post(message) {
    parent.postMessage(message, studioOrigin);
  }

  function isRenderMessage(data) {
    if (data === null || typeof data !== 'object' || Array.isArray(data)) return false;
    if (Object.keys(data).sort().join(',') !== RENDER_KEYS) return false;
    if (data.channel !== CHANNEL || data.type !== 'render') return false;
    if (typeof data.nonce !== 'string' || !NONCE_PATTERN.test(data.nonce)) return false;
    if (typeof data.mode !== 'string' || !Object.prototype.hasOwnProperty.call(MODES, data.mode)) return false;
    if (typeof data.css !== 'string' || data.css.length > MAX_CSS_LENGTH) return false;
    return true;
  }

  function apply(message) {
    var stage = document.getElementById(SAMPLE_ID);
    if (stage === null) return;
    var sheet;
    try {
      sheet = new CSSStyleSheet();
      sheet.replaceSync(message.css);
    } catch {
      // No constructable stylesheets in this browser: do not apply and do not acknowledge.
      return;
    }
    document.adoptedStyleSheets = [sheet];
    stage.setAttribute('data-theme', message.mode);
    post({ channel: CHANNEL, type: 'applied', nonce: message.nonce });
  }

  window.addEventListener('message', function (event) {
    if (event.source !== parent) return;
    if (event.origin !== studioOrigin) return;
    if (!isRenderMessage(event.data)) return;
    apply(event.data);
  });

  post({ channel: CHANNEL, type: 'ready' });
})();
