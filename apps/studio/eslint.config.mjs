import eslint from '@eslint/js';
import eslintConfigPrettier from 'eslint-config-prettier';
import simpleImportSort from 'eslint-plugin-simple-import-sort';
import tseslint from 'typescript-eslint';

const AUTH_SESSION_SCOPE = [
  'app/api/auth/**/*.{ts,tsx}',
  'src/server/auth/**/*.{ts,tsx}',
  'src/server/http/**/*.{ts,tsx}',
  'src/server/audit/**/*.{ts,tsx}',
  'src/server/ratelimit/**/*.{ts,tsx}',
];

const AUDIT_WIDE_SCOPE = ['app/**/*.{ts,tsx}', 'src/**/*.{ts,tsx}'];

const AUDIT_WIDE_IGNORES = [
  'src/generated/**',
  'app/api/auth/**',
  'src/server/auth/**',
  'src/server/http/**',
  'src/server/db/**',
  'src/server/audit/**',
  'src/server/ratelimit/**',
];

const AUDIT_APPEND_ONLY_MESSAGE =
  'AuditLog and AuditIp are append-only in application code; use audit-repository append and retention helpers.';

const RAW_SQL_MESSAGE =
  'Raw SQL must not touch AuditLog, AuditIp, or RateLimitBucket (use approved helpers only).';

const NO_STDIO_OR_CONSOLE_MESSAGE =
  'Auth and session paths must not use console or direct process stdio (use structured-log outside these paths).';

const AUDIT_LOG_IP_MODEL = /^(auditLog|auditIp)$/;
const RATE_LIMIT_MODEL = /^rateLimitBucket$/;
const DB_HANDLE_NAMES = /^(db|tx|client)$/;

// Dynamic import() of stdio modules. esquery regex literals cannot contain "/", so escape it.
const STDIO_DYNAMIC_SRC = '^((node:)?(console|fs(/promises)?|util|module|process))$';

const STDIO_SYNTAX_SELECTORS = [
  {
    selector: 'VariableDeclarator > MemberExpression[object.name="console"]',
    message: NO_STDIO_OR_CONSOLE_MESSAGE,
  },
  {
    selector:
      'VariableDeclarator[id.type="ObjectPattern"] > MemberExpression[object.name="console"]',
    message: NO_STDIO_OR_CONSOLE_MESSAGE,
  },
  {
    selector:
      'MemberExpression[object.object.name="process"][object.property.name="stdout"][property.name="write"]',
    message: NO_STDIO_OR_CONSOLE_MESSAGE,
  },
  {
    selector:
      'MemberExpression[object.object.name="process"][object.property.name="stderr"][property.name="write"]',
    message: NO_STDIO_OR_CONSOLE_MESSAGE,
  },
  {
    selector: 'MemberExpression[property.name="write"][object.property.name="stdout"]',
    message: NO_STDIO_OR_CONSOLE_MESSAGE,
  },
  {
    selector: 'MemberExpression[property.name="write"][object.property.name="stderr"]',
    message: NO_STDIO_OR_CONSOLE_MESSAGE,
  },
  {
    selector: 'CallExpression[callee.property.name="emitWarning"]',
    message: NO_STDIO_OR_CONSOLE_MESSAGE,
  },
  {
    selector: 'CallExpression[callee.property.name="debuglog"]',
    message: NO_STDIO_OR_CONSOLE_MESSAGE,
  },
  {
    selector: 'MemberExpression[object.name="globalThis"][property.name="console"]',
    message: NO_STDIO_OR_CONSOLE_MESSAGE,
  },
  {
    selector: 'MemberExpression[object.name="window"][property.name="console"]',
    message: NO_STDIO_OR_CONSOLE_MESSAGE,
  },
  {
    selector:
      'CallExpression[callee.property.name=/^(log|info|warn|error|debug)$/][callee.object.property.name="console"]',
    message: NO_STDIO_OR_CONSOLE_MESSAGE,
  },
  {
    selector: `ImportExpression[source.value=/${STDIO_DYNAMIC_SRC.replaceAll('/', '\\u002F')}/i]`,
    message: NO_STDIO_OR_CONSOLE_MESSAGE,
  },
];

const AUDIT_MUTATION_OPS = /^(update|updateMany|delete|deleteMany|upsert|create|createMany)$/;

function auditCallSelectors(modelPattern, opsPattern, message = AUDIT_APPEND_ONLY_MESSAGE) {
  return [
    {
      selector: `CallExpression[callee.property.name=${opsPattern}][callee.object.property.name=${modelPattern}]`,
      message,
    },
    {
      selector: `CallExpression[callee.property.name=${opsPattern}][callee.object.name=${modelPattern}]`,
      message,
    },
    {
      selector: `CallExpression[callee.property.name=${opsPattern}][callee.object.type="MemberExpression"][callee.object.property.name=${modelPattern}]`,
      message,
    },
    {
      selector: `CallExpression[callee.property.name=${opsPattern}][callee.object.computed=true][callee.object.property.type="Literal"][callee.object.property.value=${modelPattern}]`,
      message,
    },
  ];
}

const AUDIT_COMPUTED_CALL_GUARDS = [
  {
    selector: `CallExpression[callee.property.name=${AUDIT_MUTATION_OPS}][callee.object.object.name=${DB_HANDLE_NAMES}][callee.object.computed=true]`,
    message: AUDIT_APPEND_ONLY_MESSAGE,
  },
  {
    selector: `CallExpression[callee.property.name=${AUDIT_MUTATION_OPS}][callee.object.computed=true][callee.object.property.type="Identifier"]`,
    message: AUDIT_APPEND_ONLY_MESSAGE,
  },
  {
    selector: `CallExpression[callee.computed=true][callee.object.property.name=/^(auditLog|auditIp|rateLimitBucket)$/]`,
    message: AUDIT_APPEND_ONLY_MESSAGE,
  },
  {
    selector: `CallExpression[callee.computed=true][callee.object.type="MemberExpression"][callee.object.property.name=/^(auditLog|auditIp|rateLimitBucket)$/]`,
    message: AUDIT_APPEND_ONLY_MESSAGE,
  },
];

const AUDIT_MODEL_NAMES = /^(auditLog|auditIp|rateLimitBucket)$/;
const RAW_PRISMA_METHOD_NAMES = /^(\$executeRaw|\$queryRaw|\$executeRawUnsafe|\$queryRawUnsafe)$/;

