// Typecheck-only consumer of scripts/loopback-db-url.mjs. It is not a test: nothing runs it. Each
// annotation below fails `tsc` if the .d.mts sidecar's declarations stop matching these annotations.
// tsc does NOT read the .mjs (allowJs is false), so it does not check the declarations against the
// implementation; that mirror is written by hand. The export names are pinned at runtime by
// test/db-script-loopback.test.mjs. An untyped import of the .mjs fails under `strict` if the
// sidecar is missing.
import {
  LOOPBACK_DB_HOSTS,
  loopbackHostOf,
  loopbackRefusalMessage,
  LoopbackUrlError,
} from '../scripts/loopback-db-url.mjs';

const hosts: readonly string[] = LOOPBACK_DB_HOSTS;
const hostOf: (url: unknown) => string = loopbackHostOf;
const refusal: (code: string) => string = loopbackRefusalMessage;
const errorCode: string = new LoopbackUrlError('DB_HOST_NOT_LOOPBACK').code;
const isError: Error = new LoopbackUrlError('DB_URL_INVALID');

export const loopbackTypeSurface = { hosts, hostOf, refusal, errorCode, isError };
