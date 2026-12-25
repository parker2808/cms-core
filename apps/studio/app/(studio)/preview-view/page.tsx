import { randomUUID } from 'node:crypto';

import { cookies } from 'next/headers';
import { notFound, redirect } from 'next/navigation';

import { actorFromSessionUser } from '../../../src/client/members-table.ts';
import { readStudioAuthEnv, sessionCookieName } from '../../../src/server/auth/auth-env.ts';
import { getStudioSession } from '../../../src/server/auth/index.ts';
import { getSharedStudioDb } from '../../../src/server/db/studio-db-singleton.ts';
import { releasePort } from '../../../src/server/projects/project-resource.ts';
import { listProjects } from '../../../src/server/projects/read-projects.ts';
import { StudioHandlerError } from '../../../src/server/projects/service-error.ts';
import { readPreviewView } from '../../../src/server/releases/preview-data.ts';
import { decidePreviewViewRequest } from '../../../src/server/releases/preview-page.ts';
import { PreviewRoute } from './preview-route.tsx';

/**
 * Preview page (S5 V2; WF-8.3). The parent of the /preview frame: it reads one project's draft and latest release
 * through the server services (src/server/releases/preview-data.ts) and passes the scoped CSS to the client, which
 * posts it to the frame after the handshake. The query is the only request input: `project` and `view` (shared).
 * decidePreviewViewRequest settles the redirect, the chooser and the malformed values before any read; the service
 * checks can(project.read) before any draft or release row. An unknown or unreadable project calls notFound.
 * No loading.tsx: a streamed not-found would answer 200.
 */
type PreviewSearchParams = Record<string, string | string[] | undefined>;

export default async function PreviewViewPage({ searchParams }: { searchParams: Promise<PreviewSearchParams> }) {
  const session = await getStudioSession();
  const jar = await cookies();
  const params = await searchParams;
  const decision = decidePreviewViewRequest({
    actor: session === null ? null : actorFromSessionUser(session.user),
    hasSessionCookie: jar.has(sessionCookieName()),
    project: params.project,
    view: params.view,
  });
  if (decision.kind === 'redirect') redirect(decision.to);
  if (decision.kind === 'not-found') notFound();

  const db = getSharedStudioDb(readStudioAuthEnv().databaseUrl);
  const ctx = { db, actor: decision.actor, requestId: randomUUID(), clientIp: null, releases: releasePort };

  if (decision.kind === 'chooser') {
    const page = await listProjects(ctx, { status: 'active' });
    return (
      // Project names are user text and may be one long word: overflow-wrap is inherited, so every line here wraps.
      <section aria-labelledby="preview-chooser-heading" style={{ overflowWrap: 'anywhere', maxWidth: '100%' }}>
        <h2 id="preview-chooser-heading">Preview</h2>
        <p>Choose a project to preview its saved tokens.</p>
        {page.projects.length === 0 ? (
          <p>No projects to preview.</p>
        ) : (
          <ul>
            {page.projects.map((project) => (
              <li key={project.key}>
                <a href={`/preview-view?project=${encodeURIComponent(project.key)}`}>{project.name}</a>
              </li>
            ))}
          </ul>
        )}
        {page.nextCursor === null ? null : (
          <p>
            Only the first {page.projects.length} projects are listed. A project not shown here opens at
            <code>/preview-view?project=KEY</code>.
          </p>
        )}
      </section>
    );
  }

  try {
    const data = await readPreviewView(ctx, { key: decision.key, sharedOnly: decision.sharedOnly });
    return <PreviewRoute data={data} />;
  } catch (error) {
    if (error instanceof StudioHandlerError && error.code === 'NOT_FOUND') notFound();
    throw error;
  }
}
