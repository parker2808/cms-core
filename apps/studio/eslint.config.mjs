import eslint from '@eslint/js';
import eslintConfigPrettier from 'eslint-config-prettier';
import simpleImportSort from 'eslint-plugin-simple-import-sort';
import tseslint from 'typescript-eslint';

const AUTH_SESSION_SCOPE = [
  'app/api/auth/**/*.{ts,tsx}',
  'src/server/auth/**/*.{ts,tsx}',
  'src/server/db/**/*.{ts,tsx}',
  'src/server/audit/**/*.{ts,tsx}',
];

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