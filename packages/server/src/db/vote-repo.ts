import { ulid } from '../ids.js';
import type { SqliteDatabase } from './connection.js';

export interface VoteRow {
  id: string;
  game_id: string;
  /** Круг партии (день), к которому относится голосование. */
  game_round: number;
  round_no: number;
  voter_id: string | null;
  target_id: string | null;
  abstain: number;
  source: 'host' | 'app';
  created_at: number;
}

export interface VoteBallotInput {
  voterId: string;
  targetId: string | null;
  abstain: boolean;
}

/**
 * Голосование §4.3 `vote`. Тур ведущего записывается целиком: повторная
 * отправка «Итога» до перехода заменяет бюллетени этого тура.
 *
 * Тур нумеруется внутри дня (`1` — голосование, `2` — переголосование), поэтому
 * ключ строки — круг партии + тур: иначе второй день конфликтует с первым.
 */
export class VoteRepository {
  constructor(private readonly db: SqliteDatabase) {}

  /** Сохраняет бюллетени тура, заменяя ранее введённые для этого круга и тура. */
  saveRound(input: {
    gameId: string;
    gameRound: number;
    roundNo: number;
    source: 'host' | 'app';
    ballots: readonly VoteBallotInput[];
    createdAt: number;
  }): void {
    const remove = this.db.prepare(
      'DELETE FROM vote WHERE game_id = ? AND game_round = ? AND round_no = ?',
    );
    const insert = this.db.prepare(
      `INSERT INTO vote (id, game_id, game_round, round_no, voter_id, target_id, abstain, source, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const transaction = this.db.transaction(() => {
      remove.run(input.gameId, input.gameRound, input.roundNo);
      for (const ballot of input.ballots) {
        insert.run(
          ulid(input.createdAt),
          input.gameId,
          input.gameRound,
          input.roundNo,
          ballot.voterId,
          ballot.targetId,
          ballot.abstain ? 1 : 0,
          input.source,
          input.createdAt,
        );
      }
    });
    transaction();
  }

  /** Все бюллетени партии по кругам и турам — для восстановления после рестарта. */
  listByGame(gameId: string): VoteRow[] {
    return this.db
      .prepare('SELECT * FROM vote WHERE game_id = ? ORDER BY game_round, round_no, created_at, rowid')
      .all(gameId) as VoteRow[];
  }

  /** Бюллетени одного тура; тур определяется кругом партии и номером внутри дня (1 или 2). */
  listRound(gameId: string, gameRound: number, roundNo: number): VoteRow[] {
    return this.db
      .prepare(
        `SELECT * FROM vote
          WHERE game_id = ? AND game_round = ? AND round_no = ?
          ORDER BY created_at, rowid`,
      )
      .all(gameId, gameRound, roundNo) as VoteRow[];
  }

  /** Голос с телефона: уникальный индекс не даёт учесть его дважды (Г-3). */
  add(input: {
    gameId: string;
    gameRound: number;
    roundNo: number;
    voterId: string;
    targetId: string | null;
    abstain: boolean;
    createdAt: number;
  }): void {
    this.db
      .prepare(
        `INSERT INTO vote (id, game_id, game_round, round_no, voter_id, target_id, abstain, source, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'app', ?)`,
      )
      .run(
        ulid(input.createdAt),
        input.gameId,
        input.gameRound,
        input.roundNo,
        input.voterId,
        input.targetId,
        input.abstain ? 1 : 0,
        input.createdAt,
      );
  }
}
