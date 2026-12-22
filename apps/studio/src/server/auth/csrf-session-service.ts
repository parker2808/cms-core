import type { StudioDb } from '../db/index.ts';
import { generateCsrfToken, hashCsrfToken } from './csrf-token.ts';

export type CsrfIssueResult = {
  token: string;
  csrfHash: string;
};

/** Issues a new per-session CSRF token and persists only the hash (ADR-14). */
export async function rotateCsrfForSession(
  db: { session: Pick<StudioDb['session'], 'update'> },
  sessionId: string,
): Promise<CsrfIssueResult> {
  const token = generateCsrfToken();
  const csrfHash = hashCsrfToken(token);
  await db.session.update({
    where: { id: sessionId },
    data: { csrfHash },
  });
  return { token, csrfHash };
}