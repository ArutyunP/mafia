import type { Phase } from '@mafia/core';
import type { SqliteDatabase } from './connection.js';

export interface PhaseRow {
  id: string;
  game_id: string;
  type: Phase;
  round_no: number;
  started_at: number;
  deadline_at: number | null;
  ended_at: number | null;
  status: 'active' | 'closed' | 'skipped';
}

/**
 * Журнал подфаз §4.3 `phase`. Строка нужна и для истории, и как FK для `action`.
 * Идентификатор подфазы совпадает с `GameState.phaseId`.
 */
export class PhaseRepository {
  constructor(private readonly db: SqliteDatabase) {}

  /** Создаёт или обновляет активную подфразу (повторный вход после рестарта). */
  ensure(row: {
    id: string;
    gameId: string;
    type: Phase;
    roundNo: number;
    startedAt: number;
    deadlineAt: number | null;
  }): void {
    this.db
      .prepare(
        `INSERT INTO phase (id, game_id, type, round_no, started_at, deadline_at, ended_at, status)
         VALUES (?, ?, ?, ?, ?, ?, NULL, 'active')
         ON CONFLICT (id) DO UPDATE SET
           type = excluded.type,
           round_no = excluded.round_no,
           deadline_at = excluded.deadline_at,
           ended_at = NULL,
           status = 'active'`,
      )
      .run(
        row.id,
        row.gameId,
        row.type,
        row.roundNo,
        row.startedAt,
        row.deadlineAt,
      );
  }

  /** Обновляет дедлайн активной подфазы без смены её идентификатора. */
  updateDeadline(id: string, deadlineAt: number | null): void {
    this.db
      .prepare('UPDATE phase SET deadline_at = ? WHERE id = ? AND status = ?')
      .run(deadlineAt, id, 'active');
  }

  /** Закрывает подфазу; отсутствующая строка просто игнорируется. */
  close(id: string, endedAt: number, status: 'closed' | 'skipped' = 'closed'): void {
    this.db
      .prepare(
        `UPDATE phase SET ended_at = ?, status = ?
         WHERE id = ? AND status = 'active'`,
      )
      .run(endedAt, status, id);
  }

  find(id: string): PhaseRow | undefined {
    return this.db.prepare('SELECT * FROM phase WHERE id = ?').get(id) as PhaseRow | undefined;
  }
}
