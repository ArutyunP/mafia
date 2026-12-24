import type { CheckAnswer } from '@mafia/core';
import { ulid } from '../ids.js';
import type { SqliteDatabase } from './connection.js';

export type NightActionRowKind =
  | 'mafia_shot'
  | 'don_check'
  | 'sheriff_check'
  | 'doctor_heal';

export interface ActionRow {
  id: string;
  game_id: string;
  phase_id: string;
  actor_id: string;
  target_id: string | null;
  kind: NightActionRowKind;
  result: string | null;
  status: 'accepted' | 'rejected' | 'skipped';
  round_no: number;
  created_at: number;
}

/** Разобранный `result` действия: ответ проверки для восстановления после рестарта. */
export interface ActionResultData {
  answer?: CheckAnswer;
  targetSeat?: number | null;
}

/**
 * Ночные действия §4.3 `action`. Повторная отправка в той же подфазе заменяет
 * предыдущий выбор (§4.4.1, уточнение задачи), поэтому старая строка актора удаляется.
 */
export class ActionRepository {
  constructor(private readonly db: SqliteDatabase) {}

  /** Записывает выбор актора: одна принятая строка на актора в подфазе. */
  save(input: {
    gameId: string;
    phaseId: string;
    actorId: string;
    targetId: string | null;
    kind: NightActionRowKind;
    roundNo: number;
    result: ActionResultData | null;
    createdAt: number;
  }): void {
    const remove = this.db.prepare(
      `DELETE FROM action WHERE phase_id = ? AND actor_id = ? AND kind = ?`,
    );
    const insert = this.db.prepare(
      `INSERT INTO action (id, game_id, phase_id, actor_id, target_id, kind, result,
         status, round_no, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'accepted', ?, ?)`,
    );
    const transaction = this.db.transaction(() => {
      remove.run(input.phaseId, input.actorId, input.kind);
      insert.run(
        ulid(input.createdAt),
        input.gameId,
        input.phaseId,
        input.actorId,
        input.targetId,
        input.kind,
        input.result === null ? null : JSON.stringify(input.result),
        input.roundNo,
        input.createdAt,
      );
    });
    transaction();
  }

  /** Принятые действия текущей подфазы — источник восстановления выбора. */
  listPhase(phaseId: string): ActionRow[] {
    return this.db
      .prepare(
        `SELECT * FROM action WHERE phase_id = ? AND status = 'accepted' ORDER BY created_at, rowid`,
      )
      .all(phaseId) as ActionRow[];
  }

  parseResult(row: ActionRow): ActionResultData | null {
    if (row.result === null) {
      return null;
    }
    try {
      return JSON.parse(row.result) as ActionResultData;
    } catch {
      return null;
    }
  }
}
