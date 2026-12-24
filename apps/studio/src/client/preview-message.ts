import { z } from 'zod';

/**
 * Messages between the Studio preview parent and the /preview frame (S5 V1; design S5-publish-design.md V1 and
 * Revision 1 item 7; Part 8 P8-R17). The parent posts one `render` per update with the scoped CSS built on the server.
 * The frame posts `ready` once when it loads, and `applied` (echoing the nonce) after it applies a render. Both sides
 * use strict schemas: an unknown key or a wrong type is a refusal.
 *
 * The frame is public/preview-frame.js, a classic script (no bundle), so it cannot import this module. It checks the
 * same shapes by hand, and test/preview-frame-script.test.ts runs this schema and the frame over the same inputs.
 * This module imports nothing from ./release and is used by no server file.
 */

export const PREVIEW_MESSAGE_CHANNEL = 'cms-core-studio-preview';
/** Length in UTF-16 code units, which is what JavaScript's string length counts. The frame uses the same limit. */
export const PREVIEW_MAX_CSS_LENGTH = 262144;
export const PREVIEW_NONCE_PATTERN = /^[A-Za-z0-9_-]{16,64}$/;

const channel = z.literal(PREVIEW_MESSAGE_CHANNEL);
const nonce = z.string().regex(PREVIEW_NONCE_PATTERN);

export const previewRenderSchema = z.strictObject({
  channel,
  type: z.literal('render'),
  nonce,
  mode: z.enum(['light', 'dark']),
  // `.max()` counts code points in zod 4, but the frame counts UTF-16 code units (`.length`). The refinement uses
  // `.length` so that both sides refuse the same strings.
  css: z.string().refine((css) => css.length <= PREVIEW_MAX_CSS_LENGTH, { message: 'css is too long' }),
});

export const previewReadySchema = z.strictObject({
  channel,
  type: z.literal('ready'),
});

export const previewAppliedSchema = z.strictObject({
  channel,
  type: z.literal('applied'),
  nonce,
});

export const previewFromFrameSchema = z.union([previewReadySchema, previewAppliedSchema]);

export type PreviewRender = z.infer<typeof previewRenderSchema>;
export type PreviewFromFrame = z.infer<typeof previewFromFrameSchema>;
