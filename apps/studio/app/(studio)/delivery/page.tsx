import { randomUUID } from 'node:crypto';

import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';

import { actorFromSessionUser } from '../../../src/client/members-table.ts';
import { readStudioAuthEnv, sessionCookieName } from '../../../src/server/auth/auth-env.ts';
import { getStudioSession } from '../../../src/server/auth/index.ts';
import { getSharedStudioDb } from '../../../src/server/db/studio-db-singleton.ts';
import { type ServiceCtx } from '../../../src/server/projects/create-project.ts';
import {
  buildDeliveryChooserView,
  buildDeliveryMessageView,
  buildDeliveryProjectView,
  decideDeliveryRequest,
} from '../../../src/server/projects/delivery-screen.ts';
import { listDeliveryTokens } from '../../../src/server/projects/delivery-tokens.ts';
import { releasePort } from '../../../src/server/projects/project-resource.ts';
import { getProject, listChannels, listProjects } from '../../../src/server/projects/read-projects.ts';
import { StudioHandlerError } from '../../../src/server/projects/service-error.ts';
import { DeliveryRoute } from './delivery-route.tsx';

/**
 * Delivery token screen (S6 U1; WF-9.1). `?project=<key>` picks the project (the tokens screen picks by `?scope=`).
 * decideDeliveryRequest settles the redirect, the not-available state (owner only) and the malformed key before any
 * read. The service reads (getProject, listDeliveryTokens, listChannels) check the same permission again. The token
 * list carries prefixes and metadata only; the token value exists only in the create answer, never on this page.
 * A missing project is an in-page not-found state, as on the releases page.
 */
type DeliverySearchParams = Record<string, string | string[] | undefined>;

export default async function DeliveryPage({ searchParams }: { searchParams: Promise<DeliverySearchParams> }) {
  const session = await getStudioSession();
  const actor = session === null ? null : actorFromSessionUser(session.user);
  const jar = await cookies();
  const params = await searchParams;
  const decision = decideDeliveryRequest({
    actor,
    hasSessionCookie: jar.has(sessionCookieName()),
    project: params.project,
    after: params.after,
  });
  if (decision.kind === 'redirect') redirect(decision.to);
  if (decision.kind === 'not-available') return <DeliveryRoute view={buildDeliveryMessageView('not-available')} />;
  if (decision.kind === 'invalid') return <DeliveryRoute view={buildDeliveryMessageView('not-found')} />;

  const ctx: ServiceCtx = {
    db: getSharedStudioDb(readStudioAuthEnv().databaseUrl),
    actor: decision.actor,
    requestId: randomUUID(),
    clientIp: null,
    releases: releasePort,
  };
  try {
    if (decision.kind === 'chooser') {
      const page = await listProjects(ctx, decision.after === null ? {} : { cursor: decision.after });
      return <DeliveryRoute view={buildDeliveryChooserView(page, { onFirstPage: decision.after === null })} />;
    }
    const detail = await getProject(ctx, decision.key);
    const [tokens, channels] = await Promise.all([
      listDeliveryTokens(ctx, decision.key),
      listChannels(ctx, decision.key),
    ]);
    const view = buildDeliveryProjectView({
      detail,
      tokens: tokens.tokens,
      channels: channels.channels.map((channel) => channel.name),
      now: new Date(),
    });
    return <DeliveryRoute view={view} />;
  } catch (error) {
    if (error instanceof StudioHandlerError && error.code === 'NOT_FOUND') {
      return <DeliveryRoute view={buildDeliveryMessageView('not-found')} />;
    }
    throw error;
  }
}