const AUDIT_ALIAS_MEMBER_GUARDS = [
  {
    selector: `VariableDeclarator > MemberExpression[object.name=${DB_HANDLE_NAMES}][property.name=${AUDIT_MODEL_NAMES}]`,
    message: AUDIT_APPEND_ONLY_MESSAGE,
  },
  {
    selector:
      'VariableDeclarator > MemberExpression[object.property.name=/^(auditLog|auditIp|rateLimitBucket)$/][property.name=/^(update|updateMany|delete|deleteMany|upsert|create|createMany)$/]',
    message: AUDIT_APPEND_ONLY_MESSAGE,
  },
];

const AUDIT_DESTRUCTURE_GUARDS = [
  {
    selector: `VariableDeclarator > ObjectPattern > Property[key.name=${AUDIT_MODEL_NAMES}]`,
    message: AUDIT_APPEND_ONLY_MESSAGE,
  },
  {
    selector: `VariableDeclarator > ObjectPattern > Property[key.value=${AUDIT_MODEL_NAMES}]`,
    message: AUDIT_APPEND_ONLY_MESSAGE,
  },
  {
    selector: `AssignmentExpression > ObjectPattern > Property[key.name=${AUDIT_MODEL_NAMES}]`,
    message: AUDIT_APPEND_ONLY_MESSAGE,
  },
  {
    selector: `VariableDeclarator > ObjectPattern > Property[key.name=${RAW_PRISMA_METHOD_NAMES}]`,
    message: RAW_SQL_MESSAGE,
  },
  {
    selector: `AssignmentExpression > ObjectPattern > Property[key.name=${RAW_PRISMA_METHOD_NAMES}]`,
    message: RAW_SQL_MESSAGE,
  },
];

const AUDIT_NESTED_BRACKET_GUARDS = [
  {
    selector:
      'CallExpression[callee.computed=true][callee.property.value=/^(update|updateMany|delete|deleteMany|upsert|create|createMany)$/][callee.object.computed=true][callee.object.property.value=/^(auditLog|auditIp|rateLimitBucket)$/]',
    message: AUDIT_APPEND_ONLY_MESSAGE,
  },
  {
    selector:
      'CallExpression[callee.object.object.computed=true][callee.object.object.property.value=/^(auditLog|auditIp|rateLimitBucket)$/][callee.object.computed=true][callee.object.property.value=/^(update|updateMany|delete|deleteMany|upsert|create|createMany)$/]',
    message: AUDIT_APPEND_ONLY_MESSAGE,
  },
  {
    selector:
      'MemberExpression[object.computed=true][object.property.value=/^(auditLog|auditIp|rateLimitBucket)$/][property.name=/^(update|updateMany|delete|deleteMany|upsert|create|createMany)$/]',
    message: AUDIT_APPEND_ONLY_MESSAGE,
  },
  {
    selector:
      'MemberExpression[object.property.name=/^(auditLog|auditIp|rateLimitBucket)$/][computed=true][property.value=/^(update|updateMany|delete|deleteMany|upsert|create|createMany)$/]',
    message: AUDIT_APPEND_ONLY_MESSAGE,
  },
];

const AUDIT_ALIAS_GUARDS = [...AUDIT_ALIAS_MEMBER_GUARDS, ...AUDIT_DESTRUCTURE_GUARDS];

const AUDIT_PRISMA_EXTENDS = [
  {
    selector: 'MemberExpression[property.name="$extends"]',
    message: AUDIT_APPEND_ONLY_MESSAGE,
  },
];

