import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { difyApiPlugin } from './server/api.mjs';

export default defineConfig({
  plugins: [react(), ...(process.env.NETLIFY_DEV ? [] : [difyApiPlugin()])],
  server: { host: '127.0.0.1', port: 5173, strictPort: true, fs: { deny: ['**/.secrets/**', `${process.cwd()}/server/**`, '**/.env*', '**/.git/**', '**/work/**', '**/netlify/**'] } },
  build: { outDir: 'dist', sourcemap: false },
});
