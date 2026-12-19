import { defineConfig } from 'tsup';

export default defineConfig({
  entry: ['src/index.ts'],
  format: ['esm', 'cjs'],
  dts: true,
  sourcemap: true,
  clean: true,
  target: 'es2022',
  platform: 'neutral',
  // openapi-fetch ships ESM only; bundling it keeps the CJS build working and leaves
  // the package with no runtime dependencies.
  noExternal: ['openapi-fetch'],
});
