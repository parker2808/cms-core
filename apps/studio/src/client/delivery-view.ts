/**
 * View types for the delivery token screen (S6 U1, WF-9.1). The server builds these from the service reads
 * (src/server/projects/delivery-screen.ts); the client renders them. Plain data only: dates are already text, and no
 * field can hold a token, a hash or a secret. Nothing here imports next/*, the server or a browser API.
 */

/** A token is flagged for rotation once it is this old and still active (P9.2). */
export const ROTATE_HINT_DAYS = 180;

export type DeliveryTokenRow = {
  id: string;
  label: string;
  prefix: string;
  /** "All channels" or the one channel the token may read. */
  channel: string;
  /** Formatted creation time (UTC). */
  created: string;
  /** "Never" or the formatted time of the last successful read. */
  lastUsed: string;
  /** The package version the project reported, or "Not reported". */
  packageVersion: string;
  active: boolean;
  /** Formatted revoke time for a revoked token, else null. */
  revoked: string | null;
  /** True for an active token older than ROTATE_HINT_DAYS. */
  rotateHint: boolean;
};

export type DeliveryAddress = {
  channel: string;
  /** Path only: the page never shows a host name it does not know. */
  path: string;
};

export type DeliveryChooserItem = {
  key: string;
  name: string;
  archived: boolean;
  href: string;
};

export type DeliveryScreenView =
  | {
      kind: 'message';
      state: 'not-available' | 'not-found';
      message: string;
      backHref: string;
      backLabel: string;
    }
  | {
      kind: 'chooser';
      projects: DeliveryChooserItem[];
      /** Link to the next page; its label names the last project shown on this page. Null when there is no next page. */
      next: { href: string; label: string } | null;
      /** Link back to the first page; null on the first page. */
      firstPageHref: string | null;
    }
  | {
      kind: 'project';
      key: string;
      name: string;
      archived: boolean;
      /** The cap on active tokens per project (S6 P5). */
      limit: number;
      activeCount: number;
      /** Channel names for the create dialog's channel choice, in project order. */
      channels: string[];
      addresses: DeliveryAddress[];
      tokens: DeliveryTokenRow[];
    };