const RAW_SQL_ALL = [
  // S5 P4 review: the Unsafe tagged forms are refused everywhere RAW_SQL_ALL applies (no existing selector covers
  // the non-computed tagged form; the computed one stays below).
  {
    selector: 'TaggedTemplateExpression[tag.property.name=/^(\\$executeRawUnsafe|\\$queryRawUnsafe)$/]',
    message: RAW_SQL_MESSAGE,
  },
  {
    selector: 'TaggedTemplateExpression[tag.name=/^(\\$executeRawUnsafe|\\$queryRawUnsafe)$/]',
    message: RAW_SQL_MESSAGE,
  },
  {
    selector: 'TaggedTemplateExpression[tag.property.name="$executeRaw"]',
    message: RAW_SQL_MESSAGE,
  },
  {
    selector: 'TaggedTemplateExpression[tag.property.name="$queryRaw"]',
    message: RAW_SQL_MESSAGE,
  },
  {
    selector: 'TaggedTemplateExpression[tag.object.property.name="$executeRaw"]',
    message: RAW_SQL_MESSAGE,
  },
  {
    selector: 'TaggedTemplateExpression[tag.object.property.name="$queryRaw"]',
    message: RAW_SQL_MESSAGE,
  },
  {
    selector: 'TaggedTemplateExpression[tag.name="$executeRaw"]',
    message: RAW_SQL_MESSAGE,
  },
  {
    selector: 'TaggedTemplateExpression[tag.name="$queryRaw"]',
    message: RAW_SQL_MESSAGE,
  },
  {
    selector:
      'TaggedTemplateExpression[tag.computed=true][tag.property.value="$executeRaw"]',
    message: RAW_SQL_MESSAGE,
  },
  {
    selector:
      'TaggedTemplateExpression[tag.computed=true][tag.property.value="$queryRaw"]',
    message: RAW_SQL_MESSAGE,
  },
  {
    selector:
      'TaggedTemplateExpression[tag.object.computed=true][tag.object.property.value="$executeRaw"]',
    message: RAW_SQL_MESSAGE,
  },
  {
    selector:
      'TaggedTemplateExpression[tag.object.computed=true][tag.object.property.value="$queryRaw"]',
    message: RAW_SQL_MESSAGE,
  },
  {
    selector: 'CallExpression[callee.property.name="$executeRaw"]',
    message: RAW_SQL_MESSAGE,
  },
  {
    selector: 'CallExpression[callee.property.name="$queryRaw"]',
    message: RAW_SQL_MESSAGE,
  },
  {
    selector: 'CallExpression[callee.property.name="$executeRawUnsafe"]',
    message: RAW_SQL_MESSAGE,
  },
  {
    selector: 'CallExpression[callee.property.name="$queryRawUnsafe"]',
    message: RAW_SQL_MESSAGE,
  },
  {
    selector: 'CallExpression[callee.type="Identifier"][callee.name="$executeRaw"]',
    message: RAW_SQL_MESSAGE,
  },
  {
    selector: 'CallExpression[callee.type="Identifier"][callee.name="$queryRaw"]',
    message: RAW_SQL_MESSAGE,
  },
  {
    selector: 'CallExpression[callee.type="Identifier"][callee.name="$executeRawUnsafe"]',
    message: RAW_SQL_MESSAGE,
  },
  {
    selector: 'CallExpression[callee.type="Identifier"][callee.name="$queryRawUnsafe"]',
    message: RAW_SQL_MESSAGE,
  },
  {
    selector: `VariableDeclarator > MemberExpression[object.name=${DB_HANDLE_NAMES}][property.name=${RAW_PRISMA_METHOD_NAMES}]`,
    message: RAW_SQL_MESSAGE,
  },
  {
    selector: 'TaggedTemplateExpression[tag.object.name="Prisma"][tag.property.name="sql"]',
    message: RAW_SQL_MESSAGE,
  },
  {
    selector: 'CallExpression[callee.object.name="Prisma"][callee.property.name=/^(sql|raw|join)$/]',
    message: RAW_SQL_MESSAGE,
  },
  {
    selector: 'MemberExpression[object.name="Prisma"][property.name=/^(sql|raw|join)$/]',
    message: RAW_SQL_MESSAGE,
  },
  {
    selector:
      'CallExpression[callee.computed=true][callee.property.type="Literal"][callee.property.value=/^(\\$executeRaw|\\$queryRaw|\\$executeRawUnsafe|\\$queryRawUnsafe)$/]',
    message: RAW_SQL_MESSAGE,
  },
  {
    selector:
      'CallExpression[callee.computed=true][callee.property.type="TemplateLiteral"][callee.property.quasis.0.value.raw=/^(\\$executeRaw|\\$queryRaw|\\$executeRawUnsafe|\\$queryRawUnsafe)$/]',
    message: RAW_SQL_MESSAGE,
  },
  {
    selector:
      'CallExpression[callee.object.name=/^(db|tx|client)$/][callee.computed=true][callee.property.type="Literal"][callee.property.value=/^(\\$executeRaw|\\$queryRaw|\\$executeRawUnsafe|\\$queryRawUnsafe)$/]',
    message: RAW_SQL_MESSAGE,
  },
  {
    selector:
      'CallExpression[callee.object.name=/^(db|tx|client)$/][callee.computed=true][callee.property.type="TemplateLiteral"][callee.property.quasis.0.value.raw=/^(\\$executeRaw|\\$queryRaw|\\$executeRawUnsafe|\\$queryRawUnsafe)$/]',
    message: RAW_SQL_MESSAGE,
  },
  {
    selector:
      'TaggedTemplateExpression[tag.computed=true][tag.property.type="Literal"][tag.property.value=/^(\\$executeRaw|\\$queryRaw)$/]',
    message: RAW_SQL_MESSAGE,
  },
  {
    selector:
      'TaggedTemplateExpression[tag.computed=true][tag.property.type="TemplateLiteral"][tag.property.quasis.0.value.raw=/^(\\$executeRaw|\\$queryRaw)$/]',
    message: RAW_SQL_MESSAGE,
  },
  {
    selector:
      'TaggedTemplateExpression[tag.computed=true][tag.property.value=/^(\\$executeRawUnsafe|\\$queryRawUnsafe)$/]',
    message: RAW_SQL_MESSAGE,
  },
  {
    selector:
      'TaggedTemplateExpression[tag.object.name=/^(db|tx|client)$/][tag.computed=true][tag.property.type="Literal"][tag.property.value=/^(\\$executeRaw|\\$queryRaw|\\$executeRawUnsafe|\\$queryRawUnsafe)$/]',
    message: RAW_SQL_MESSAGE,
  },
  {
    selector:
      'TaggedTemplateExpression[tag.object.name=/^(db|tx|client)$/][tag.computed=true][tag.property.type="TemplateLiteral"][tag.property.quasis.0.value.raw=/^(\\$executeRaw|\\$queryRaw|\\$executeRawUnsafe|\\$queryRawUnsafe)$/]',
    message: RAW_SQL_MESSAGE,
  },
];

const AUDIT_MODEL_AND_ALIAS_GUARDS = [
  ...auditCallSelectors(AUDIT_LOG_IP_MODEL, AUDIT_MUTATION_OPS),
  ...auditCallSelectors(RATE_LIMIT_MODEL, AUDIT_MUTATION_OPS),
  ...AUDIT_COMPUTED_CALL_GUARDS,
  ...AUDIT_NESTED_BRACKET_GUARDS,
  ...AUDIT_ALIAS_GUARDS,
  ...AUDIT_PRISMA_EXTENDS,
];

const AUDIT_LOG_IP_GUARDS = [...AUDIT_MODEL_AND_ALIAS_GUARDS, ...RAW_SQL_ALL];

const TYPE_SAFETY_GUARDS = [
  {
    selector: 'TSAsExpression > TSUnknownKeyword',
    message: 'Do not cast through unknown; narrow types explicitly.',
  },
  {
    selector:
      'CallExpression[callee.object.name="Reflect"][callee.property.name=/^(get|apply|construct)$/]',
    message: 'Reflect access to StudioDb-like objects is forbidden (use typed delegates).',
  },
];

const AUDIT_WIDE_APP_SRC_GUARDS = [
  ...AUDIT_MODEL_AND_ALIAS_GUARDS,
  ...RAW_SQL_ALL,
  ...TYPE_SAFETY_GUARDS,
];

const AUDIT_LOG_IP_NO_CREATE = [
  ...auditCallSelectors(AUDIT_LOG_IP_MODEL, /^(update|updateMany|delete|deleteMany|upsert|createMany)$/),
  ...auditCallSelectors(
    'auditIp',
    /^(update|updateMany|delete|deleteMany|upsert|createMany)$/,
  ),
  ...auditCallSelectors(RATE_LIMIT_MODEL, AUDIT_MUTATION_OPS),
  ...AUDIT_COMPUTED_CALL_GUARDS,
  ...AUDIT_NESTED_BRACKET_GUARDS,
  ...AUDIT_ALIAS_GUARDS,
  ...AUDIT_PRISMA_EXTENDS,
];

const AUDIT_RETENTION_GUARDS = [
  ...auditCallSelectors('auditLog', AUDIT_MUTATION_OPS),
  ...auditCallSelectors('auditIp', /^(update|updateMany|delete|upsert|create|createMany)$/),
  ...auditCallSelectors(RATE_LIMIT_MODEL, AUDIT_MUTATION_OPS),
  ...AUDIT_COMPUTED_CALL_GUARDS,
  ...AUDIT_NESTED_BRACKET_GUARDS,
  ...AUDIT_ALIAS_GUARDS,
  ...AUDIT_PRISMA_EXTENDS,
  ...RAW_SQL_ALL,
];

