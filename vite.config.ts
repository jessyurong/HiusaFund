import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: {
    proxy: {
      // Everything under /api goes to the local API server, except the shared
      // modules in api/_shared that src/ imports directly (served by Vite).
      '^/api/(?!_shared/)': 'http://127.0.0.1:3000',
    },
  },
});
