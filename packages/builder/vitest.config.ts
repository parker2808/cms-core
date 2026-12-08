import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'jsdom',
    include: ['src/react/**/*.test.tsx'],
    setupFiles: ['test/setup-vitest.ts'],
  },
});
