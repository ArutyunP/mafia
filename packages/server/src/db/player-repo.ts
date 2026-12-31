import type { BotProfile } from '@mafia/core';
import type { SqliteDatabase } from './connection.js';

export interface PlayerRow {
  id: string;
  room_id: string;
  nick: string;
  seat: number;
  token_hash: string;
  is_host: number;
  is_bot: number;
  bot_profile: BotProfile;
  joined_at: number;
  left_at: number | null;
}

export interface CreatePlayerInput {
  id: string;
  roomId: string;
  nick: string;
  seat: number;
  tokenHash: string;
  joinedAt: number;
  isBot?: boolean;
  botProfile?: BotProfile;
}

export class PlayerRepository {
  constructor(private readonly db: SqliteDatabase) {}

  create(input: CreatePlayerInput): PlayerRow {
    this.db
      .prepare(
        `INSERT INTO player
           (id, room_id, nick, seat, token_hash, is_host, is_bot, bot_profile, joined_at, left_at)
         VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?, NULL)`,
      )
      .run(
        input.id,
        input.roomId,
        input.nick,
        input.seat,
        input.tokenHash,
        input.isBot === true ? 1 : 0,
        input.botProfile ?? 'analyst',
        input.joinedAt,
      );
    return {
      id: input.id,
      room_id: input.roomId,
      nick: input.nick,
      seat: input.seat,
      token_hash: input.tokenHash,
      is_host: 0,
      is_bot: input.isBot === true ? 1 : 0,
      bot_profile: input.botProfile ?? 'analyst',
      joined_at: input.joinedAt,
      left_at: null,
    };
  }

  listActive(roomId: string): PlayerRow[] {
    return this.db
      .prepare('SELECT * FROM player WHERE room_id = ? AND left_at IS NULL ORDER BY seat')
      .all(roomId) as PlayerRow[];
  }

  findActiveById(roomId: string, playerId: string): PlayerRow | undefined {
    return this.db
      .prepare('SELECT * FROM player WHERE room_id = ? AND id = ? AND left_at IS NULL')
      .get(roomId, playerId) as PlayerRow | undefined;
  }

  findByTokenHash(hash: string): PlayerRow | undefined {
    return this.db.prepare('SELECT * FROM player WHERE token_hash = ?').get(hash) as
      | PlayerRow
      | undefined;
  }

  updateSeat(playerId: string, seat: number): void {
    this.db.prepare('UPDATE player SET seat = ? WHERE id = ?').run(seat, playerId);
  }

  updateBotProfile(playerId: string, profile: BotProfile): void {
    this.db
      .prepare('UPDATE player SET bot_profile = ? WHERE id = ?')
      .run(profile, playerId);
  }

  markLeft(playerId: string, leftAt: number): void {
    this.db.prepare('UPDATE player SET left_at = ? WHERE id = ?').run(leftAt, playerId);
  }

  /** Пересчитывает места 1..N в порядке переданных идентификаторов. */
  applyOrder(roomId: string, orderedIds: readonly string[]): void {
    const update = this.db.prepare('UPDATE player SET seat = ? WHERE id = ? AND room_id = ?');
    const transaction = this.db.transaction((ids: readonly string[]) => {
      ids.forEach((id, index) => {
        update.run(index + 1, id, roomId);
      });
    });
    transaction(orderedIds);
  }
}
