/**
 * My sessions screen (WF-2.3 sessions tab, S2g PR13): read-only table of the signed-in member's own
 * sessions. Pure: no next/*, no hooks, so the server page can render it and tests can call it. It shows
 * a coarse device label and two times only. No id, token, hash, IP, GitHub field and no revoke control.
 */

import { createElement, type ReactNode } from 'react';

import type { MySessionRow } from '../server/auth/member-queries.ts';
import { formatLastSignIn } from './members-table.ts';

const LINK_STYLE = { display: 'inline-flex', alignItems: 'center', minHeight: '44px' } as const;
const DEVICE_STYLE = { overflowWrap: 'anywhere' } as const;

/** Coarse device label as stored (for example "Browser on macOS"); a missing or blank label reads "Unknown device". */
export function deviceLabel(label: string | null): string {
  return label === null || label.trim() === '' ? 'Unknown device' : label;
}

function timeCell(value: Date): ReactNode {
  if (Number.isNaN(value.getTime())) return formatLastSignIn(value);
  return createElement('time', { dateTime: value.toISOString() }, formatLastSignIn(value));
}

/** Keyed by position: rows carry no id, so nothing from the database reaches a React key or prop. */
function sessionRow(row: MySessionRow, index: number): ReactNode {
  return createElement(
    'tr',
    { key: index },
    createElement('th', { scope: 'row', style: DEVICE_STYLE }, deviceLabel(row.uaLabel)),
    createElement('td', null, timeCell(row.createdAt)),
    createElement('td', null, timeCell(row.lastSeenAt)),
  );
}

export type SessionsTableProps = {
  rows: MySessionRow[];
  /** True only when more sessions exist than are listed (listMySessions reads one extra row to know). */
  capped: boolean;
};

/**
 * Lists the member's active sessions. Columns: device, started, last used. The first column is the
 * row header. When the list is capped, a polite status line says so on screen. An empty list gets fixed
 * copy and no table.
 */
export function SessionsTable({ rows, capped }: SessionsTableProps): ReactNode {
  const header = [
    createElement('h1', { key: 'h1' }, 'My sessions'),
    createElement('p', { key: 'intro' }, 'Browsers where you are signed in to Studio. Read only.'),
  ];
  if (capped) {
    header.push(
      createElement(
        'p',
        { key: 'capped', role: 'status' },
        'Only the 50 most recent sessions are listed. Older sessions are not shown.',
      ),
    );
  }
  if (rows.length === 0) {
    return createElement(
      'div',
      null,
      ...header,
      createElement('p', { key: 'empty' }, 'No active sessions.'),
      createElement('p', { key: 'home' }, createElement('a', { href: '/', style: LINK_STYLE }, 'Back to Studio home')),
    );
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
        'aria-label': 'My sessions table',
      },
      createElement(
        'table',
        null,
        createElement('caption', null, 'Your active sessions'),
        createElement(
          'thead',
          null,
          createElement(
            'tr',
            null,
            createElement('th', { scope: 'col' }, 'Device'),
            createElement('th', { scope: 'col' }, 'Started'),
            createElement('th', { scope: 'col' }, 'Last used'),
          ),
        ),
        createElement('tbody', null, ...rows.map((row, index) => sessionRow(row, index))),
      ),
    ),
  );
}
