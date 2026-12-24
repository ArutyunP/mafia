import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

/** Тесты сервера берут ядро из исходников: сборка core для тестов не нужна. */
export default defineConfig({
  resolve: {
    alias: {
      '@mafia/core': fileURLToPath(new URL('../core/src/index.ts', import.meta.url)),
    },
  },
  test: {
    testTimeout: 20000,
    hookTimeout: 20000,
  },
});
