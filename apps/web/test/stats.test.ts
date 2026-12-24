import { describe, expect, it, vi } from 'vitest';
import type { RoomSummaryPayload } from '../src/api/protocol';
import {
  fetchRoomSummary,
  formatGameDate,
  parseRoomSummary,
  summaryUrl,
} from '../src/lib/stats';

function summary(): RoomSummaryPayload {
  return {
    code: 'ABCDE',
    games: [
      {
        gameId: 'game-2',
        number: 2,
        winner: 'mafia',
        durationSec: 480,
        startedAt: 1_700_000_000_000,
        finishedAt: 1_700_000_480_000,
        roles: [
          {
            seat: 1,
            nick: 'Аня',
            role: 'mafia',
            alive: true,
            eliminatedAtRound: null,
            win: true,
          },
        ],
      },
    ],
    nicks: [
      {
        nick: 'аня',
        games: 2,
        wins: 1,
        asMafia: 1,
        asCity: 1,
        lastSeenAt: 1_700_000_480_000,
      },
    ],
  };
}

describe('H-9 загрузка истории', () => {
  it('строит адрес сводки с кодом комнаты', () => {
    expect(summaryUrl('abcde')).toBe('/api/games/abcde/summary');
    expect(summaryUrl('A B')).toBe('/api/games/A%20B/summary');
  });

  it('читает историю и агрегат из ответа сервера', async () => {
    const fetchImpl = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => summary(),
    });

    const result = await fetchRoomSummary('ABCDE', fetchImpl);

    expect(fetchImpl).toHaveBeenCalledWith('/api/games/ABCDE/summary');
    expect(result.code).toBe('ABCDE');
    expect(result.games).toHaveLength(1);
    expect(result.games[0]!.roles[0]!.win).toBe(true);
    expect(result.nicks[0]!.wins).toBe(1);
  });

  it('пустой код — понятная ошибка без запроса', async () => {
    const fetchImpl = vi.fn();
    await expect(fetchRoomSummary('   ', fetchImpl)).rejects.toThrow('Не указан код комнаты');
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('404 сообщает, что комнаты нет', async () => {
    const fetchImpl = vi.fn().mockResolvedValue({
      ok: false,
      status: 404,
      json: async () => ({}),
    });
    await expect(fetchRoomSummary('ABCDE', fetchImpl)).rejects.toThrow('Комната с таким кодом не найдена');
  });

  it('сбой сети не роняет экран', async () => {
    const fetchImpl = vi.fn().mockRejectedValue(new Error('offline'));
    await expect(fetchRoomSummary('ABCDE', fetchImpl)).rejects.toThrow('Нет связи с сервером');
  });

  it('битый JSON тоже даёт понятную ошибку', async () => {
    const fetchImpl = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => {
        throw new Error('bad json');
      },
    });
    await expect(fetchRoomSummary('ABCDE', fetchImpl)).rejects.toThrow('неожиданный ответ');
  });

  it('не доверяет форме ответа: мусор превращается в пустую историю', () => {
    expect(parseRoomSummary(null)).toEqual({ code: '', games: [], nicks: [] });
    expect(parseRoomSummary({ code: 1, games: 'x', nicks: [null] })).toEqual({
      code: '',
      games: [],
      nicks: [],
    });
    expect(
      parseRoomSummary({
        code: 'ABCDE',
        games: [{ number: 1, winner: 'nobody', roles: [] }],
        nicks: [],
      }).games,
    ).toEqual([]);
  });

  it('форматирует дату партии и пустое значение', () => {
    expect(formatGameDate(0)).toBe('');
    expect(formatGameDate(Number.NaN)).toBe('');
    expect(formatGameDate(1_700_000_000_000)).toMatch(/\d{2}\.\d{2},\s\d{2}:\d{2}/);
  });
});
