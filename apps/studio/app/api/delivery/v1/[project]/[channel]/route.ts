import { after } from 'next/server';

import { getDeliveryService } from '../../../../../../src/server/delivery/service.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * S6 P6 GET /api/delivery/v1/{project}/{channel}: a project's server reads a published release with its read token
 * (design section 4). Not behind defineRoute: it reads no cookie, session or CSRF, and sends no CORS header. Only GET is
 * exported, so there is no OPTIONS handler.
 */
export async function GET(request: Request, context: { params: Promise<{ project: string; channel: string }> }) {
  const { project, channel } = await context.params;
  return getDeliveryService((task) => after(task)).handle(request, { project, channel });
}
