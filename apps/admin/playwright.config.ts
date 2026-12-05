import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './e2e',
  testIgnore: 'real-api.spec.ts',
  timeout: 30000,
  retries: process.env.CI ? 1 : 0,
  use: { baseURL: 'http://localhost:3100', ...devices['Desktop Chrome'], trace: 'retain-on-failure' },
  webServer: [
    { command: 'node test/mock-api.mjs', url: 'http://localhost:4100/health', reuseExistingServer: !process.env.CI },
    { command: 'pnpm dev --port 3100', url: 'http://localhost:3100/en/login', reuseExistingServer: !process.env.CI, env: { CMS_API_ORIGIN: 'http://localhost:4100', ADMIN_ORIGIN: 'http://localhost:3100' } },
  ],
});
