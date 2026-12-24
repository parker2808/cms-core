import { createHash, randomBytes } from 'node:crypto';

import { canonicalStringify } from '@parker2808/cms-core/release';
import { type Connection, createConnection } from 'mariadb';

import { loopbackHostOf } from '../scripts/loopback-db-url.mjs';
import { hashSessionToken } from '../src/server/auth/token-hash.ts';

/** The only database the browser specs may seed. CI creates it inside a container that is destroyed after the job. */
export const E2E_DATABASE_NAME = 'studio_gate_e2e';
/** Environment variable the specs read the raw session token from. It is never written to disk or logs. */
export const E2E_TOKEN_ENV = 'E2E_SESSION_TOKEN';
export const E2E_OWNER_LOGIN = 'e2e-owner';
/** Exactly 64 characters: the longest login the Member table accepts, the worst case for the roster. */
export const E2E_DISABLED_LOGIN = 'e2e-disabled-member'.padEnd(64, 'x');
/** The one project the tokens spec opens. The owner is assigned to it, and it has a token override. */
export const E2E_PROJECT_KEY = 'e2e-tokens';
/** Exactly 80 characters with no spaces: the longest name the Project table accepts (VarChar(80)). */
export const E2E_PROJECT_NAME = 'e2e-project-'.padEnd(80, 'x');
/** The override's light value for builder-accent. Six hex digits, so the token screen shows it as text. */
export const E2E_ACCENT_OVERRIDE = '#1d4fb8';

const SESSION_TTL_MS = 60 * 60 * 1000;

function randomId(prefix: string): string {
  return `${prefix}-${randomBytes(12).toString('hex')}`;
}

async function seed(connection: Connection, token: string): Promise<void> {
  const now = new Date();
  const userId = randomId('e2e-user');
  const ownerMemberId = randomId('e2e-member');
  const projectId = randomId('e2e-project');
  const overrideDoc = { schemaVersion: 1, values: { 'builder-accent': { light: E2E_ACCENT_OVERRIDE } } };
  await connection.beginTransaction();
  await connection.query('INSERT INTO `User` (`id`, `createdAt`) VALUES (?, ?)', [userId, now]);
  await connection.query(
    'INSERT INTO `Member` (`id`, `githubId`, `login`, `role`, `status`, `userId`, `createdAt`) VALUES (?, ?, ?, ?, ?, ?, ?)',
    [ownerMemberId, '90000001', E2E_OWNER_LOGIN, 'owner', 'active', userId, now],
  );
  await connection.query(
    'INSERT INTO `Member` (`id`, `githubId`, `login`, `role`, `status`, `userId`, `createdAt`, `disabledAt`) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    [randomId('e2e-member'), '90000002', E2E_DISABLED_LOGIN, 'member', 'disabled', null, now, now],
  );
  await connection.query(
    'INSERT INTO `Project` (`id`, `key`, `name`, `imageHosts`, `status`, `createdAt`) VALUES (?, ?, ?, ?, ?, ?)',
    [projectId, E2E_PROJECT_KEY, E2E_PROJECT_NAME, '[]', 'active', now],
  );
  await connection.query('INSERT INTO `ProjectMember` (`memberId`, `projectId`, `role`, `createdAt`) VALUES (?, ?, ?, ?)', [
    ownerMemberId,
    projectId,
    'editor',
    now,
  ]);
  // The checksum is written the way saveTokens writes it. The read path does not check it.
  await connection.query(
    'INSERT INTO `Draft` (`id`, `kind`, `scope`, `key`, `doc`, `checksum`, `revision`, `updatedAt`, `updatedById`) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    [
      randomId('e2e-draft'),
      'tokens',
      E2E_PROJECT_KEY,
      'default',
      JSON.stringify(overrideDoc),
      createHash('sha256').update(canonicalStringify(overrideDoc)).digest('hex'),
      1,
      now,
      ownerMemberId,
    ],
  );
  await connection.query(
    'INSERT INTO `Session` (`id`, `tokenHash`, `csrfHash`, `userId`, `expires`, `createdAt`, `lastSeenAt`) VALUES (?, ?, ?, ?, ?, ?, ?)',
    [
      randomId('e2e-session'),
      hashSessionToken(token),
      randomBytes(32).toString('hex'),
      userId,
      new Date(now.getTime() + SESSION_TTL_MS),
      now,
      now,
    ],
  );
  await connection.commit();
}

export default async function globalSetup(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL ?? '';
  // Throws a code-only LoopbackUrlError unless the URL is exactly a loopback mysql URL.
  const host = loopbackHostOf(databaseUrl);
  const parsed = new URL(databaseUrl);
  if (parsed.pathname !== `/${E2E_DATABASE_NAME}`) {
    throw new Error(`E2E setup refuses any database other than ${E2E_DATABASE_NAME}`);
  }
  const token = randomBytes(32).toString('base64url');
  const connection = await createConnection({
    // The host comes from loopbackHostOf, never from a second parse of the URL.
    host,
    port: parsed.port === '' ? 3306 : Number(parsed.port),
    user: parsed.username === '' ? 'root' : decodeURIComponent(parsed.username),
    password: parsed.password === '' ? undefined : decodeURIComponent(parsed.password),
    database: E2E_DATABASE_NAME,
    timezone: 'Z',
  });
  try {
    await seed(connection, token);
  } finally {
    await connection.end();
  }
  process.env[E2E_TOKEN_ENV] = token;
}
