import { z } from 'zod';

import type { ActionHandlerContext, DefineActionConfig } from '../http/define-action.ts';
import {
  type MemberStatus,
  MemberStatusError,
  setMemberStatus,
} from './member-status-service.ts';

export const MEMBER_STATUS_INPUT = z.object({ memberId: z.string().min(1).max(64) }).strict();

export type MemberStatusInput = z.infer<typeof MEMBER_STATUS_INPUT>;

export type MemberStatusActionResult =
  | { memberId: string; status: MemberStatus }
  | { blocked: 'last_owner' | 'not_found' | 'forbidden' };

export type MemberStatusActionDeps = {
  setStatus?: typeof setMemberStatus;
};

/**
 * Config for the members.manage status actions (S2g PR10). The actor is always taken from ctx,
 * never from input, and is passed to setMemberStatus as a non-null id so its actor re-check runs.
 * Typed refusals become results; any other error stays a throw, which defineAction turns into UNAVAILABLE.
 */
export function createMemberStatusActionConfig(
  status: MemberStatus,
  deps: MemberStatusActionDeps = {},
): DefineActionConfig<MemberStatusInput> {
  const setStatus = deps.setStatus ?? setMemberStatus;
  return {
    action: 'members.manage',
    input: MEMBER_STATUS_INPUT,
    resolveResource: () => ({}),
    handler: async (
      ctx: ActionHandlerContext<MemberStatusInput>,
    ): Promise<MemberStatusActionResult> => {
      const actorMemberId = ctx.actor.memberId;
      if (typeof actorMemberId !== 'string' || actorMemberId.length === 0) {
        throw new Error('member status action requires an actor member id');
      }
      try {
        await setStatus(ctx.db, ctx.input.memberId, status, actorMemberId, new Date(), {}, {
          requestId: ctx.requestId,
          clientIp: ctx.clientIp,
        });
        return { memberId: ctx.input.memberId, status };
      } catch (error) {
        if (error instanceof MemberStatusError) {
          if (error.code === 'last_owner') {
            return { blocked: 'last_owner' };
          }
          if (error.code === 'not_found') {
            return { blocked: 'not_found' };
          }
          if (error.code === 'forbidden') {
            return { blocked: 'forbidden' };
          }
        }
        throw error;
      }
    },
  };
}
