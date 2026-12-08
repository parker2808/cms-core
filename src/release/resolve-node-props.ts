import type { ComponentConfigDoc, ComponentOverrideDoc } from './component-config';

export type ResolveBreakpoint = 'mobile' | 'tablet' | 'desktop';

export type ResolveNodePropsInput = {
  variant?: string;
  size?: 'sm' | 'md' | 'lg';
  props: {
    base?: Record<string, unknown>;
    mobile?: Record<string, unknown>;
    tablet?: Record<string, unknown>;
    desktop?: Record<string, unknown>;
  };
};

export class ResolveNodePropsError extends Error {
  constructor(
    readonly code: 'INVALID_INPUT',
    message: string,
  ) {
    super(message);
    this.name = 'ResolveNodePropsError';
  }
}

const BLOCKED_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function sanitizeLayer(layer: Record<string, unknown> | undefined): Record<string, unknown> {
  if (!layer) return Object.create(null);
  const output = Object.create(null) as Record<string, unknown>;
  for (const key of Object.keys(layer)) {
    if (BLOCKED_KEYS.has(key)) {
      throw new ResolveNodePropsError('INVALID_INPUT', `forbidden prop key: ${key}`);
    }
    output[key] = layer[key];
  }
  return output;
}

function shallowMerge(
  ...layers: Array<Record<string, unknown> | undefined>
): Record<string, unknown> {
  const output = Object.create(null) as Record<string, unknown>;
  for (const layer of layers) {
    if (!layer) continue;
    for (const key of Object.keys(layer)) {
      if (BLOCKED_KEYS.has(key)) {
        throw new ResolveNodePropsError('INVALID_INPUT', `forbidden prop key: ${key}`);
      }
      output[key] = layer[key];
    }
  }
  return output;
}

function resolveNodeLayer(
  props: ResolveNodePropsInput['props'],
  breakpoint: ResolveBreakpoint,
): Record<string, unknown> {
  return shallowMerge(
    sanitizeLayer(props.base),
    sanitizeLayer(props[breakpoint]),
  );
}

export function resolveNodeProps(
  packageDefaults: Record<string, unknown>,
  shared: ComponentConfigDoc,
  override: ComponentOverrideDoc | undefined,
  node: ResolveNodePropsInput,
  breakpoint: ResolveBreakpoint,
): Record<string, unknown> {
  if (!node || typeof node !== 'object' || !node.props || typeof node.props !== 'object') {
    throw new ResolveNodePropsError('INVALID_INPUT', 'node props are required');
  }

  const layers: Array<Record<string, unknown> | undefined> = [
    sanitizeLayer(packageDefaults),
    sanitizeLayer(shared.defaults),
    sanitizeLayer(override?.defaults),
  ];

  const variantKey = node.variant;
  if (variantKey) {
    const sharedVariant = shared.variants.find((entry) => entry.key === variantKey);
    if (sharedVariant) {
      layers.push(sanitizeLayer(sharedVariant.props));
      layers.push(sanitizeLayer(override?.variants?.[variantKey]));
    }
  }

  const sizeKey = node.size ?? 'md';
  layers.push(sanitizeLayer(shared.sizeProps[sizeKey]));

  layers.push(resolveNodeLayer(node.props, breakpoint));

  return shallowMerge(...layers);
}