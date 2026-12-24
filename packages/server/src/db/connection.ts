import Database from 'better-sqlite3';
import { ensureDatabaseDirectory } from '../config.js';
import { migrate } from './migrate.js';

export type SqliteDatabase = Database.Database;

/** Открывает SQLite в WAL-режиме и применяет миграции. */
export function openDatabase(dbPath: string): SqliteDatabase {
  ensureDatabaseDirectory(dbPath);
  const db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('synchronous = NORMAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  migrate(db);
  return db;
}

export function closeDatabase(db: SqliteDatabase): void {
  db.close();
}
