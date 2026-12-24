import { describe, expect, it } from 'vitest';
import type { RoomStatePayload, Settings } from '../src/api/protocol';
import {
  clampDayTimer,
  normalizeSettingsPatch,
  settingsSummary,
  startBlockReason,
  toggleDayTimer,
} from '../src/lib/settings';

const base: Settings = {
  playMode: 'local',
  votingMode: 'host',
  dayTimerSec: 0,
  revealEliminatedRole: false,
  highlightAction: true,
  vibration: false,
};

describe('настройки комнаты', () => {
  it('включение таймера ставит 60 секунд', () => {
    expect(toggleDayTimer(base, true)).toEqual({ dayTimerSec: 60 });
  });

  it('выключение таймера ставит 0', () => {
    expect(toggleDayTimer({ ...base, dayTimerSec: 90 }, false)).toEqual({ dayTimerSec: 0 });
  });

  it('повторное включение сохраняет прежнее значение', () => {
    expect(toggleDayTimer({ ...base, dayTimerSec: 90 }, true)).toEqual({ dayTimerSec: 90 });
  });

  it('ограничивает таймер диапазоном 0–300', () => {
    expect(clampDayTimer(-5)).toBe(0);
    expect(clampDayTimer(500)).toBe(300);
    expect(clampDayTimer(Number.NaN)).toBe(0);
  });

  it('remote принудительно включает голосование с телефонов', () => {
    const result = normalizeSettingsPatch(base, { playMode: 'remote' });
    expect(result.settings.playMode).toBe('remote');
    expect(result.settings.votingMode).toBe('app');
    expect(result.patch).toEqual({ playMode: 'remote', votingMode: 'app' });
  });

  it('local не меняет режим голосования', () => {
    const result = normalizeSettingsPatch({ ...base, playMode: 'remote', votingMode: 'app' }, { playMode: 'local' });
    expect(result.settings.votingMode).toBe('app');
    expect(result.patch).toEqual({ playMode: 'local' });
  });

  it('сводка перечисляет режимы и таймер', () => {
    expect(settingsSummary({ ...base, dayTimerSec: 60 })).toContain('речь 60 с');
    expect(settingsSummary(base)).toContain('таймер речи выключен');
    expect(settingsSummary({ ...base, playMode: 'remote', votingMode: 'app' })).toContain('удалённо');
  });
});

describe('причина блокировки старта', () => {
  function stateWith(count: number): RoomStatePayload {
    return {
      code: 'ABC234',
      status: 'open',
      settings: base,
      compositionPreview: { mafia: 2, don: 0, sheriff: 1, doctor: 1, civilian: count - 4 },
      compositionWarnings: [],
      players: Array.from({ length: count }, (_, index) => ({
        id: `p${index}`,
        nick: `Игрок ${index + 1}`,
        seat: index + 1,
        connected: true,
      })),
      me: null,
      game: null,
    };
  }

  it('шесть игроков и корректный состав — старт доступен', () => {
    expect(startBlockReason({ playerCount: 6, composition: { mafia: 2, don: 0, sheriff: 1, doctor: 1, civilian: 2 }, connected: true })).toBeNull();
  });

  it('меньше пяти игроков — причина с числом', () => {
    const reason = startBlockReason({ playerCount: 4, composition: { mafia: 1, don: 0, sheriff: 0, doctor: 1, civilian: 2 }, connected: true });
    expect(reason).toContain('минимум 5');
    expect(reason).toContain('4');
  });

  it('нет соединения — своя причина', () => {
    const reason = startBlockReason({ playerCount: 6, composition: { mafia: 2, don: 0, sheriff: 1, doctor: 1, civilian: 2 }, connected: false });
    expect(reason).toContain('соединени');
  });

  it('неверный состав блокирует старт с первой ошибкой', () => {
    const reason = startBlockReason({ playerCount: 6, composition: { mafia: 2, don: 0, sheriff: 1, doctor: 1, civilian: 4 }, connected: true });
    expect(reason).toContain('Состав');
    expect(reason).toContain('Сумма');
  });

  it('больше двадцати игроков — причина', () => {
    const state = stateWith(21);
    const reason = startBlockReason({
      playerCount: state.players.length,
      composition: state.compositionPreview,
      connected: true,
    });
    expect(reason).toContain('Максимум 20');
  });
});
