import { describe, expect, it } from 'vitest';
import {
  advanceTo,
  applyOk,
  applyRaw,
  eventsOfType,
  idByRole,
  idsByRole,
  newGame,
  nextNight,
  playerAtSeat,
  seatOfId,
} from './helpers';
import type { GameState } from '../src/index';

function heal(state: GameState, targetId: string | null): GameState {
  const doctorId = idByRole(state, 'doctor');
  return applyOk(state, {
    type: 'doctor_heal',
    actorId: doctorId,
    targetSeat: targetId === null ? null : seatOfId(state, targetId),
  });
}

describe('Доктор', () => {
  it('лечение себя разрешено и спасает от выстрела', () => {
    // Arrange
    let state = advanceTo(newGame({ n: 8 }), 'mafia_shot');
    const doctorId = idByRole(state, 'doctor');
    for (const actorId of idsByRole(state, 'mafia')) {
      state = applyOk(state, {
        type: 'mafia_shot',
        actorId,
        targetSeat: seatOfId(state, doctorId),
      });
    }
    state = advanceTo(state, 'doctor_heal');

    // Act
    state = heal(state, doctorId);
    state = advanceTo(state, 'night_resolve');
    state = applyOk(state, { type: 'next' });

    // Assert
    expect(playerAtSeat(state, seatOfId(state, doctorId)).alive).toBe(true);
    expect(eventsOfType(state, 'kill_cancelled_by_heal')).toHaveLength(1);
  });

  it('цель прошлой ночи недоступна и попытка пишется в журнал', () => {
    // Arrange
    let state = advanceTo(newGame({ n: 8 }), 'doctor_heal');
    const targetId = idByRole(state, 'civilian');
    state = heal(state, targetId);
    state = advanceTo(state, 'night_resolve');
    state = nextNight(state);
    state = advanceTo(state, 'doctor_heal');

    // Act
    const result = applyRaw(state, {
      type: 'doctor_heal',
      actorId: idByRole(state, 'doctor'),
      targetSeat: seatOfId(state, targetId),
    });

    // Assert
    expect(result.error?.code).toBe('E_TARGET_INVALID');
    expect(eventsOfType(result.state, 'doctor_repeat_blocked')).toHaveLength(1);
    expect(result.state.night.doctorActed).toBe(false);
  });

  it('после ночи с лечением другой цели прежняя цель снова доступна', () => {
    // Arrange
    let state = advanceTo(newGame({ n: 8 }), 'doctor_heal');
    const civilians = idsByRole(state, 'civilian');
    const blocked = civilians[0]!;
    const other = civilians[1]!;
    state = heal(state, blocked);
    state = advanceTo(state, 'night_resolve');
    state = nextNight(state);
    state = advanceTo(state, 'doctor_heal');
    state = heal(state, other);
    state = advanceTo(state, 'night_resolve');
    state = nextNight(state);
    state = advanceTo(state, 'doctor_heal');

    // Act
    const result = applyRaw(state, {
      type: 'doctor_heal',
      actorId: idByRole(state, 'doctor'),
      targetSeat: seatOfId(state, blocked),
    });

    // Assert
    expect(result.error).toBeUndefined();
    expect(result.state.night.doctorHealTargetId).toBe(blocked);
  });

  it('пропуск хода снимает запрет для текущей ночи', () => {
    // Arrange
    let state = advanceTo(newGame({ n: 8 }), 'doctor_heal');
    const targetId = idByRole(state, 'civilian');
    state = heal(state, targetId);
    state = advanceTo(state, 'night_resolve');
    state = nextNight(state);
    state = advanceTo(state, 'doctor_heal');
    state = heal(state, null);
    state = advanceTo(state, 'night_resolve');
    state = nextNight(state);
    state = advanceTo(state, 'doctor_heal');

    // Act
    const result = applyRaw(state, {
      type: 'doctor_heal',
      actorId: idByRole(state, 'doctor'),
      targetSeat: seatOfId(state, targetId),
    });

    // Assert
    expect(result.error).toBeUndefined();
    expect(result.state.night.doctorHealTargetId).toBe(targetId);
  });
});