/** capability-handles.ts (J2a, J2b): every auditLog/auditIp/rateLimitBucket mutation banned except auditIp.deleteMany and rateLimitBucket.deleteMany. */
const CAPABILITY_MUTATION_OPS = /^(update|updateMany|delete|upsert|create|createMany)$/;
const CAPABILITY_HANDLE_GUARDS = [
  ...auditCallSelectors('auditLog', AUDIT_MUTATION_OPS),
  ...auditCallSelectors('auditIp', CAPABILITY_MUTATION_OPS),
  ...auditCallSelectors(RATE_LIMIT_MODEL, CAPABILITY_MUTATION_OPS),
  ...AUDIT_COMPUTED_CALL_GUARDS,
  ...AUDIT_NESTED_BRACKET_GUARDS,
  ...AUDIT_ALIAS_GUARDS,
  ...AUDIT_PRISMA_EXTENDS,
  ...RAW_SQL_ALL,
  ...STDIO_SYNTAX_SELECTORS,
  ...TYPE_SAFETY_GUARDS,
];

const SCOPED_NO_RESTRICTED_SYNTAX = [
  ...STDIO_SYNTAX_SELECTORS,
  ...AUDIT_LOG_IP_GUARDS,
  ...TYPE_SAFETY_GUARDS,
];

const OWNER_LOCK_FILE = 'src/server/db/owner-lock.ts';

const STUDIO_DB_MUTATION_GUARDS = [
  ...auditCallSelectors(AUDIT_LOG_IP_MODEL, AUDIT_MUTATION_OPS),
  ...auditCallSelectors(RATE_LIMIT_MODEL, AUDIT_MUTATION_OPS),
  ...AUDIT_COMPUTED_CALL_GUARDS,
  ...AUDIT_NESTED_BRACKET_GUARDS,
  ...AUDIT_ALIAS_GUARDS,
  ...AUDIT_PRISMA_EXTENDS,
];

const SCOPED_LINTER_OPTS = {
  noInlineConfig: true,
  reportUnusedDisableDirectives: 'error',
};

const SCOPED_STDIO_RULES = {
  'no-console': 'error',
  'no-restricted-globals': [
    'error',
    { name: 'console', message: NO_STDIO_OR_CONSOLE_MESSAGE },
  ],
  'no-restricted-properties': [
    'error',
    { object: 'globalThis', property: 'console', message: NO_STDIO_OR_CONSOLE_MESSAGE },
    { object: 'window', property: 'console', message: NO_STDIO_OR_CONSOLE_MESSAGE },
    { object: 'process', property: 'stdout', message: NO_STDIO_OR_CONSOLE_MESSAGE },
    { object: 'process', property: 'stderr', message: NO_STDIO_OR_CONSOLE_MESSAGE },
    {
      object: 'process.stdout',
      property: 'write',
      message: NO_STDIO_OR_CONSOLE_MESSAGE,
    },
    {
      object: 'process.stderr',
      property: 'write',
      message: NO_STDIO_OR_CONSOLE_MESSAGE,
    },
  ],
};

const PRIVILEGED_DB_SRC =
  '(^|/)db/((capability-handles|wrap-studio-db|studio-db-internal|remove-member-rows|move-latest-rows|release-lock|publish-lock|outbox-enqueue|channel-history-lock|delivery-token-lock)([.](ts|tsx|js|mjs))?$|testing(/|$))';
const PRISMA_GENERATED_SRC = '(^|/)generated/prisma(/|$)';

const AUTHJS_MESSAGE = 'Import Auth.js only via src/server/auth (ADR-13).';
const INTERNALS_MESSAGE =
  'Import Studio db capability and internal modules only from src/server/db/index.ts.';
const PRISMA_MESSAGE =
  'Import the narrowed StudioDb from src/server/db only; PrismaClient stays inside server/db factories.';

const PRIVILEGED_IMPORT_SRC = `(${PRIVILEGED_DB_SRC})|(${PRISMA_GENERATED_SRC})`;
const DB_INDEX_SRC = '(^|/)db(/index(\\.ts)?)?$';
const RECORDER_MESSAGE =
  'getOpsErrorRecorderDb is for src/server/releases/integrity.ts only (S5 P7, design R2.3).';
const BOUNDARY_MESSAGE =
  'Dynamic import() needs a literal specifier; Reflect and $parent access is forbidden in Studio source.';
const DYNAMIC_PRIVILEGED_MESSAGE =
  'Privileged Studio db internals and generated Prisma must not be imported dynamically.';

/** Syntax that bypasses import bans: non-literal import(), Reflect and $parent (dot, bracket, destructure). */
const BOUNDARY_GUARDS = [
  { selector: 'ImportExpression:not([source.type="Literal"])', message: BOUNDARY_MESSAGE },
  { selector: 'Identifier[name="Reflect"]', message: BOUNDARY_MESSAGE },
  { selector: 'MemberExpression > Literal.property[value="Reflect"]', message: BOUNDARY_MESSAGE },
  { selector: 'ObjectPattern > Property[key.value="Reflect"]', message: BOUNDARY_MESSAGE },
  { selector: 'MemberExpression[property.name="$parent"]', message: BOUNDARY_MESSAGE },
  { selector: 'MemberExpression > Literal.property[value="$parent"]', message: BOUNDARY_MESSAGE },
  { selector: 'ObjectPattern > Property[key.name="$parent"]', message: BOUNDARY_MESSAGE },
  { selector: 'ObjectPattern > Property[key.value="$parent"]', message: BOUNDARY_MESSAGE },
];

// S5 P7: the static recorder ban (importBans) cannot see import(), and a dynamic import of the db index reaches the
// recorder through its module namespace. Literal import() of the db index is banned wherever the recorder is banned.
const DYNAMIC_RECORDER_MESSAGE =
  'Dynamic import() of the db index could reach getOpsErrorRecorderDb, which only src/server/releases/integrity.ts may use (S5 P7, design R2.3).';
const RECORDER_DYNAMIC_GUARDS = [
  {
    selector: `ImportExpression[source.value=/${DB_INDEX_SRC.replaceAll('/', '\\u002F')}/i]`,
    message: DYNAMIC_RECORDER_MESSAGE,
  },
];

// Literal import() of privileged db internals or generated Prisma, case-insensitive.
const DYNAMIC_PRIVILEGED_GUARDS = [
  {
    selector: `ImportExpression[source.value=/${PRIVILEGED_IMPORT_SRC.replaceAll('/', '\\u002F')}/i]`,
    message: DYNAMIC_PRIVILEGED_MESSAGE,
  },
  ...RECORDER_DYNAMIC_GUARDS,
];

