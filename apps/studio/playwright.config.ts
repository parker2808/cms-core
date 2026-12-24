import { defineConfig, devices } from '@playwright/test';

/** Loopback origin of the production build started below. Matches STUDIO_ORIGIN in CI. */
const STUDIO_ORIGIN = 'http://127.0.0.1:3000';

export default defineConfig({
  testDir: 'e2e',
  globalSetup: './e2e/global-setup.ts',
  forbidOnly: true,
  fullyParallel: false,
  retries: 0,
  workers: 1,
  reporter: 'list',
  use: {
    baseURL: STUDIO_ORIGIN,
    trace: 'off',
    video: 'off',
    screenshot: 'off',
  },
  projects: [
    {
      name: 'chromium-430',
      use: { ...devices['Desktop Chrome'], viewport: { width: 430, height: 932 } },
    },
  ],
  webServer: {
    command: 'pnpm exec next start -H 127.0.0.1 -p 3000',
    url: `${STUDIO_ORIGIN}/login`,
    reuseExistingServer: false,
    timeout: 120_000,
  },
});
