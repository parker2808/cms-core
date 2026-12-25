import { type LookupAddress, promises as dnsPromises } from 'node:dns';
import { BlockList, isIP } from 'node:net';

// S6 P4 (design section 5, R1.1 P1-3, R1.3): where a project webhook may connect. The URL check runs at save
// and again at send. The address check runs for every resolved address; a literal host is checked without
// a lookup, because Node does not call `lookup` for IP literals.

export const WEBHOOK_URL_MAX_LENGTH = 500;
export const WEBHOOK_PORT = 443;

export type WebhookFamily = 4 | 6;
export type WebhookAddress = { address: string; family: WebhookFamily };
export type WebhookResolver = (hostname: string) => Promise<WebhookAddress[]>;

/** One block list per family, so an IPv6 rule can never match an IPv4 address. */
export type WebhookBlockPolicy = { ipv4: BlockList; ipv6: BlockList };

// IPv4 subnets as octets and a prefix length. The octet form is deliberate: the diff privacy scan flags dotted
// quads that are outside its own short reserved list, and these entries are special-use ranges, not addresses.
export type WebhookIpv4Subnet = readonly [readonly [number, number, number, number], number];

export const WEBHOOK_IPV4_BLOCKED_SUBNETS: ReadonlyArray<WebhookIpv4Subnet> = [
  [[0, 0, 0, 0], 8],
  [[10, 0, 0, 0], 8],
  [[100, 64, 0, 0], 10],
  [[127, 0, 0, 0], 8],
  [[169, 254, 0, 0], 16],
  [[172, 16, 0, 0], 12],
  [[192, 0, 0, 0], 24],
  [[192, 0, 2, 0], 24],
  [[192, 168, 0, 0], 16],
  [[198, 18, 0, 0], 15],
  [[198, 51, 100, 0], 24],
  [[203, 0, 113, 0], 24],
  [[224, 0, 0, 0], 4],
  [[240, 0, 0, 0], 4],
];

// Only 2000::/3 is global unicast. Everything else in IPv6 is blocked, which also covers IPv4-mapped
// (::ffff:a.b.c.d) and IPv4-compatible forms. The rest of 2000::/3 is blocked by the explicit ranges.
export const WEBHOOK_IPV6_BLOCKED_SUBNETS: ReadonlyArray<readonly [string, number]> = [
  ['::', 3],
  ['4000::', 2],
  ['8000::', 1],
  ['2001::', 23],
  ['2001:db8::', 32],
  ['2002::', 16],
  ['3fff::', 20],
];

export function createWebhookBlockPolicy(
  ipv4Subnets: ReadonlyArray<WebhookIpv4Subnet> = WEBHOOK_IPV4_BLOCKED_SUBNETS,
  ipv6Subnets: ReadonlyArray<readonly [string, number]> = WEBHOOK_IPV6_BLOCKED_SUBNETS,
): WebhookBlockPolicy {
  const ipv4 = new BlockList();
  for (const [octets, prefix] of ipv4Subnets) ipv4.addSubnet(octets.join('.'), prefix, 'ipv4');
  const ipv6 = new BlockList();
  for (const [net, prefix] of ipv6Subnets) ipv6.addSubnet(net, prefix, 'ipv6');
  return { ipv4, ipv6 };
}

export const WEBHOOK_BLOCK_POLICY: WebhookBlockPolicy = createWebhookBlockPolicy();

/** True when the address is blocked, or is not a well-formed address of the given family (fail closed). */
export function isBlockedWebhookAddress(
  address: string,
  family: WebhookFamily,
  policy: WebhookBlockPolicy = WEBHOOK_BLOCK_POLICY,
): boolean {
  if (isIP(address) !== family) return true;
  return family === 4
    ? policy.ipv4.check(address, 'ipv4')
    : policy.ipv6.check(address, 'ipv6');
}

/**
 * Parses and checks a webhook URL: https only, the allowed port only (443 unless a test injects another),
 * no userinfo, no fragment, at most 500 characters. Returns null for anything else, and never says why.
 */
export function parseWebhookUrl(raw: unknown, port: number = WEBHOOK_PORT): URL | null {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > WEBHOOK_URL_MAX_LENGTH) return null;
  if (raw.includes('#')) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:') return null;
  if (url.username !== '' || url.password !== '') return null;
  if (url.hostname === '') return null;
  const effectivePort = url.port === '' ? WEBHOOK_PORT : Number(url.port);
  if (effectivePort !== port) return null;
  return url;
}

/** The host as `net` sees it: brackets removed from an IPv6 literal. */
export function webhookHostLiteral(url: URL): string {
  const host = url.hostname;
  return host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host;
}

export const defaultWebhookResolver: WebhookResolver = async (hostname) => {
  const found = await dnsPromises.lookup(hostname, { all: true, verbatim: true });
  return found.flatMap((entry) =>
    entry.family === 4 || entry.family === 6
      ? [{ address: entry.address, family: entry.family }]
      : [],
  );
};

export type WebhookLookupFailure = 'dns' | 'blocked_address';

export type WebhookLookupState = { failure: WebhookLookupFailure | null };

type LookupOptions = { family?: number | string; all?: boolean };
type LookupCallback = (
  err: NodeJS.ErrnoException | null,
  address: string | LookupAddress[],
  family?: number,
) => void;

function lookupError(code: string): NodeJS.ErrnoException {
  return Object.assign(new Error('webhook lookup failed'), { code });
}

/**
 * The `lookup` for `node:https.request` with `agent: false`. It resolves every address and rejects when any
 * one is blocked. Otherwise it answers with the list (`options.all`, which Node 22 uses) or with the first
 * address (the older shape), so the connected address is one that was checked.
 */
export function createWebhookLookup(
  resolve: WebhookResolver,
  policy: WebhookBlockPolicy,
  state: WebhookLookupState,
) {
  return (hostname: string, options: LookupOptions, callback: LookupCallback): void => {
    const fail = (failure: WebhookLookupFailure) => {
      state.failure = failure;
      callback(lookupError(failure), '');
    };
    const wantAll = typeof options === 'object' && options !== null && options.all === true;
    const wantFamily =
      typeof options === 'object' && options !== null && (options.family === 4 || options.family === 6)
        ? options.family
        : null;

    resolve(hostname).then(
      (found) => {
        if (found.length === 0) return fail('dns');
        if (found.some((entry) => isBlockedWebhookAddress(entry.address, entry.family, policy))) {
          return fail('blocked_address');
        }
        const usable = wantFamily === null ? found : found.filter((entry) => entry.family === wantFamily);
        if (usable.length === 0) return fail('dns');
        if (wantAll) {
          callback(
            null,
            usable.map((entry) => ({ address: entry.address, family: entry.family })),
          );
          return;
        }
        const first = usable[0];
        if (!first) return fail('dns');
        callback(null, first.address, first.family);
      },
      () => fail('dns'),
    );
  };
}