// Health probe: RAW_SQL_ALL with the plain tagged $queryRaw selector narrowed to computed tags only;
// the non-computed form stays allowed and interpolated tags are banned below.
const HEALTH_PROBE_FILE = 'src/server/db/health-probe.ts';
const HEALTH_PROBE_RAW_SQL = RAW_SQL_ALL.map((guard) =>
  guard.selector === 'TaggedTemplateExpression[tag.property.name="$queryRaw"]'
    ? {
        ...guard,
        selector: 'TaggedTemplateExpression[tag.computed=true][tag.property.name="$queryRaw"]',
      }
    : guard,
);
const HEALTH_PROBE_GUARDS = [
  ...STDIO_SYNTAX_SELECTORS,
  ...STUDIO_DB_MUTATION_GUARDS,
  ...TYPE_SAFETY_GUARDS,
  ...BOUNDARY_GUARDS,
  ...DYNAMIC_PRIVILEGED_GUARDS,
  ...HEALTH_PROBE_RAW_SQL,
  {
    selector: 'TaggedTemplateExpression[quasi.expressions.length>0]',
    message: 'Health probe SQL takes no values: use fixed literal tagged templates only.',
  },
];

// Project lock: the one raw form allowed is tagged $queryRaw on the `tx` handle, with interpolations
// limited by allow-list to plain identifiers and member expressions. Every other raw form stays
// banned, including $queryRaw on any other handle. This is a guard against accidents, not a
// barrier against a deliberate bypass.
const PROJECT_LOCK_FILE = 'src/server/db/project-lock.ts';
// S3 P16a: the move-latest helper has its own narrow raw-SQL block (S5 P4): tagged $queryRaw and tagged
// $executeRaw on `tx` only. It is not added to PROJECT_LOCK_GUARDS, which project-lock.ts and draft-lock.ts share.
const MOVE_LATEST_ROWS_FILE = 'src/server/db/move-latest-rows.ts';
// S6 P7: the Outbox enqueue and the channel history seed. Each is a narrow tagged-raw block on `tx`, the same
// guards as move-latest-rows.ts. The enqueue is the only Outbox writer; nothing else in src runs raw SQL on Outbox.
const OUTBOX_ENQUEUE_FILE = 'src/server/db/outbox-enqueue.ts';
// S6 P9: the drain's statements. Same guard set as the enqueue: `tx` raw forms only, no value imports; the limits are
// passed in by the capability handle.
const OUTBOX_CLAIM_FILE = 'src/server/db/outbox-claim.ts';
const CHANNEL_HISTORY_LOCK_FILE = 'src/server/db/channel-history-lock.ts';
// S6 P8: the ProjectWebhook row lock, one tagged $queryRaw FOR UPDATE on `tx` with an identifier interpolation. The
// webhook writes are Prisma delegate calls on the transaction; nothing else runs raw SQL on ProjectWebhook.
const WEBHOOK_LOCK_FILE = 'src/server/db/webhook-lock.ts';
// S6 P5: the active delivery-token count (cap of 10). The same narrow block: one tagged $queryRaw on `tx`, a locking SELECT.
const DELIVERY_TOKEN_LOCK_FILE = 'src/server/db/delivery-token-lock.ts';
// S6 P8 (review P2 of dd184e5): the test-send limit's locking read of the AuditLog rows. One tagged $queryRaw FOR UPDATE on
// `tx`, identifier interpolations only. Read-only: it never writes AuditLog.
const WEBHOOK_TEST_LOCK_FILE = 'src/server/db/webhook-test-lock.ts';
// S4 P7 fix: the draft lock helper, the same narrow block (tagged $queryRaw on `tx` only; no other raw form).
const DRAFT_LOCK_FILE = 'src/server/db/draft-lock.ts';
const PROJECT_LOCK_VALUE_IMPORT_MESSAGE =
  'Project lock: only `import type` is allowed here; a value import could bring in Prisma.raw or other raw helpers.';
const PROJECT_LOCK_INTERPOLATION_MESSAGE =
  'Project lock: a tagged SQL interpolation must be a plain identifier or member expression (allow-list).';
const PROJECT_LOCK_MEMBER_MESSAGE =
  'Project lock: members inside a tagged SQL interpolation take identifiers, literals, or member expressions only.';
const PROJECT_LOCK_MODULE_GRAPH_MESSAGE =
  'Project lock: no dynamic import() and no `export ... from`; the module graph stays static and visible.';
const PROJECT_LOCK_RAW_SQL = [
  ...RAW_SQL_ALL.filter(
    (guard) => guard.selector !== 'TaggedTemplateExpression[tag.property.name="$queryRaw"]',
  ),
  {
    selector: 'TaggedTemplateExpression[tag.property.name="$queryRaw"]:not([tag.object.name="tx"])',
    message: RAW_SQL_MESSAGE,
  },
  // Assignment-aliased raw methods (`q = tx.$executeRaw`); the declarator form is in RAW_SQL_ALL.
  {
    selector:
      'AssignmentExpression > MemberExpression[property.name=/^(\\$executeRaw|\\$queryRaw|\\$executeRawUnsafe|\\$queryRawUnsafe)$/]',
    message: RAW_SQL_MESSAGE,
  },
];
// Syntax rules shared by the narrow raw-SQL blocks (project lock, draft lock, move-latest rows).
const NARROW_RAW_SQL_SYNTAX = [
  {
    selector: 'ImportDeclaration:not([importKind="type"])',
    message: PROJECT_LOCK_VALUE_IMPORT_MESSAGE,
  },
  // Allow-list at the interpolation: the expression must be a plain Identifier or MemberExpression.
  // Any other node type is banned, including logical, ternary, call, new, non-null and as-casts.
  {
    selector:
      'TaggedTemplateExpression > TemplateLiteral > :not(TemplateElement):not(Identifier):not(MemberExpression)',
    message: PROJECT_LOCK_INTERPOLATION_MESSAGE,
  },
  // Allow-list inside a member expression that sits in an interpolation: object and property must
  // each be an Identifier, Literal or MemberExpression. Stops `f(x).y` and `x[f(y)]` from passing.
  {
    selector:
      'TaggedTemplateExpression > TemplateLiteral MemberExpression > :not(Identifier):not(MemberExpression):not(Literal)',
    message: PROJECT_LOCK_MEMBER_MESSAGE,
  },
  // Module graph: no dynamic import() of any module and no re-export from another module.
  {
    selector: 'ImportExpression',
    message: PROJECT_LOCK_MODULE_GRAPH_MESSAGE,
  },
  {
    selector: 'ExportNamedDeclaration[source]',
    message: PROJECT_LOCK_MODULE_GRAPH_MESSAGE,
  },
  {
    selector: 'ExportAllDeclaration',
    message: PROJECT_LOCK_MODULE_GRAPH_MESSAGE,
  },
];
const PROJECT_LOCK_GUARDS = [
  ...STDIO_SYNTAX_SELECTORS,
  ...STUDIO_DB_MUTATION_GUARDS,
  ...TYPE_SAFETY_GUARDS,
  ...BOUNDARY_GUARDS,
  ...DYNAMIC_PRIVILEGED_GUARDS,
  ...PROJECT_LOCK_RAW_SQL,
  ...NARROW_RAW_SQL_SYNTAX,
];

