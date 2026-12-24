import type { NickStatsPayload, RoomSummaryPayload } from '../protocol.js';
import { ServerError } from '../errors.js';
import type { RoomRepository } from '../db/room-repo.js';
import type { StatsRepository } from '../db/stats-repo.js';
import { normalizeCode, isRoomCodeFormat } from '../tokens.js';

/** Максимальная длина ника — как в лобби (`NICK_MAX`). */
const NICK_MAX = 16;

/** Нормализация ника для агрегата: trim + lower (ники не уникальны). */
export function normalizeNick(raw: string): string {
  const nick = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (nick.length < 1 || nick.length > NICK_MAX) {
    throw new ServerError('E_NICK_INVALID', `Ник должен быть от 1 до ${NICK_MAX} символов`);
  }
  return nick;
}

/**
 * Статистика комнаты и ников (H-9, шаг 8). Ошибки — те же `ServerError`,
 * что и в сокет-командах, поэтому HTTP и сокет отдают одинаковый код.
 */
export class StatsService {
  constructor(
    private readonly stats: StatsRepository,
    private readonly rooms: RoomRepository,
  ) {}

  /** История завершённых партий комнаты по коду + агрегат по никам. */
  roomSummary(rawCode: string): RoomSummaryPayload {
    const code = normalizeCode(rawCode);
    if (!isRoomCodeFormat(code)) {
      throw new ServerError('E_BAD_CODE', 'Код комнаты неверного формата');
    }
    const room = this.rooms.findByCode(code);
    if (!room) {
      throw new ServerError('E_NOT_FOUND', 'Комната не найдена');
    }
    const games = this.stats.roomGames(room.id);
    return {
      code: room.code,
      games,
      nicks: games.length > 0 ? this.stats.roomNicks(room.id) : [],
    };
  }

  /** Агрегат по нику за всё время; для нового ника — нули, а не 404. */
  nickStats(rawNick: string): NickStatsPayload {
    const nick = normalizeNick(rawNick);
    return (
      this.stats.nickStat(nick) ?? {
        nick,
        games: 0,
        wins: 0,
        asMafia: 0,
        asCity: 0,
        lastSeenAt: 0,
      }
    );
  }
}
