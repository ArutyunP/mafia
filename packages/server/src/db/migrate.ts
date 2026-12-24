import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type Database from 'better-sqlite3';

/** Каталог .sql-миграций; при сборке копируется рядом с dist (`scripts/copy-migrations.mjs`). */
export function migrationsDirectory(): string {
  return fileURLToPath(new URL('./migrations/', import.meta.url));
}

interface MigrationFile {
  version: number;
  name: string;
  sql: string;
}

function readMigrations(dir: string): MigrationFile[] {
  if (!existsSync(dir)) {
    throw new Error(`Каталог миграций не найден: ${dir}`);
  }
  return readdirSync(dir)
    .filter((file) => file.endsWith('.sql'))
    .map((file) => {
      const match = /^(\d+)_(.+)\.sql$/.exec(file);
      if (!match) {
        throw new Error(`Имя миграции не соответствует шаблону NNN_name.sql: ${file}`);
      }
      return {
        version: Number.parseInt(match[1]!, 10),
        name: basename(file, '.sql'),
        sql: readFileSync(join(dir, file), 'utf8'),
      };
    })
    .sort((left, right) => left.version - right.version);
}

/** Forward-only миграции: применяет всё, что новее schema_migrations. */
export function migrate(db: Database.Database, dir: string = migrationsDirectory()): number {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at INTEGER NOT NULL
    )
  `);

  const appliedRows = db
    .prepare('SELECT version FROM schema_migrations ORDER BY version')
    .all() as Array<{ version: number }>;
  const applied = new Set(appliedRows.map((row) => row.version));

  let count = 0;
  for (const migration of readMigrations(dir)) {
    if (applied.has(migration.version)) {
      continue;
    }
    const apply = db.transaction(() => {
      db.exec(migration.sql);
      db.prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)').run(
        migration.version,
        migration.name,
        Date.now(),
      );
    });
    apply();
    count += 1;
  }
  return count;
}