// S5 P4 (design R1.1): the move-latest helper runs one tagged $executeRaw UPDATE, on `tx` only. Every other raw
// form stays banned, including the Unsafe tagged forms (refused by RAW_SQL_ALL).
const MOVE_LATEST_ROWS_RAW_SQL = [
  ...RAW_SQL_ALL.filter(
    (guard) =>
      guard.selector !== 'TaggedTemplateExpression[tag.property.name="$queryRaw"]' &&
      guard.selector !== 'TaggedTemplateExpression[tag.property.name="$executeRaw"]',
  ),
  {
    selector: 'TaggedTemplateExpression[tag.property.name="$queryRaw"]:not([tag.object.name="tx"])',
    message: RAW_SQL_MESSAGE,
  },
  {
    selector: 'TaggedTemplateExpression[tag.property.name="$executeRaw"]:not([tag.object.name="tx"])',
    message: RAW_SQL_MESSAGE,
  },
  // Assignment-aliased raw methods (`q = tx.$executeRaw`); the declarator form is in RAW_SQL_ALL.
  {
    selector:
      'AssignmentExpression > MemberExpression[property.name=/^(\\$executeRaw|\\$queryRaw|\\$executeRawUnsafe|\\$queryRawUnsafe)$/]',
    message: RAW_SQL_MESSAGE,
  },
];
// S5 P4 review, round 2: owner-lock.ts had no raw-SQL rules at all. Its one legitimate form is the tagged $queryRaw
// read on `tx`; every other raw form, the Unsafe tagged and call forms included, is refused by RAW_SQL_ALL.
const OWNER_LOCK_RAW_SQL = [
  ...RAW_SQL_ALL.filter(
    (guard) => guard.selector !== 'TaggedTemplateExpression[tag.property.name="$queryRaw"]',
  ),
  {
    selector: 'TaggedTemplateExpression[tag.property.name="$queryRaw"]:not([tag.object.name="tx"])',
    message: RAW_SQL_MESSAGE,
  },
  {
    selector:
      'AssignmentExpression > MemberExpression[property.name=/^(\\$executeRaw|\\$queryRaw|\\$executeRawUnsafe|\\$queryRawUnsafe)$/]',
    message: RAW_SQL_MESSAGE,
  },
];
const MOVE_LATEST_ROWS_GUARDS = [
  ...STDIO_SYNTAX_SELECTORS,
  ...STUDIO_DB_MUTATION_GUARDS,
  ...TYPE_SAFETY_GUARDS,
  ...BOUNDARY_GUARDS,
  ...DYNAMIC_PRIVILEGED_GUARDS,
  ...MOVE_LATEST_ROWS_RAW_SQL,
  ...NARROW_RAW_SQL_SYNTAX,
];

// S5 P5: the release head and release-row helper (tagged $queryRaw and tagged $executeRaw on `tx` only; the head
// insert and update are the only writes). Its own block: the head helper's raw forms are not shared with other files.
const RELEASE_LOCK_FILE = 'src/server/db/release-lock.ts';
const RELEASE_LOCK_RAW_SQL = [
  ...RAW_SQL_ALL.filter(
    (guard) =>
      guard.selector !== 'TaggedTemplateExpression[tag.property.name="$queryRaw"]' &&
      guard.selector !== 'TaggedTemplateExpression[tag.property.name="$executeRaw"]',
  ),
  {
    selector: 'TaggedTemplateExpression[tag.property.name="$queryRaw"]:not([tag.object.name="tx"])',
    message: RAW_SQL_MESSAGE,
  },
  {
    selector: 'TaggedTemplateExpression[tag.property.name="$executeRaw"]:not([tag.object.name="tx"])',
    message: RAW_SQL_MESSAGE,
  },
  // Assignment-aliased raw methods (`q = tx.$executeRaw`); the declarator form is in RAW_SQL_ALL.
  {
    selector:
      'AssignmentExpression > MemberExpression[property.name=/^(\\$executeRaw|\\$queryRaw|\\$executeRawUnsafe|\\$queryRawUnsafe)$/]',
    message: RAW_SQL_MESSAGE,
  },
];
const RELEASE_LOCK_GUARDS = [
  ...STDIO_SYNTAX_SELECTORS,
  ...STUDIO_DB_MUTATION_GUARDS,
  ...TYPE_SAFETY_GUARDS,
  ...BOUNDARY_GUARDS,
  ...DYNAMIC_PRIVILEGED_GUARDS,
  ...RELEASE_LOCK_RAW_SQL,
  ...NARROW_RAW_SQL_SYNTAX,
];

// S5 P5: the publish locking reads (projects, latest channels, drafts). Tagged $queryRaw on `tx` only, no write form.
const PUBLISH_LOCK_FILE = 'src/server/db/publish-lock.ts';
const PUBLISH_LOCK_RAW_SQL = [
  ...RAW_SQL_ALL.filter(
    (guard) => guard.selector !== 'TaggedTemplateExpression[tag.property.name="$queryRaw"]',
  ),
  {
    selector: 'TaggedTemplateExpression[tag.property.name="$queryRaw"]:not([tag.object.name="tx"])',
    message: RAW_SQL_MESSAGE,
  },
  // Assignment-aliased raw methods (`q = tx.$queryRaw`); the declarator form is in RAW_SQL_ALL.
  {
    selector:
      'AssignmentExpression > MemberExpression[property.name=/^(\\$executeRaw|\\$queryRaw|\\$executeRawUnsafe|\\$queryRawUnsafe)$/]',
    message: RAW_SQL_MESSAGE,
  },
];
const PUBLISH_LOCK_GUARDS = [
  ...STDIO_SYNTAX_SELECTORS,
  ...STUDIO_DB_MUTATION_GUARDS,
  ...TYPE_SAFETY_GUARDS,
  ...BOUNDARY_GUARDS,
  ...DYNAMIC_PRIVILEGED_GUARDS,
  ...PUBLISH_LOCK_RAW_SQL,
  ...NARROW_RAW_SQL_SYNTAX,
];

