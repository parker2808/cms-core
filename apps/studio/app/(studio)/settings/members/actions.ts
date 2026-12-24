'use server';

import { createMemberStatusActionConfig } from '../../../../src/server/auth/member-action-config.ts';
import { defineAction } from '../../../../src/server/http/define-action.ts';

export const disableMember = defineAction(createMemberStatusActionConfig('disabled'));

export const enableMember = defineAction(createMemberStatusActionConfig('active'));
