import { type ClientRequest, type IncomingMessage } from 'node:http';
import { request as httpsRequest, type RequestOptions } from 'node:https';
import { isIP, type Socket } from 'node:net';

import {
  createWebhookLookup,
  defaultWebhookResolver,
  isBlockedWebhookAddress,
  parseWebhookUrl,
  WEBHOOK_BLOCK_POLICY,
  WEBHOOK_PORT,
  type WebhookBlockPolicy,
  webhookHostLiteral,
  type WebhookLookupFailure,
  type WebhookResolver,
} from './webhook-target.ts';

// S6 P4 (design section 5, R1.1 P1-3): one POST to a project webhook. Redirects are not followed, the status
// is the only response data read, and the result is a fixed code: no URL, query, header, body or address is
// ever returned, stored or logged. The signature header is added by the signer (P3), not here.

export const WEBHOOK_DEADLINE_MS = 5000;

export type WebhookSendCode =
  | 'invalid_url'
  | WebhookLookupFailure
  | 'tls'
  | 'timeout'
  | 'connect'
  | `http_${number}`;

export type WebhookSendResult = { ok: true; status: number } | { ok: false; code: WebhookSendCode };

export type WebhookTransport = (
  url: URL,
  options: RequestOptions,
  callback: (res: IncomingMessage) => void,
) => ClientRequest;

export type WebhookSendOptions = {
  port?: number;
  deadlineMs?: number;
  policy?: WebhookBlockPolicy;
  resolve?: WebhookResolver;
  transport?: WebhookTransport;
};

// S6 P8 (Revision 1 R1.5 P4): the sender takes the signer's header and nothing else. A caller cannot add or
// replace a header (Host included); the only headers on the wire are the three set below. One `v1` only (P3).
export const WEBHOOK_SIGNATURE_HEADER_NAME = 'X-CMS-Signature';
const SIGNATURE_HEADER_RE = /^t=[0-9]{1,12},v1=[0-9a-f]{64}$/;

export type WebhookRequest = {
  url: string;
  body: string;
  /** The `X-CMS-Signature` value from the signer (`t=<sec>,v1=<hex>`). */
  signature: string;
};

type ConnectStage = 'connect' | 'tls' | 'secure';
type SendState = { failure: WebhookLookupFailure | null; stage: ConnectStage };

const defaultTransport: WebhookTransport = (url, options, callback) =>
  httpsRequest(url, options, callback);

function classify(state: SendState): WebhookSendCode {
  if (state.failure) return state.failure;
  // A reset or protocol error before the handshake completes (for example ECONNRESET from a peer that closes
  // on connect) is a TLS failure, not a connect failure. The TCP connection is up at this stage.
  if (state.stage === 'tls') return 'tls';
  return 'connect';
}

export function sendWebhook(
  input: WebhookRequest,
  options: WebhookSendOptions = {},
): Promise<WebhookSendResult> {
  const port = options.port ?? WEBHOOK_PORT;
  const policy = options.policy ?? WEBHOOK_BLOCK_POLICY;
  const resolve = options.resolve ?? defaultWebhookResolver;
  const transport = options.transport ?? defaultTransport;
  const deadlineMs = options.deadlineMs ?? WEBHOOK_DEADLINE_MS;

  if (typeof input.signature !== 'string' || !SIGNATURE_HEADER_RE.test(input.signature)) {
    return Promise.reject(new Error('webhook signature header is malformed'));
  }

  const url = parseWebhookUrl(input.url, port);
  if (!url) return Promise.resolve({ ok: false, code: 'invalid_url' });

  // Node does not call `lookup` for an IP literal, so the literal is checked here instead.
  const host = webhookHostLiteral(url);
  const literalFamily = isIP(host);
  if (
    (literalFamily === 4 || literalFamily === 6) &&
    isBlockedWebhookAddress(host, literalFamily, policy)
  ) {
    return Promise.resolve({ ok: false, code: 'blocked_address' });
  }

  const body = input.body;
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    'content-length': String(Buffer.byteLength(body)),
    [WEBHOOK_SIGNATURE_HEADER_NAME]: input.signature,
  };
  const state: SendState = { failure: null, stage: 'connect' };
  const lookup = createWebhookLookup(resolve, policy, state);

  return new Promise<WebhookSendResult>((done) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (result: WebhookSendResult, req?: ClientRequest) => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      req?.destroy();
      done(result);
    };

    const req = transport(
      url,
      // rejectUnauthorized is set, not inherited: a certificate that does not verify for the host is `tls`.
      { method: 'POST', agent: false, lookup, headers, rejectUnauthorized: true },
      (res) => {
        const status = res.statusCode ?? 0;
        res.on('error', () => undefined);
        res.destroy();
        if (status >= 200 && status < 300) {
          finish({ ok: true, status }, req);
          return;
        }
        finish({ ok: false, code: `http_${status}` }, req);
      },
    );

    req.on('socket', (socket: Socket) => {
      socket.on('connect', () => {
        if (state.stage === 'connect') state.stage = 'tls';
      });
      socket.on('secureConnect', () => {
        state.stage = 'secure';
      });
    });
    req.on('error', () => finish({ ok: false, code: classify(state) }, req));

    if (!settled) timer = setTimeout(() => finish({ ok: false, code: 'timeout' }, req), deadlineMs);
    req.end(body);
  });
}
