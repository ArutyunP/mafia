import { describe, expect, it } from 'vitest';
import {
  advanceTo,
  applyOk,
  applyRaw,
  eventsOfType,
  newGame,
  playerAtSeat,
} from './helpers';
import type { GameState } from '../src/index';

function dayGame(dayTimerSec = 60, n = 8): GameState {
  const game = newGame({ n, settings: { dayTimerSec } });
  return advanceTo(game, 'day');
}

function withDeadSeat(state: GameState, seat: number): GameState {
  const copy = JSON.parse(JSON.stringify(state)) as GameState;
  const player = copy.players.find((item) => item.seat === seat)!;
  player.alive = false;
  return copy;
}

describe('Таймер речи', () => {
  it('первый запуск без выбора начинает с места 1', () => {
    // Arrange
    const state = dayGame(30);

    // Act
    const next = applyOk(state, { type: 'day_timer_start', playerId: null, now: 5_000 });

    // Assert
    expect(next.dayTimer?.speakerId).toBe(playerAtSeat(next, 1).id);
    expect(next.dayTimer?.endsAt).toBe(35_000);
    expect(next.dayTimer?.paused).toBe(false);
    expect(next.dayTimer?.expired).toBe(false);
    expect(eventsOfType(next, 'day_timer_started')[0]?.payload).toMatchObject({
      speakerSeat: 1,
      endsAt: 35_000,
    });
  });

  it('следующий запуск передаёт слово следующему живому по кругу', () => {
    // Arrange
    let state = dayGame(60, 5);
    state = withDeadSeat(state, 2);
    state = applyOk(state, { type: 'day_timer_start', playerId: null, now: 0 });
    expect(state.dayTimer?.speakerId).toBe(playerAtSeat(state, 1).id);

    // Act
    state = applyOk(state, { type: 'day_timer_start', playerId: null, now: 10_000 });

    // Assert — место 2 выбыло, слово у места 3
    expect(state.dayTimer?.speakerId).toBe(playerAtSeat(state, 3).id);
  });

  it('после последнего места круг начинается снова с первого живого', () => {
    // Arrange
    let state = dayGame(20, 5);
    state = withDeadSeat(state, 2);
    state = applyOk(state, { type: 'day_timer_start', playerId: playerAtSeat(state, 5).id, now: 0 });

    // Act
    state = applyOk(state, { type: 'day_timer_start', playerId: null, now: 1_000 });

    // Assert
    expect(state.dayTimer?.speakerId).toBe(playerAtSeat(state, 1).id);
  });

  it('ведущий может выбрать говорящего вручную', () => {
    // Arrange
    const state = dayGame(45);

    // Act
    const next = applyOk(state, {
      type: 'day_timer_start',
      playerId: playerAtSeat(state, 4).id,
      now: 1_000,
    });

    // Assert
    expect(next.dayTimer?.speakerId).toBe(playerAtSeat(next, 4).id);
    expect(next.dayTimer?.endsAt).toBe(46_000);
  });

  it('выбывшего нельзя выбрать говорящим', () => {
    // Arrange
    const state = withDeadSeat(dayGame(30), 3);

    // Act
    const result = applyRaw(state, {
      type: 'day_timer_start',
      playerId: playerAtSeat(state, 3).id,
      now: 0,
    });

    // Assert
    expect(result.error?.code).toBe('E_TARGET_INVALID');
    expect(result.state.dayTimer).toBeNull();
  });

  it('при выключенном таймере запуск отклоняется', () => {
    // Arrange
    const state = dayGame(0);

    // Act
    const result = applyRaw(state, { type: 'day_timer_start', playerId: null, now: 0 });

    // Assert
    expect(result.error?.code).toBe('E_SETTINGS_INVALID');
  });

  it('досрочное истечение отклоняется, после дедлайна — фиксируется один раз', () => {
    // Arrange
    let state = dayGame(30);
    state = applyOk(state, { type: 'day_timer_start', playerId: null, now: 0 });

    // Act
    const early = applyRaw(state, { type: 'day_timer_expire', now: 29_999 });
    const expired = applyOk(state, { type: 'day_timer_expire', now: 30_000 });
    const second = applyRaw(expired, { type: 'day_timer_expire', now: 31_000 });

    // Assert
    expect(early.error?.code).toBe('E_STATE_INVALID');
    expect(expired.dayTimer?.expired).toBe(true);
    expect(eventsOfType(expired, 'day_timer_expired')).toHaveLength(1);
    expect(second.error?.code).toBe('E_STATE_INVALID');
  });

  it('пауза партии останавливает таймер, после неё отсчёт возобновляется для того же говорящего', () => {
    // Arrange
    let state = dayGame(60);
    state = applyOk(state, { type: 'day_timer_start', playerId: playerAtSeat(state, 2).id, now: 0 });

    // Act
    state = applyOk(state, { type: 'pause', paused: true });
    expect(state.dayTimer?.paused).toBe(true);
    const restartWhilePaused = applyRaw(state, { type: 'day_timer_start', playerId: null, now: 5_000 });
    state = applyOk(state, { type: 'pause', paused: false });
    state = applyOk(state, { type: 'day_timer_start', playerId: null, now: 10_000 });

    // Assert
    expect(restartWhilePaused.error?.code).toBe('E_STATE_INVALID');
    expect(state.dayTimer?.speakerId).toBe(playerAtSeat(state, 2).id);
    expect(state.dayTimer?.endsAt).toBe(70_000);
    expect(state.dayTimer?.paused).toBe(false);
  });

  it('остановка очищает таймер, а «следующий» идёт за остановленным говорящим', () => {
    // Arrange
    let state = dayGame(30);
    state = applyOk(state, { type: 'day_timer_start', playerId: playerAtSeat(state, 1).id, now: 0 });

    // Act
    state = applyOk(state, { type: 'day_timer_stop' });
    const stopped = state.dayTimer;
    state = applyOk(state, { type: 'day_timer_start', playerId: null, now: 1_000 });

    // Assert
    expect(stopped).toBeNull();
    expect(eventsOfType(state, 'day_timer_stopped')).toHaveLength(1);
    expect(state.dayTimer?.speakerId).toBe(playerAtSeat(state, 2).id);
  });

  it('переход из дня в голосование снимает таймер', () => {
    // Arrange
    let state = dayGame(30);
    state = applyOk(state, { type: 'day_timer_start', playerId: null, now: 0 });

    // Act
    state = applyOk(state, { type: 'next' });

    // Assert
    expect(state.phase).toBe('vote');
    expect(state.dayTimer).toBeNull();
  });

  it('таймер речи не запускается ночью', () => {
    // Arrange
    const state = advanceTo(newGame({ settings: { dayTimerSec: 30 } }), 'mafia_shot');

    // Act
    const result = applyRaw(state, { type: 'day_timer_start', playerId: null, now: 0 });

    // Assert
    expect(result.error?.code).toBe('E_STATE_INVALID');
  });
});
