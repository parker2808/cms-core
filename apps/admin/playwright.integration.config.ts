import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './e2e',
  testMatch: 'real-api.spec.ts',
  timeout: 45_000,
  retries: process.env.CI ? 1 : 0,
  use: {
    baseURL: 'https://localhost:3100',
    ignoreHTTPSErrors: true,
    ...devices['Desktop Chrome'],
    trace: 'retain-on-failure',
  },
});
