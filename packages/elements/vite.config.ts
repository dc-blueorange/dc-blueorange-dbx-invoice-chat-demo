import { defineConfig } from 'vitest/config';

export default defineConfig({
  build: {
    lib: {
      entry: 'src/index.ts',
      name: 'DbxWidgets',
      formats: ['iife', 'es'],
      fileName: (format) => (format === 'iife' ? 'dbx-widgets.js' : 'dbx-widgets.mjs'),
    },
    target: 'es2020',
    sourcemap: true,
    emptyOutDir: true,
  },
  test: {
    environment: 'happy-dom',
  },
});
