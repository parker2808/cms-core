import type { Element, ElementContent, Root } from 'hast';
import { SKIP, visit } from 'unist-util-visit';

import { isExternalHttpsHref, normalizeProseHref } from './safe-href';

export type SecureResourcesOptions = {
  imageAllowedHosts?: ReadonlySet<string>;
};

function unwrapAnchor(element: Element): ElementContent[] {
  return element.children ?? [];
}

function normalizeImageHost(host: string): string {
  return host.trim().toLowerCase();
}

function isAllowedImageSrc(src: string, allowedHosts: ReadonlySet<string>): boolean {
  const match = /^https:\/\/([^/?#]+)/i.exec(src.trim());
  if (!match?.[1]) return false;
  return allowedHosts.has(normalizeImageHost(match[1]));
}

export function rehypeSecureResources(options: SecureResourcesOptions = {}) {
  return (tree: Root) => {
    const allowedHosts = options.imageAllowedHosts;
    visit(tree, 'element', (node, index, parent) => {
      if (!parent || index === undefined || !Array.isArray(parent.children)) return;
      if (node.tagName === 'a') {
        const rawHref = typeof node.properties?.href === 'string' ? node.properties.href : '';
        const safe = normalizeProseHref(rawHref);
        if (!safe) {
          parent.children.splice(index, 1, ...unwrapAnchor(node));
          return SKIP;
        }
        const next: Element = {
          ...node,
          properties: { ...node.properties, href: safe },
        };
        if (isExternalHttpsHref(safe)) {
          next.properties = {
            ...next.properties,
            rel: 'noopener noreferrer',
          };
        } else if (next.properties) {
          delete next.properties.rel;
        }
        parent.children[index] = next;
        return;
      }
      if (node.tagName === 'img') {
        if (!allowedHosts || allowedHosts.size === 0) {
          parent.children.splice(index, 1);
          return SKIP;
        }
        const rawSrc = typeof node.properties?.src === 'string' ? node.properties.src : '';
        if (!isAllowedImageSrc(rawSrc, allowedHosts)) {
          parent.children.splice(index, 1);
          return SKIP;
        }
      }
    });
  };
}