import type { SqliteDatabase } from './connection.js';

export interface TtlConfig {
  roomTtlHours: number;
  gameTtlDays: number;
  nickStatTtlDays: number;
}

export interface TtlResult {
  rooms: number;
  games: number;
  nickStats: number;
}

/**
 * Часовая задача TTL (§4.3 М-5): закрытые комнаты, завершённые партии и старая
 * статистика удаляются каскадом. Работает и на тестовой БД в памяти.
 */
export function runTtl(db: SqliteDatabase, config: TtlConfig, now: number = Date.now()): TtlResult {
  const roomCutoff = now - config.roomTtlHours * 60 * 60 * 1000;
  const gameCutoff = now - config.gameTtlDays * 24 * 60 * 60 * 1000;
  const nickCutoff = now - config.nickStatTtlDays * 24 * 60 * 60 * 1000;

  const transaction = db.transaction(() => {
    const rooms = db
      .prepare("DELETE FROM room WHERE status = 'closed' AND closed_at IS NOT NULL AND closed_at < ?")
      .run(roomCutoff).changes;
    const games = db
      .prepare(
        "DELETE FROM game WHERE status IN ('finished', 'aborted') AND finished_at IS NOT NULL AND finished_at < ?",
      )
      .run(gameCutoff).changes;
    const nickStats = db.prepare('DELETE FROM nick_stat WHERE last_seen_at < ?').run(nickCutoff).changes;
    return { rooms, games, nickStats };
  });

  return transaction();
}
