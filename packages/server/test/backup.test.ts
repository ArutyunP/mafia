import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { isoWeek, runBackup } from '../src/backup';

const directories: string[] = [];

function temp(): string {
  const directory = mkdtempSync(join(tmpdir(), 'mafia-backup-'));
  directories.push(directory);
  return directory;
}

function makeDatabase(path: string): void {
  const db = new Database(path);
  db.exec('CREATE TABLE marker (value TEXT); INSERT INTO marker VALUES (\'живой\');');
  db.close();
}

afterEach(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

describe('резервная копия SQLite', () => {
  it('снимает читаемую копию и называет её по времени', async () => {
    const directory = temp();
    const dbPath = join(directory, 'mafia.db');
    makeDatabase(dbPath);
    const backupDir = join(directory, 'backups');

    const result = await runBackup({
      dbPath,
      backupDir,
      now: new Date('2026-12-15T04:15:00.000Z'),
    });

    expect(result.daily).toBe('daily-2026-12-15_04-15-00-000.db');
    expect(result.weekly).toBe('weekly-2026-W51.db');
    expect(result.bytes).toBeGreaterThan(0);

    const copy = new Database(join(backupDir, result.daily), { readonly: true });
    const row = copy.prepare('SELECT value FROM marker').get() as { value: string };
    copy.close();
    expect(row.value).toBe('живой');
  });

  it('хранит семь дневных копий и удаляет старые', async () => {
    const directory = temp();
    const dbPath = join(directory, 'mafia.db');
    makeDatabase(dbPath);
    const backupDir = join(directory, 'backups');
    mkdirSync(backupDir, { recursive: true });
    for (let day = 1; day <= 9; day += 1) {
      writeFileSync(join(backupDir, `daily-2026-12-0${day}_03-00-00-000.db`), 'old');
    }

    const result = await runBackup({
      dbPath,
      backupDir,
      now: new Date('2026-12-15T04:15:00.000Z'),
    });

    expect(result.keptDaily).toBe(7);
    expect(result.removed).toContain('daily-2026-12-01_03-00-00-000.db');
    expect(result.removed).not.toContain('daily-2026-12-09_03-00-00-000.db');
    expect(readdirSync(backupDir).filter((name) => name.startsWith('daily-'))).toHaveLength(7);
  });

  it('не создаёт вторую недельную копию в ту же неделю', async () => {
    const directory = temp();
    const dbPath = join(directory, 'mafia.db');
    makeDatabase(dbPath);
    const backupDir = join(directory, 'backups');

    const first = await runBackup({
      dbPath,
      backupDir,
      now: new Date('2026-12-15T04:15:00.000Z'),
    });
    const second = await runBackup({
      dbPath,
      backupDir,
      now: new Date('2026-12-16T04:15:00.000Z'),
    });

    expect(first.weekly).toBe('weekly-2026-W51.db');
    expect(second.weekly).toBeNull();
    expect(second.keptWeekly).toBe(1);
  });

  it('оставляет четыре недельные копии', async () => {
    const directory = temp();
    const dbPath = join(directory, 'mafia.db');
    makeDatabase(dbPath);
    const backupDir = join(directory, 'backups');
    mkdirSync(backupDir, { recursive: true });
    for (const week of ['2026-W44', '2026-W45', '2026-W46', '2026-W47']) {
      writeFileSync(join(backupDir, `weekly-${week}.db`), 'old');
    }

    const result = await runBackup({
      dbPath,
      backupDir,
      now: new Date('2026-12-15T04:15:00.000Z'),
    });

    expect(result.keptWeekly).toBe(4);
    expect(result.removed).toContain('weekly-2026-W44.db');
    expect(result.removed).not.toContain('weekly-2026-W47.db');
  });

  it('падает понятной ошибкой, если БД нет', async () => {
    const directory = temp();
    await expect(
      runBackup({ dbPath: join(directory, 'нет.db'), backupDir: join(directory, 'backups') }),
    ).rejects.toThrow(/База не найдена/);
  });
});

describe('ISO-неделя', () => {
  it('переносит начало недели на понедельник', () => {
    expect(isoWeek(new Date('2026-01-01T00:00:00Z'))).toBe('2026-W01');
    expect(isoWeek(new Date('2026-12-31T00:00:00Z'))).toBe('2026-W53');
    expect(isoWeek(new Date('2026-12-15T00:00:00Z'))).toBe('2026-W51');
  });
});
