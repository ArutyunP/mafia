/**
 * Резервная копия БД для cron на хосте (§4.9):
 * `docker compose exec -T app node tools/backup/backup.mjs`
 * Копии кладутся в BACKUP_DIR (в compose — том ./backups).
 */
import { runBackup } from '../../packages/server/dist/backup.js';

const dbPath = process.env.DB_PATH || 'data/mafia.db';
const backupDir = process.env.BACKUP_DIR || 'backups';

try {
  const result = await runBackup({ dbPath, backupDir });
  console.log(
    JSON.stringify({
      event: 'backup',
      daily: result.daily,
      weekly: result.weekly,
      keptDaily: result.keptDaily,
      keptWeekly: result.keptWeekly,
      removed: result.removed,
      bytesMb: Math.round((result.bytes / 1_048_576) * 10) / 10,
    }),
  );
} catch (error) {
  console.error(
    JSON.stringify({ event: 'backup_failed', message: error instanceof Error ? error.message : 'ошибка' }),
  );
  process.exit(1);
}