const STDIO_PATHS = [
  'node:console',
  'console',
  'node:process',
  'process',
  'node:fs',
  'fs',
  'node:fs/promises',
  'fs/promises',
  'node:util',
  'util',
  'node:module',
  'module',
].map((name) => ({ name, message: NO_STDIO_OR_CONSOLE_MESSAGE }));

const AUTHJS_PATHS = [
  { name: 'next-auth', message: AUTHJS_MESSAGE },
  { name: '@auth/core', message: AUTHJS_MESSAGE },
];

/** Sole producer of no-restricted-imports: each flag adds one ban family. */
function importBans({ stdio = false, authjs = false, prisma = false, internals = false, recorder = false }) {
  const paths = [];
  const patterns = [];
  if (stdio) paths.push(...STDIO_PATHS);
  if (recorder) {
    // S5 P7: the create-only OpsError recorder is handed out to the release integrity module only. This covers the
    // static imports; a literal import() of the db index is banned by RECORDER_DYNAMIC_GUARDS (DYNAMIC_PRIVILEGED_GUARDS).
    patterns.push({ regex: DB_INDEX_SRC, importNamePattern: '^getOpsErrorRecorderDb$', message: RECORDER_MESSAGE });
  }
  if (authjs) {
    paths.push(...AUTHJS_PATHS);
    patterns.push({ group: ['next-auth/*', '@auth/*'], message: AUTHJS_MESSAGE });
  }
  if (prisma) patterns.push({ regex: PRISMA_GENERATED_SRC, message: PRISMA_MESSAGE });
  if (internals) {
    patterns.push({ regex: PRIVILEGED_DB_SRC, message: INTERNALS_MESSAGE });
    patterns.push({
      group: ['**/test/**', '../test/**', '../../test/**'],
      message: 'Production source must not import from test.',
    });
  }
  return { 'no-restricted-imports': ['error', { paths, patterns }] };
}

const DELIVERY_IMPORT_MESSAGE =
  'The delivery route reads a bearer token only: no cookie, session, Auth.js, or request-wrapper import (S6 P6, design section 4).';

/** The general source bans plus the delivery-only ones. The returned object replaces the file block's rules. */
function deliveryImportBans() {
  const base = importBans({ authjs: true, prisma: true, internals: true, recorder: true });
  const options = base['no-restricted-imports'][1];
  return {
    'no-restricted-imports': [
      'error',
      {
        paths: [...options.paths, { name: 'next/headers', message: DELIVERY_IMPORT_MESSAGE }],
        patterns: [
          ...options.patterns,
          {
            group: ['**/server/auth/**', '**/server/http/**', '**/auth/**', '**/http/**', 'next/headers/*'],
            message: DELIVERY_IMPORT_MESSAGE,
          },
        ],
      },
    ],
  };
}

/** Rate limit service may upsert/deleteMany RateLimitBucket only. */
const RATE_LIMIT_SERVICE_GUARDS = [
  ...auditCallSelectors(AUDIT_LOG_IP_MODEL, AUDIT_MUTATION_OPS),
  ...auditCallSelectors(RATE_LIMIT_MODEL, /^(update|updateMany|delete|create|createMany)$/),
  ...AUDIT_COMPUTED_CALL_GUARDS,
  ...AUDIT_NESTED_BRACKET_GUARDS,
  ...AUDIT_ALIAS_GUARDS,
  ...AUDIT_PRISMA_EXTENDS,
  ...RAW_SQL_ALL,
  ...STDIO_SYNTAX_SELECTORS,
];

