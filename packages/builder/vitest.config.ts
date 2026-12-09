import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { defineConfig } from 'vitest/config';

const packageRoot = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      '@parker2808/cms-builder/core': path.join(packageRoot, 'src/core/index.ts'),
    },
  },
  test: {
    environment: 'jsdom',
    include: ['src/react/**/*.test.tsx'],
    setupFiles: ['test/setup-vitest.ts'],
  },
});
