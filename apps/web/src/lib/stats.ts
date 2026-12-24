import type { GameSummary, NickStatsPayload, RoomSummaryPayload } from '../api/protocol';

/**
 * Загрузка истории комнаты для H-9 (§4.4, AC-16). Отдельная функция, чтобы
 * компонент можно было тестировать без сети, а ошибки переводить в понятный
 * русский текст в одном месте.
 */

export type SummaryFetcher = (input: string) => Promise<{
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
}>;

export function summaryUrl(code: string): string {
  return `/api/games/${encodeURIComponent(code)}/summary`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function asString(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function asNumber(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function parseGames(raw: unknown): GameSummary[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const games: GameSummary[] = [];
  for (const entry of raw) {
    if (!isRecord(entry) || !Array.isArray(entry.roles)) {
      continue;
    }
    const winner = asString(entry.winner);
    if (winner !== 'city' && winner !== 'mafia' && winner !== 'aborted') {
      continue;
    }
    games.push({
      gameId: asString(entry.gameId) ?? '',
      number: asNumber(entry.number),
      winner,
      durationSec: asNumber(entry.durationSec),
      startedAt: asNumber(entry.startedAt),
      finishedAt: typeof entry.finishedAt === 'number' ? entry.finishedAt : null,
      roles: entry.roles.flatMap((role) => {
        if (!isRecord(role) || typeof role.seat !== 'number') {
          return [];
        }
        const roleName = asString(role.role);
        if (
          roleName !== 'civilian' &&
          roleName !== 'mafia' &&
          roleName !== 'don' &&
          roleName !== 'sheriff' &&
          roleName !== 'doctor'
        ) {
          return [];
        }
        return [
          {
            seat: role.seat,
            nick: asString(role.nick) ?? '',
            role: roleName,
            alive: role.alive === true,
            eliminatedAtRound:
              typeof role.eliminatedAtRound === 'number' ? role.eliminatedAtRound : null,
            win: role.win === true,
          },
        ];
      }),
    });
  }
  return games;
}

function parseNicks(raw: unknown): NickStatsPayload[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const nicks: NickStatsPayload[] = [];
  for (const entry of raw) {
    if (!isRecord(entry)) {
      continue;
    }
    const nick = asString(entry.nick);
    if (nick === null) {
      continue;
    }
    nicks.push({
      nick,
      games: asNumber(entry.games),
      wins: asNumber(entry.wins),
      asMafia: asNumber(entry.asMafia),
      asCity: asNumber(entry.asCity),
      lastSeenAt: asNumber(entry.lastSeenAt),
    });
  }
  return nicks;
}

/** Разбирает ответ `/api/games/:code/summary`, не доверяя форме данных. */
export function parseRoomSummary(raw: unknown): RoomSummaryPayload {
  if (!isRecord(raw)) {
    return { code: '', games: [], nicks: [] };
  }
  return {
    code: asString(raw.code) ?? '',
    games: parseGames(raw.games),
    nicks: parseNicks(raw.nicks),
  };
}

/** История комнаты по коду; при сбое сети — понятная ошибка для H-9. */
export async function fetchRoomSummary(
  code: string,
  fetchImpl: SummaryFetcher = fetch,
): Promise<RoomSummaryPayload> {
  const trimmed = code.trim();
  if (trimmed.length === 0) {
    throw new Error('Не указан код комнаты.');
  }

  let response: Awaited<ReturnType<SummaryFetcher>>;
  try {
    response = await fetchImpl(summaryUrl(trimmed));
  } catch {
    throw new Error('Нет связи с сервером — историю партий загрузим позже.');
  }

  if (response.status === 404) {
    throw new Error('Комната с таким кодом не найдена.');
  }
  if (!response.ok) {
    throw new Error('Сервер не отдал историю партий. Попробуйте ещё раз.');
  }

  try {
    return parseRoomSummary(await response.json());
  } catch {
    throw new Error('Сервер вернул неожиданный ответ — историю загрузим позже.');
  }
}

/** Дата партии для H-9: `дд.мм, чч:мм` по локальным часам. */
export function formatGameDate(timestamp: number): string {
  if (!Number.isFinite(timestamp) || timestamp <= 0) {
    return '';
  }
  return new Date(timestamp).toLocaleString('ru-RU', {
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}
