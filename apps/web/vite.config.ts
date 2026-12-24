import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

/**
 * Сборка клиента. В разработке запросы сокета и статики идут на сервер комнат
 * (`pnpm --filter @mafia/server dev` или `node dist/main.js` на порту 3000).
 */
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      '/socket.io': { target: 'http://localhost:3000', ws: true },
      '/health': { target: 'http://localhost:3000' },
      '/api': { target: 'http://localhost:3000' },
      '/r': { target: 'http://localhost:3000' },
    },
  },
  build: {
    outDir: 'dist',
    sourcemap: false,
  },
  test: {
    environment: 'jsdom',
    setupFiles: ['./test/setup.ts'],
    css: false,
  },
});
