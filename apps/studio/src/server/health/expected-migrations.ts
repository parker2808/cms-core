/**
 * Migration directory names the health check expects to be finished. Frozen by hand: a test
 * compares this list with prisma/migrations, so a new migration without an update fails the gate.
 * No runtime filesystem read, because Vercel file tracing may omit prisma/.
 */
export const EXPECTED_MIGRATION_NAMES: readonly string[] = Object.freeze([
  '20261210000000_s2d_auth_ops_initial',
  '20261223000000_s3b_project_channel',
  '20261224000000_s4_draft',
  '20261225000000_s5_release',
  '20261226000000_s6_delivery',
]);
