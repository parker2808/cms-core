/**
 * Members read screen (WF-2.3, PR7): actor from the session, owner-only panel, roster table and the
 * markup helpers. Pure: no next/*, no hooks, so the server page can render it and tests can call it.
 */

import { createElement, type ReactNode } from 'react';

import type { MemberListPage, MemberProjectChip, MemberRow } from '../server/auth/member-queries.ts';
import type { Actor, ProjectRole } from '../server/auth/policy.ts';

const LINK_STYLE = { display: 'inline-flex', alignItems: 'center', minHeight: '44px' } as const;
const CHIP_STYLE = { border: '1px solid currentColor', padding: '0 4px' } as const;
const LOGIN_STYLE = { overflowWrap: 'anywhere' } as const;

/** Session user fields used to build the actor. Nothing else from the session is read. */
export type SessionUserLike = { memberId?: unknown; role?: unknown; projects?: unknown };

/**
 * Builds the actor from the session user only. Returns null for a missing member id or an unknown role.
 * Project roles other than editor and viewer are dropped. Request input is never read here.
 */
export function actorFromSessionUser(user: SessionUserLike | null | undefined): Actor {
  if (!user || typeof user.memberId !== 'string' || user.memberId.length === 0) return null;
  const role = user.role === 'owner' ? 'owner' : user.role === 'member' ? 'member' : null;
  if (role === null) return null;
  const projects: Record<string, ProjectRole> = {};
  if (typeof user.projects === 'object' && user.projects !== null) {
    for (const [projectId, projectRole] of Object.entries(user.projects)) {
      if (projectRole === 'editor' || projectRole === 'viewer') projects[projectId] = projectRole;
    }
  }
  return { memberId: user.memberId, role, projects };
}

/** Last sign-in as "YYYY-MM-DD HH:MM UTC" (fixed format, no locale), "Never" when unset. */
export function formatLastSignIn(value: Date | null): string {
  if (value === null) return 'Never';
  if (Number.isNaN(value.getTime())) return 'Unknown';
  return `${value.toISOString().slice(0, 16).replace('T', ' ')} UTC`;
}

function roleLabel(role: string): string {
  return role === 'owner' ? 'Owner' : 'Member';
}

function statusLabel(status: string): string {
  if (status === 'active') return 'Active';
  if (status === 'disabled') return 'Disabled';
  return 'Unknown';
}

function projectRoleLabel(role: string): string {
  return role === 'editor' ? 'Editor' : role === 'viewer' ? 'Viewer' : 'Unknown';
}

/** Shown to a signed-in member without members.manage. No member query runs before this. */
export function OwnerOnlyPanel(): ReactNode {
  return createElement(
    'div',
    null,
    createElement('h1', null, 'Members and permissions'),
    createElement('p', { role: 'status' }, 'Only the workspace owner can view and manage members.'),
    createElement('p', null, createElement('a', { href: '/', style: LINK_STYLE }, 'Back to Studio home')),
  );
}

/**
 * Owners get every project from can(), so they read "All projects" whatever their rows say. Others
 * see their assigned projects, with a text "Archived" chip after the name.
 */
function projectCell(member: MemberRow): ReactNode {
  if (member.role === 'owner') return 'All projects';
  if (member.projects.length === 0) return 'No project access';
  return createElement(
    'ul',
    { style: { margin: 0, paddingLeft: '1em' } },
    ...member.projects.map((project: MemberProjectChip) =>
      createElement(
        'li',
        { key: project.key },
        `${project.name}: ${projectRoleLabel(project.role)}`,
        ...(project.archived ? [' ', createElement('span', { style: CHIP_STYLE }, 'Archived')] : []),
      ),
    ),
  );
}

function lastSignInCell(value: Date | null): ReactNode {
  if (value === null || Number.isNaN(value.getTime())) return formatLastSignIn(value);
  return createElement('time', { dateTime: value.toISOString() }, formatLastSignIn(value));
}

function memberRow(member: MemberRow, actorMemberId: string, renderActions?: RenderMemberActions): ReactNode {
  const isYou = member.id === actorMemberId;
  return createElement(
    'tr',
    { key: member.id },
    createElement(
      'th',
      { scope: 'row', style: LOGIN_STYLE },
      isYou ? `${member.login} (you)` : member.login,
    ),
    createElement('td', null, roleLabel(member.role)),
    createElement('td', null, projectCell(member)),
    createElement('td', null, statusLabel(member.status)),
    createElement('td', null, lastSignInCell(member.lastLoginAt)),
    ...(renderActions === undefined ? [] : [createElement('td', { key: 'actions' }, renderActions(member, isYou))]),
  );
}

export type RenderMemberActions = (member: MemberRow, isYou: boolean) => ReactNode;

export type MembersTableProps = {
  page: MemberListPage;
  actorMemberId: string;
  /** Optional per-row actions cell (PR11). Omitted, the table has no actions column and stays read only. */
  renderActions?: RenderMemberActions;
};

/**
 * Roster for owners (WF-2.3). Columns: member, role, project permissions, status, last sign-in, and
 * actions when the page passes renderActions. The frame scrolls sideways inside a focusable, named
 * region. Text carries every state; colour is never the only cue.
 */
export function MembersTable({ page, actorMemberId, renderActions }: MembersTableProps): ReactNode {
  const hasOthers = page.members.some((member) => member.id !== actorMemberId);
  const header = [
    createElement('h1', { key: 'h1' }, 'Members and permissions'),
    createElement(
      'p',
      { key: 'intro' },
      renderActions === undefined
        ? 'Members of this workspace, their roles and project access. Read only.'
        : 'Members of this workspace, their roles and project access.',
    ),
  ];
  if (page.truncated) {
    header.push(createElement('p', { key: 'truncated', role: 'status' }, 'Only the first 100 members are listed.'));
  }
  if (page.members.length === 0) {
    return createElement('div', null, ...header, createElement('p', { key: 'empty' }, 'No members found.'));
  }
  if (!hasOthers) {
    header.push(createElement('p', { key: 'only-you' }, 'No other members'));
  }
  return createElement(
    'div',
    null,
    ...header,
    createElement(
      'div',
      {
        className: 'studio-table-frame',
        role: 'region',
        tabIndex: 0,
        'aria-label': 'Members table',
      },
      createElement(
        'table',
        null,
        createElement('caption', null, 'Workspace members'),
        createElement(
          'thead',
          null,
          createElement(
            'tr',
            null,
            createElement('th', { scope: 'col' }, 'Member'),
            createElement('th', { scope: 'col' }, 'Role'),
            createElement('th', { scope: 'col' }, 'Project permissions'),
            createElement('th', { scope: 'col' }, 'Status'),
            createElement('th', { scope: 'col' }, 'Last sign-in'),
            ...(renderActions === undefined ? [] : [createElement('th', { key: 'actions', scope: 'col' }, 'Actions')]),
          ),
        ),
        createElement(
          'tbody',
          null,
          ...page.members.map((member) => memberRow(member, actorMemberId, renderActions)),
        ),
      ),
    ),
  );
}
