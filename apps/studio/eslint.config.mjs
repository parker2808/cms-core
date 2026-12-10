import eslint from '@eslint/js';
import eslintConfigPrettier from 'eslint-config-prettier';
import simpleImportSort from 'eslint-plugin-simple-import-sort';
import tseslint from 'typescript-eslint';

const AUTH_SESSION_SCOPE = [
  'app/api/auth/**/*.{ts,tsx}',
  'src/server/auth/**/*.{ts,tsx}',
  'src/server/db/**/*.{ts,tsx}',
  'src/server/audit/**/*.{ts,tsx}',
  'src/server/ratelimit/**/*.{ts,tsx}',
];

const AUDIT_APPEND_ONLY_MESSAGE =
  'AuditLog and AuditIp are append-only in application code; use audit-repository append and retention helpers.';

const NO_STDIO_OR_CONSOLE_MESSAGE =
  'Auth and session paths must not use console or direct process stdio (use structured-log outside these paths).';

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
    linterOptions: {
      noInlineConfig: true,
      reportUnusedDisableDirectives: 'error',
    },
    rules: {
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
      'no-restricted-imports': [
        'error',
        {
          paths: [
            { name: 'node:console', message: NO_STDIO_OR_CONSOLE_MESSAGE },
            { name: 'console', message: NO_STDIO_OR_CONSOLE_MESSAGE },
            { name: 'node:process', message: NO_STDIO_OR_CONSOLE_MESSAGE },
            { name: 'node:fs', message: NO_STDIO_OR_CONSOLE_MESSAGE },
            { name: 'fs', message: NO_STDIO_OR_CONSOLE_MESSAGE },
            { name: 'node:util', message: NO_STDIO_OR_CONSOLE_MESSAGE },
            { name: 'util', message: NO_STDIO_OR_CONSOLE_MESSAGE },
          ],
        },
      ],
      'no-restricted-syntax': [
        'error',
        {
          selector:
            'VariableDeclarator > MemberExpression[object.name="console"]',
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
          selector:
            'MemberExpression[property.name="write"][object.property.name="stdout"]',
          message: NO_STDIO_OR_CONSOLE_MESSAGE,
        },
        {
          selector:
            'MemberExpression[property.name="write"][object.property.name="stderr"]',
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
      ],
    },
  },
  {
    files: ['app/**/*.{ts,tsx}', 'src/**/*.{ts,tsx}'],
    ignores: [
      'src/server/auth/**',
      'app/api/auth/**',
      'src/server/audit/audit-ip-retention.ts',
      'src/server/ratelimit/rate-limit-bucket.ts',
    ],
    linterOptions: {
      noInlineConfig: true,
      reportUnusedDisableDirectives: 'error',
    },
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector:
            'CallExpression[callee.property.name=/^(update|updateMany|delete|deleteMany)$/][callee.object.property.name=/^(auditLog|auditIp)$/]',
          message: AUDIT_APPEND_ONLY_MESSAGE,
        },
      ],
    },
  },
  {
    files: ['app/**/*.{ts,tsx}', 'src/**/*.{ts,tsx}'],
    ignores: ['src/server/auth/**', 'app/api/auth/**'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            { name: 'next-auth', message: 'Import Auth.js only via src/server/auth (ADR-13).' },
            { name: '@auth/core', message: 'Import Auth.js only via src/server/auth (ADR-13).' },
          ],
          patterns: [
            {
              group: ['next-auth/*', '@auth/*'],
              message: 'Import Auth.js only via src/server/auth (ADR-13).',
            },
          ],
        },
      ],
    },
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