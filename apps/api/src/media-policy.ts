import { BadRequestException } from '@nestjs/common';

import { apiConfig } from './config.js';

export async function assertMediaReferences(
  input: unknown,
  resolve: (url: string) => Promise<boolean> = async (url) => {
    const response = await fetch(url, { method: 'HEAD', redirect: 'manual', signal: AbortSignal.timeout(2000) });
    return response.ok;
  },
): Promise<void> {
  const urls = new Set<string>();
  const inspect = (value: unknown, inMedia = false): void => {
    if (Array.isArray(value)) return value.forEach((item) => inspect(item, inMedia));
    if (typeof value === 'string') {
      // Markdown and localized text can carry an old media URL under any key.
      if (/\/api\/public\/media(?:\/|\b)/i.test(value)) {
        throw new BadRequestException('Unmapped media reference');
      }
      return;
    }
    if (!value || typeof value !== 'object') return;
    for (const [key, child] of Object.entries(value)) {
      const mediaField = /^(?:media|image|asset|resume|avatar|photo|poster|thumbnail|video)(?:[A-Z]\w*)?$/i.test(key);
      if (((inMedia && /^id$/i.test(key)) ||
          /(?:media|image|asset|resume|avatar|photo|poster|thumbnail|video)(?:[A-Z]\w*)?Id$/i.test(key)) && child != null) {
        throw new BadRequestException('Unmapped media reference');
      }
      if ((/(?:src|mediaUrl|assetUrl|imageUrl|resumeUrl)$/i.test(key) ||
          (inMedia && /^(?:url|href)$/i.test(key)) || mediaField) &&
          typeof child === 'string' && child.trim()) {
        let origin: string;
        try {
          const parsed = new URL(child);
          if (parsed.protocol !== 'https:' || parsed.username || parsed.password) throw new Error();
          origin = parsed.origin;
        } catch {
          throw new BadRequestException('Invalid media URL');
        }
        if (!apiConfig().mediaOrigins.includes(origin)) throw new BadRequestException('Unapproved media origin');
        urls.add(child);
      } else inspect(child, inMedia || mediaField);
    }
  };
  inspect(input);
  for (const url of urls) {
    try {
      if (!(await resolve(url))) throw new Error();
    } catch {
      throw new BadRequestException('Media asset unavailable');
    }
  }
}
