import { defineConfig } from 'tsup';

export default defineConfig({
  entry: { core: 'src/core/index.ts', react: 'src/react/index.ts' },
  format: ['esm', 'cjs'],
  dts: true,
  clean: true,
  splitting: false,
  external: [
    'react',
    'react-dom',
    'zod',
    '@parker2808/cms-builder/core',
    '@parker2808/cms-core/tree',
    '@parker2808/cms-core/react',
    '@parker2808/cms-core/contracts',
  ],
});
