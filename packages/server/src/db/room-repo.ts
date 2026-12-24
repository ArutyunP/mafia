import type { SqliteDatabase } from './connection.js';
import type { RoomSettingsData } from '../rooms/room-settings.js';

export interface RoomRow {
  id: string;
  code: string;
  host_token_hash: string;
  status: 'open' | 'closed';
  settings: string;
  created_at: number;
  closed_at: number | null;
}

export interface CreateRoomInput {
  id: string;
  code: string;
  hostTokenHash: string;
  settings: RoomSettingsData;
  createdAt: number;
}

export class RoomRepository {
  constructor(private readonly db: SqliteDatabase) {}

  create(input: CreateRoomInput): RoomRow {
    this.db
      .prepare(
        `INSERT INTO room (id, code, host_token_hash, status, settings, created_at, closed_at)
         VALUES (?, ?, ?, 'open', ?, ?, NULL)`,
      )
      .run(
        input.id,
        input.code,
        input.hostTokenHash,
        JSON.stringify(input.settings),
        input.createdAt,
      );
    return {
      id: input.id,
      code: input.code,
      host_token_hash: input.hostTokenHash,
      status: 'open',
      settings: JSON.stringify(input.settings),
      created_at: input.createdAt,
      closed_at: null,
    };
  }

  findByCode(code: string): RoomRow | undefined {
    return this.db.prepare('SELECT * FROM room WHERE code = ?').get(code) as RoomRow | undefined;
  }

  findById(id: string): RoomRow | undefined {
    return this.db.prepare('SELECT * FROM room WHERE id = ?').get(id) as RoomRow | undefined;
  }

  findByHostTokenHash(hash: string): RoomRow | undefined {
    return this.db.prepare('SELECT * FROM room WHERE host_token_hash = ?').get(hash) as
      | RoomRow
      | undefined;
  }

  updateSettings(id: string, settings: RoomSettingsData): void {
    this.db.prepare('UPDATE room SET settings = ? WHERE id = ?').run(JSON.stringify(settings), id);
  }

  close(id: string, closedAt: number): void {
    this.db
      .prepare("UPDATE room SET status = 'closed', closed_at = ? WHERE id = ?")
      .run(closedAt, id);
  }

  countOpen(): number {
    const row = this.db
      .prepare("SELECT COUNT(*) AS count FROM room WHERE status = 'open'")
      .get() as { count: number };
    return row.count;
  }
}
