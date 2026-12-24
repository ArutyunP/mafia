import type { Role, Winner } from '@mafia/core';
import type { GameSummary, GameSummaryPlayer, NickStatsPayload } from '../protocol.js';
import type { SqliteDatabase } from './connection.js';

interface GameStatsRow {
  id: string;
  number: number;
  winner: string | null;
  started_at: number;
  finished_at: number | null;
  duration_sec: number | null;
}

interface GamePlayerStatsRow {
  seat: number;
  nick_snapshot: string;
  role: Role;
  alive: number;
  eliminated_at_round: number | null;
  win: number;
}

interface NickStatRow {
  nick_norm: string;
  games: number;
  wins: number;
  as_mafia: number;
  as_city: number;
  last_seen_at: number;
}

/** Сколько партий отдаём в историю комнаты (H-9). */
export const ROOM_HISTORY_LIMIT = 20;
/** Сколько ников показываем в агрегате комнаты. */
export const ROOM_NICKS_LIMIT = 30;

function winnerOf(value: string | null): Winner | null {
  return value === 'city' || value === 'mafia' || value === 'aborted' ? value : null;
}

/**
 * Чтение сохранённых итогов (H-9, §4.3): партии комнаты по коду и агрегат
 * `nick_stat`. Запись статистики делает `GameRepository.finish` в одной
 * транзакции с закрытием партии (М-3).
 */
export class StatsRepository {
  constructor(private readonly db: SqliteDatabase) {}

  /** Завершённые партии комнаты, свежие сверху, вместе с ролями. */
  roomGames(roomId: string, limit = ROOM_HISTORY_LIMIT): GameSummary[] {
    const rows = this.db
      .prepare(
        `SELECT id, number, winner, started_at, finished_at, duration_sec
           FROM game
          WHERE room_id = ? AND status = 'finished'
          ORDER BY number DESC
          LIMIT ?`,
      )
      .all(roomId, limit) as GameStatsRow[];
    const games: GameSummary[] = [];
    for (const row of rows) {
      const winner = winnerOf(row.winner);
      if (!winner) {
        continue;
      }
      games.push({
        gameId: row.id,
        number: row.number,
        winner,
        durationSec: row.duration_sec ?? 0,
        startedAt: row.started_at,
        finishedAt: row.finished_at,
        roles: this.playersOf(row.id),
      });
    }
    return games;
  }

  /** Роли и метки победы одной партии. */
  playersOf(gameId: string): GameSummaryPlayer[] {
    const rows = this.db
      .prepare(
        `SELECT seat, nick_snapshot, role, alive, eliminated_at_round, win
           FROM game_player
          WHERE game_id = ?
          ORDER BY seat`,
      )
      .all(gameId) as GamePlayerStatsRow[];
    return rows.map((row) => ({
      seat: row.seat,
      nick: row.nick_snapshot,
      role: row.role,
      alive: row.alive === 1,
      eliminatedAtRound: row.eliminated_at_round,
      win: row.win === 1,
    }));
  }

  /** Агрегат по конкретному нормализованному нику (lower + trim). */
  nickStat(nickNorm: string): NickStatsPayload | null {
    const row = this.db
      .prepare('SELECT * FROM nick_stat WHERE nick_norm = ?')
      .get(nickNorm) as NickStatRow | undefined;
    return row ? toNickStats(row) : null;
  }

  /**
   * Агрегат по никам, встречавшимся в партиях комнаты. Нормализация ников
   * делается в JS: SQLite `lower()` не понимает кириллицу.
   */
  roomNicks(roomId: string, limit = ROOM_NICKS_LIMIT): NickStatsPayload[] {
    const rows = this.db
      .prepare(
        `SELECT gp.nick_snapshot AS nick
           FROM game_player gp
           JOIN game g ON g.id = gp.game_id
          WHERE g.room_id = ? AND g.status = 'finished'
          ORDER BY g.finished_at DESC, g.number DESC, gp.seat`,
      )
      .all(roomId) as Array<{ nick: string }>;
    const displayNames = new Map<string, string>();
    for (const row of rows) {
      const display = row.nick.trim();
      const key = display.toLowerCase();
      if (key && !displayNames.has(key)) displayNames.set(key, display);
    }
    const nicks = [...displayNames.keys()];
    if (nicks.length === 0) {
      return [];
    }
    const placeholders = nicks.map(() => '?').join(', ');
    const stats = this.db
      .prepare(`SELECT * FROM nick_stat WHERE nick_norm IN (${placeholders})`)
      .all(...nicks) as NickStatRow[];
    return stats
      .map((row) => ({ ...toNickStats(row), nick: displayNames.get(row.nick_norm) ?? row.nick_norm }))
      .sort(
        (left, right) =>
          right.games - left.games ||
          right.wins - left.wins ||
          left.nick.localeCompare(right.nick),
      )
      .slice(0, limit);
  }
}

function toNickStats(row: NickStatRow): NickStatsPayload {
  return {
    nick: row.nick_norm,
    games: row.games,
    wins: row.wins,
    asMafia: row.as_mafia,
    asCity: row.as_city,
    lastSeenAt: row.last_seen_at,
  };
}
