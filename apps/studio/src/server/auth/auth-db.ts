export type { StudioDb, StudioTx } from '../db/index.ts';

/** Prefer {@link StudioDb}; kept for gradual call-site naming. */
export type AuthDb = import('../db/index.ts').StudioDb;