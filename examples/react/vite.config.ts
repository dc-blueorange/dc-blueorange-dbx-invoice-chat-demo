import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// The proxy server (pnpm dev at the repo root) listens on 8787 by default.
// Override with DBX_PROXY_TARGET when it runs elsewhere.
const target = process.env.DBX_PROXY_TARGET ?? 'http://localhost:8787';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: { '/api': { target, changeOrigin: false } },
  },
});
