import { ulid } from '../ids.js';
import type { SqliteDatabase } from './connection.js';

export type CardViewMode = 'first' | 'repeat';

export interface CardViewRow {
  id: string;
  game_id: string;
  player_id: string;
  viewed_at: number;
  mode: CardViewMode;
  ip_hash: string | null;
}

export interface CreateCardViewInput {
  gameId: string;
  playerId: string;
  viewedAt: number;
  mode: CardViewMode;
}

/**
 * Журнал просмотров карты (§4.3, §4.7 S-6).
 * Пишется при каждом фактическом показе; `first` — только первый показ за партию.
 */
export class CardViewRepository {
  constructor(private readonly db: SqliteDatabase) {}

  create(input: CreateCardViewInput): CardViewRow {
    const id = ulid(input.viewedAt);
    this.db
      .prepare(
        `INSERT INTO card_view (id, game_id, player_id, viewed_at, mode, ip_hash)
         VALUES (?, ?, ?, ?, ?, NULL)`,
      )
      .run(id, input.gameId, input.playerId, input.viewedAt, input.mode);
    return {
      id,
      game_id: input.gameId,
      player_id: input.playerId,
      viewed_at: input.viewedAt,
      mode: input.mode,
      ip_hash: null,
    };
  }

  listByGame(gameId: string): CardViewRow[] {
    return this.db
      .prepare('SELECT * FROM card_view WHERE game_id = ? ORDER BY viewed_at, id')
      .all(gameId) as CardViewRow[];
  }

  listForPlayer(gameId: string, playerId: string): CardViewRow[] {
    return this.db
      .prepare(
        'SELECT * FROM card_view WHERE game_id = ? AND player_id = ? ORDER BY viewed_at, id',
      )
      .all(gameId, playerId) as CardViewRow[];
  }

  lastForPlayer(gameId: string, playerId: string): CardViewRow | undefined {
    return this.db
      .prepare(
        `SELECT * FROM card_view
         WHERE game_id = ? AND player_id = ?
         ORDER BY viewed_at DESC, id DESC LIMIT 1`,
      )
      .get(gameId, playerId) as CardViewRow | undefined;
  }
}
