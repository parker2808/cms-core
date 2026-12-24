/**
 * Read-only permission matrix for the owner's members page (WF-2.3, S2g PR12). The rows come from
 * buildPermissionMatrix(), which calls can() for every action in STUDIO_ACTIONS, so no cell is typed by
 * hand. The server page turns them into plain labels and booleans with toMatrixView(); this module
 * renders only that data. PERMISSION_LABELS is typed Record<Action, string>, so adding an action to the
 * policy without a label is a type error, and toMatrixView throws on an action it cannot label.
 */

import { createElement, type ReactNode } from 'react';

import type { Action, PermissionMatrixRow } from '../server/auth/policy.ts';

export const PERMISSION_LABELS: Record<Action, string> = {
  'project.read': 'View project',
  'project.manage': 'Manage project',
  'channel.manage': 'Manage channels',
  'channel.move': 'Move channels',
  'draft.edit': 'Edit drafts (project scope)',
  'draft.edit.shared': 'Edit shared drafts',
  'release.publish': 'Publish release',
  'release.rollback': 'Roll back release',
  'members.manage': 'Manage members',
  'delivery.manage': 'Manage delivery',
  'settings.manage': 'Manage settings',
  'audit.read': 'Read audit log',
  'ops.read': 'Read operations',
  'ops.export': 'Export operations data',
};

/** One matrix row as the client receives it: a label and three booleans, nothing else. */
export type MatrixViewRow = {
  action: Action;
  label: string;
  owner: boolean;
  editor: boolean;
  viewer: boolean;
};

/**
 * Maps the policy rows to view rows, in policy order. Throws on an action with no label, so a row can
 * never be dropped or shown without a name.
 */
export function toMatrixView(rows: readonly PermissionMatrixRow[]): MatrixViewRow[] {
  return rows.map((row) => {
    const label = PERMISSION_LABELS[row.action];
    if (label === undefined) {
      throw new Error(`permission matrix has no label for action ${row.action}`);
    }
    return { action: row.action, label, owner: row.owner, editor: row.editor, viewer: row.viewer };
  });
}

const FRAME_STYLE = { overflowX: 'auto' } as const;
const CELL_STYLE = { minWidth: '44px' } as const;

function yesNo(value: boolean): string {
  return value ? 'Yes' : 'No';
}

export type PermissionMatrixSectionProps = { rows: readonly MatrixViewRow[] };

/**
 * Owner-only section under the roster. Each cell is the text Yes or No, so no state depends on colour.
 * The table sits in a focusable, named region that scrolls sideways on narrow screens. Editor and
 * viewer are project roles on one project; the owner column has every permission.
 */
export function PermissionMatrixSection({ rows }: PermissionMatrixSectionProps): ReactNode {
  return createElement(
    'section',
    { 'aria-labelledby': 'permission-matrix-heading' },
    createElement('h2', { id: 'permission-matrix-heading' }, 'Permissions by role'),
    createElement(
      'p',
      null,
      'Read only. Generated from the same policy the server checks. Editor and viewer are project roles, shown for one project.',
    ),
    createElement(
      'div',
      {
        className: 'studio-table-frame',
        role: 'region',
        tabIndex: 0,
        'aria-label': 'Permission matrix',
        style: FRAME_STYLE,
      },
      createElement(
        'table',
        null,
        createElement('caption', null, 'What each role can do'),
        createElement(
          'thead',
          null,
          createElement(
            'tr',
            null,
            createElement('th', { scope: 'col' }, 'Action'),
            createElement('th', { scope: 'col' }, 'Owner'),
            createElement('th', { scope: 'col' }, 'Editor'),
            createElement('th', { scope: 'col' }, 'Viewer'),
          ),
        ),
        createElement(
          'tbody',
          null,
          ...rows.map((row) =>
            createElement(
              'tr',
              { key: row.action },
              createElement(
                'th',
                { scope: 'row' },
                row.label,
                ' ',
                createElement('code', null, row.action),
              ),
              createElement('td', { style: CELL_STYLE }, yesNo(row.owner)),
              createElement('td', { style: CELL_STYLE }, yesNo(row.editor)),
              createElement('td', { style: CELL_STYLE }, yesNo(row.viewer)),
            ),
          ),
        ),
      ),
    ),
  );
}
