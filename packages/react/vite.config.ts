import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [react()],
  build: {
    lib: { entry: 'src/index.ts', formats: ['es'], fileName: () => 'dbx-widgets-react.mjs' },
    rollupOptions: { external: ['react', 'react-dom', 'react/jsx-runtime'] },
    target: 'es2020',
    sourcemap: true,
    emptyOutDir: true,
  },
  test: { environment: 'happy-dom' },
});
