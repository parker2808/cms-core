import { defineConfig } from 'tsup';

export default defineConfig({
  entry: { core: 'src/core/index.ts' },
  format: ['esm', 'cjs'],
  dts: true,
  clean: true,
  splitting: false,
  external: ['react', 'zod', '@parker2808/cms-core/tree', '@parker2808/cms-core/react'],
});
