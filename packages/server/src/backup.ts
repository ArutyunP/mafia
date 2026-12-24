import { copyFileSync, existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3';

/**
 * Резервное копирование SQLite (§4.9): `sqlite3 .backup` через API драйвера —
 * копия консистентна даже при открытых WAL-транзакциях. Храним 7 дневных копий
 * и 4 недельных; восстановление — остановить приложение и заменить файл БД.
 */

export interface BackupOptions {
  dbPath: string;
  backupDir: string;
  /** Момент копии; в тестах подменяется. */
  now?: Date;
  dailyKeep?: number;
  weeklyKeep?: number;
}

export interface BackupResult {
  /** Имя дневной копии. */
  daily: string;
  /** Имя недельной копии, если она создана этим запуском. */
  weekly: string | null;
  /** Удалённые старые копии. */
  removed: string[];
  keptDaily: number;
  keptWeekly: number;
  bytes: number;
}

function pad(value: number, size = 2): string {
  return String(value).padStart(size, '0');
}

function stamp(date: Date): string {
  return (
    `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}` +
    `_${pad(date.getUTCHours())}-${pad(date.getUTCMinutes())}-${pad(date.getUTCSeconds())}` +
    `-${pad(date.getUTCMilliseconds(), 3)}`
  );
}

/** ISO-неделя: недельная копия одна на календарную неделю (понедельник — начало). */
export function isoWeek(date: Date): string {
  const target = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const day = target.getUTCDay() || 7;
  target.setUTCDate(target.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(target.getUTCFullYear(), 0, 1));
  const week = Math.ceil(((target.getTime() - yearStart.getTime()) / 86_400_000 + 1) / 7);
  return `${target.getUTCFullYear()}-W${pad(week)}`;
}

function listCopies(directory: string, prefix: string): string[] {
  if (!existsSync(directory)) {
    return [];
  }
  return readdirSync(directory)
    .filter((name) => name.startsWith(prefix) && name.endsWith('.db'))
    .sort();
}

/** Оставляет `keep` самых свежих копий, остальные удаляет. */
function prune(directory: string, prefix: string, keep: number): string[] {
  const copies = listCopies(directory, prefix);
  const extra = copies.slice(0, Math.max(0, copies.length - keep));
  for (const name of extra) {
    rmSync(join(directory, name), { force: true });
  }
  return extra;
}

export async function runBackup(options: BackupOptions): Promise<BackupResult> {
  const now = options.now ?? new Date();
  const dailyKeep = options.dailyKeep ?? 7;
  const weeklyKeep = options.weeklyKeep ?? 4;

  if (!existsSync(options.dbPath)) {
    throw new Error(`База не найдена: ${options.dbPath}`);
  }
  mkdirSync(options.backupDir, { recursive: true });

  const daily = `daily-${stamp(now)}.db`;
  const dailyPath = join(options.backupDir, daily);
  const db = new Database(options.dbPath, { readonly: true, fileMustExist: true });
  try {
    await db.backup(dailyPath);
  } finally {
    db.close();
  }

  let weekly: string | null = null;
  const week = `weekly-${isoWeek(now)}.db`;
  if (!existsSync(join(options.backupDir, week))) {
    // Копия БД нужна и для недельного архива: берём только что снятую дневную.
    copyFileSync(dailyPath, join(options.backupDir, week));
    weekly = week;
  }

  const removed = [
    ...prune(options.backupDir, 'daily-', dailyKeep),
    ...prune(options.backupDir, 'weekly-', weeklyKeep),
  ];

  return {
    daily,
    weekly,
    removed,
    keptDaily: listCopies(options.backupDir, 'daily-').length,
    keptWeekly: listCopies(options.backupDir, 'weekly-').length,
    bytes: statSync(dailyPath).size,
  };
}
