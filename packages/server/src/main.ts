import { existsSync } from 'node:fs';
import { loadEnvFile } from 'node:process';
import { fileURLToPath } from 'node:url';
import { loadConfig } from './config.js';
import { createMafiaServer } from './server.js';

/** Загружает `.env` из корня репозитория, если файл есть; переменные окружения важнее. */
function loadDotEnv(): void {
  const rootEnv = fileURLToPath(new URL('../../../.env', import.meta.url));
  const candidates = [rootEnv, '.env'];
  for (const path of candidates) {
    if (existsSync(path)) {
      try {
        loadEnvFile(path);
        return;
      } catch {
        // Некорректный .env не должен ронять сервер — работаем на переменных окружения.
      }
    }
  }
}

loadDotEnv();
const config = loadConfig();
const server = await createMafiaServer(config);
const port = await server.listen();

console.log(`Сервер «Мафии» слушает порт ${port}, БД: ${config.dbPath}`);

const shutdown = async (signal: string): Promise<void> => {
  console.log(`Получен ${signal}, останавливаем сервер`);
  await server.close();
  process.exit(0);
};

process.on('SIGINT', () => {
  void shutdown('SIGINT');
});
process.on('SIGTERM', () => {
  void shutdown('SIGTERM');
});