export default tseslint.config(
  {
    ignores: ['.next/**', 'node_modules/**', 'next-env.d.ts', 'src/generated/**'],
  },
  eslint.configs.recommended,
  tseslint.configs.recommended,
  {
    languageOptions: {
      parserOptions: { tsconfigRootDir: import.meta.dirname },
    },
  },
  {
    plugins: { 'simple-import-sort': simpleImportSort },
    rules: {
      'simple-import-sort/imports': 'error',
      'simple-import-sort/exports': 'error',
    },
  },
  {
    files: ['test/**/*.{ts,mjs}'],
    languageOptions: { globals: { console: 'readonly', process: 'readonly' } },
  },
  {
    files: AUTH_SESSION_SCOPE,
    ignores: [
      'src/server/audit/audit-repository.ts',
      'src/server/audit/audit-ip-retention.ts',
      'src/server/ratelimit/rate-limit-bucket.ts',
    ],
    linterOptions: SCOPED_LINTER_OPTS,
    rules: {
      ...SCOPED_STDIO_RULES,
      'no-restricted-syntax': [
        'error',
        ...SCOPED_NO_RESTRICTED_SYNTAX,
        ...BOUNDARY_GUARDS,
        ...DYNAMIC_PRIVILEGED_GUARDS,
      ],
    },
  },
  {
    files: AUDIT_WIDE_SCOPE,
    ignores: AUDIT_WIDE_IGNORES,
    linterOptions: SCOPED_LINTER_OPTS,
    rules: {
      'no-restricted-syntax': [
        'error',
        ...AUDIT_WIDE_APP_SRC_GUARDS,
        ...BOUNDARY_GUARDS,
        ...DYNAMIC_PRIVILEGED_GUARDS,
      ],
    },
  },
  {
    files: ['src/server/db/**/*.{ts,tsx}'],
    ignores: [
      OWNER_LOCK_FILE,
      'src/server/db/capability-handles.ts',
      HEALTH_PROBE_FILE,
      PROJECT_LOCK_FILE,
      MOVE_LATEST_ROWS_FILE,
      DRAFT_LOCK_FILE,
      RELEASE_LOCK_FILE,
      PUBLISH_LOCK_FILE,
      OUTBOX_ENQUEUE_FILE,
      OUTBOX_CLAIM_FILE,
      CHANNEL_HISTORY_LOCK_FILE,
      WEBHOOK_LOCK_FILE,
      DELIVERY_TOKEN_LOCK_FILE,
      WEBHOOK_TEST_LOCK_FILE,
    ],
    linterOptions: SCOPED_LINTER_OPTS,
    rules: {
      ...SCOPED_STDIO_RULES,
      'no-restricted-syntax': ['error', ...SCOPED_NO_RESTRICTED_SYNTAX, ...BOUNDARY_GUARDS],
    },
  },
  {
    files: [HEALTH_PROBE_FILE],
    linterOptions: SCOPED_LINTER_OPTS,
    rules: {
      ...SCOPED_STDIO_RULES,
      'no-restricted-syntax': ['error', ...HEALTH_PROBE_GUARDS],
    },
  },
  {
    files: [PROJECT_LOCK_FILE, DRAFT_LOCK_FILE],
    linterOptions: SCOPED_LINTER_OPTS,
    rules: {
      ...SCOPED_STDIO_RULES,
      'no-restricted-syntax': ['error', ...PROJECT_LOCK_GUARDS],
    },
  },
  {
    files: [MOVE_LATEST_ROWS_FILE],
    linterOptions: SCOPED_LINTER_OPTS,
    rules: {
      ...SCOPED_STDIO_RULES,
      'no-restricted-syntax': ['error', ...MOVE_LATEST_ROWS_GUARDS],
    },
  },
  {
    files: [OUTBOX_ENQUEUE_FILE, OUTBOX_CLAIM_FILE, CHANNEL_HISTORY_LOCK_FILE, WEBHOOK_LOCK_FILE, DELIVERY_TOKEN_LOCK_FILE, WEBHOOK_TEST_LOCK_FILE],
    linterOptions: SCOPED_LINTER_OPTS,
    rules: {
      ...SCOPED_STDIO_RULES,
      'no-restricted-syntax': ['error', ...MOVE_LATEST_ROWS_GUARDS],
    },
  },
  {
    files: [RELEASE_LOCK_FILE],
    linterOptions: SCOPED_LINTER_OPTS,
    rules: {
      ...SCOPED_STDIO_RULES,
      'no-restricted-syntax': ['error', ...RELEASE_LOCK_GUARDS],
    },
  },
  {
    files: [PUBLISH_LOCK_FILE],
    linterOptions: SCOPED_LINTER_OPTS,
    rules: {
      ...SCOPED_STDIO_RULES,
      'no-restricted-syntax': ['error', ...PUBLISH_LOCK_GUARDS],
    },
  },
  {
    files: ['src/server/db/capability-handles.ts'],
    linterOptions: SCOPED_LINTER_OPTS,
    rules: {
      ...SCOPED_STDIO_RULES,
      'no-restricted-syntax': ['error', ...CAPABILITY_HANDLE_GUARDS, ...BOUNDARY_GUARDS],
    },
  },
  {
    files: [OWNER_LOCK_FILE],
    linterOptions: SCOPED_LINTER_OPTS,
    rules: {
      ...SCOPED_STDIO_RULES,
      'no-restricted-syntax': [
        'error',
        ...STDIO_SYNTAX_SELECTORS,
        ...STUDIO_DB_MUTATION_GUARDS,
        ...BOUNDARY_GUARDS,
        ...OWNER_LOCK_RAW_SQL,
      ],
    },
  },
  {
    files: ['src/server/audit/audit-repository.ts'],
    linterOptions: SCOPED_LINTER_OPTS,
    rules: {
      ...SCOPED_STDIO_RULES,
      'no-restricted-syntax': [
        'error',
        ...STDIO_SYNTAX_SELECTORS,
        ...AUDIT_LOG_IP_NO_CREATE,
        ...RAW_SQL_ALL,
        ...BOUNDARY_GUARDS,
        ...DYNAMIC_PRIVILEGED_GUARDS,
      ],
    },
  },
  {
    files: ['src/server/audit/audit-ip-retention.ts'],
    linterOptions: SCOPED_LINTER_OPTS,
    rules: {
      ...SCOPED_STDIO_RULES,
      'no-restricted-syntax': [
        'error',
        ...STDIO_SYNTAX_SELECTORS,
        ...AUDIT_RETENTION_GUARDS,
        ...BOUNDARY_GUARDS,
        ...DYNAMIC_PRIVILEGED_GUARDS,
      ],
    },
  },
  {
    files: ['src/server/ratelimit/rate-limit-bucket.ts'],
    linterOptions: SCOPED_LINTER_OPTS,
    rules: {
      ...SCOPED_STDIO_RULES,
      'no-restricted-syntax': [
        'error',
        ...RATE_LIMIT_SERVICE_GUARDS,
        ...BOUNDARY_GUARDS,
        ...DYNAMIC_PRIVILEGED_GUARDS,
      ],
    },
  },
  // Import bans: five blocks with disjoint file sets (see importBans).
  {
    files: ['test/**/*.{ts,tsx}'],
    rules: importBans({ prisma: true }),
  },
  {
    files: ['app/**/*.{ts,tsx}', 'src/**/*.{ts,tsx}'],
    ignores: [
      ...AUTH_SESSION_SCOPE,
      'src/generated/**',
      'src/server/db/**',
      'src/server/releases/integrity.ts',
    ],
    rules: importBans({ authjs: true, prisma: true, internals: true, recorder: true }),
  },
  {
    files: ['src/server/releases/integrity.ts'],
    rules: importBans({ authjs: true, prisma: true, internals: true, recorder: false }),
  },
  {
    files: [
      'app/api/auth/**/*.{ts,tsx}',
      'src/server/http/**/*.{ts,tsx}',
      'src/server/audit/**/*.{ts,tsx}',
      'src/server/ratelimit/**/*.{ts,tsx}',
    ],
    rules: importBans({ stdio: true, authjs: true, prisma: true, internals: true, recorder: true }),
  },
  {
    files: ['src/server/db/**/*.{ts,tsx}'],
    rules: importBans({ stdio: true }),
  },
  {
    files: ['src/server/auth/**/*.{ts,tsx}'],
    rules: importBans({ stdio: true, prisma: true, internals: true, recorder: true }),
  },
  // S6 P6 (design section 4): the delivery route reads a bearer token only. Same bans as the general source block,
  // plus no cookie, session, Auth.js or request-wrapper import. Later blocks replace earlier ones per file, so this
  // starts from importBans and only adds patterns.
  {
    files: ['app/api/delivery/**/*.{ts,tsx}', 'src/server/delivery/**/*.{ts,tsx}'],
    rules: deliveryImportBans(),
  },
  {
    files: ['scripts/**/*.mjs'],
    languageOptions: {
      globals: {
        console: 'readonly',
        process: 'readonly',
        setTimeout: 'readonly',
        URL: 'readonly',
      },
    },
  },
  eslintConfigPrettier,
);