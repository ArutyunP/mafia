import { describe, expect, it } from 'vitest';
import { isVisibleTo, nightSequence } from '../src/index';
import {
  advanceTo,
  applyOk,
  applyRaw,
  eventsOfType,
  idByRole,
  idsByRole,
  newGame,
  next,
  playerAtSeat,
  seatOfId,
} from './helpers';
import type { GameState } from '../src/index';

describe('Порядок ночи', () => {
  it('сохраняет подфазы дона, шерифа и доктора после их выбытия', () => {
    const state = newGame({ n: 9 });
    const before = nightSequence(state);
    const after = nightSequence({
      ...state,
      players: state.players.map((player) =>
        ['don', 'sheriff', 'doctor'].includes(player.role) ? { ...player, alive: false } : player,
      ),
    });
    expect(before).toEqual(expect.arrayContaining(['don_check', 'sheriff_check', 'doctor_heal']));
    expect(after).toEqual(before);
  });
});

function shotByMafia(state: GameState, targetId: string): GameState {
  let current = state;
  for (const actorId of idsByRole(current, 'mafia')) {
    current = applyOk(current, {
      type: 'mafia_shot',
      actorId,
      targetSeat: seatOfId(current, targetId),
    });
  }
  return current;
}

describe('Ночной выстрел мафии', () => {
  it('единогласный выстрел убивает выбранного игрока', () => {
    // Arrange
    let state = newGame({ n: 8 });
    state = advanceTo(state, 'mafia_shot');
    const targetId = idByRole(state, 'civilian');

    // Act
    state = shotByMafia(state, targetId);
    state = advanceTo(state, 'night_resolve');

    // Assert
    expect(playerAtSeat(state, seatOfId(state, targetId)).alive).toBe(false);
    expect(eventsOfType(state, 'mafia_shot')).toHaveLength(1);
    expect(eventsOfType(state, 'night_resolved')[0]?.payload.killedSeat).toBe(
      seatOfId(state, targetId),
    );
  });

  it('лечение отменяет выстрел в ту же цель', () => {
    // Arrange
    let state = newGame({ n: 8 });
    state = advanceTo(state, 'mafia_shot');
    const targetId = idByRole(state, 'civilian');
    state = shotByMafia(state, targetId);
    state = advanceTo(state, 'doctor_heal');
    const doctorId = idByRole(state, 'doctor');

    // Act
    state = applyOk(state, {
      type: 'doctor_heal',
      actorId: doctorId,
      targetSeat: seatOfId(state, targetId),
    });
    state = advanceTo(state, 'night_resolve');
    state = next(state);

    // Assert
    expect(playerAtSeat(state, seatOfId(state, targetId)).alive).toBe(true);
    expect(eventsOfType(state, 'kill_cancelled_by_heal')).toHaveLength(1);
    const morning = eventsOfType(state, 'morning_result').at(-1);
    expect(morning?.payload.killedSeat).toBeNull();
    expect(morning?.payload.healed).toBe(true);
  });

  it('при расколе мафии жертву определяет дон (2:1)', () => {
    // Arrange
    let state = newGame({ n: 9 });
    state = advanceTo(state, 'mafia_shot');
    const donId = idByRole(state, 'don');
    const mafiaIds = idsByRole(state, 'mafia');
    const donTarget = idByRole(state, 'civilian');
    const mafiaTarget = state.players.find(
      (player) => player.role === 'civilian' && player.id !== donTarget,
    )!.id;

    // Act
    state = applyOk(state, {
      type: 'mafia_shot',
      actorId: donId,
      targetSeat: seatOfId(state, donTarget),
    });
    for (const mafiaId of mafiaIds) {
      state = applyOk(state, {
        type: 'mafia_shot',
        actorId: mafiaId,
        targetSeat: seatOfId(state, mafiaTarget),
      });
    }
    state = advanceTo(state, 'night_resolve');

    // Assert
    expect(playerAtSeat(state, seatOfId(state, donTarget)).alive).toBe(false);
    expect(playerAtSeat(state, seatOfId(state, mafiaTarget)).alive).toBe(true);
    expect(eventsOfType(state, 'don_decided')).toHaveLength(1);
  });

  it('без дона при равенстве голосов выстрела нет', () => {
    // Arrange
    let state = newGame({ n: 8 });
    state = advanceTo(state, 'mafia_shot');
    const mafiaIds = idsByRole(state, 'mafia');
    const civilians = idsByRole(state, 'civilian');

    // Act
    state = applyOk(state, {
      type: 'mafia_shot',
      actorId: mafiaIds[0]!,
      targetSeat: seatOfId(state, civilians[0]!),
    });
    state = applyOk(state, {
      type: 'mafia_shot',
      actorId: mafiaIds[1]!,
      targetSeat: seatOfId(state, civilians[1]!),
    });
    state = advanceTo(state, 'night_resolve');

    // Assert
    expect(eventsOfType(state, 'mafia_shot_tie')).toHaveLength(1);
    expect(eventsOfType(state, 'night_resolved')[0]?.payload.killedSeat).toBeNull();
    expect(state.players.every((player) => player.alive)).toBe(true);
  });

  it('повторный выстрел того же мафиози отклоняется', () => {
    // Arrange
    let state = newGame({ n: 8 });
    state = advanceTo(state, 'mafia_shot');
    const actorId = idsByRole(state, 'mafia')[0]!;
    const targetSeat = seatOfId(state, idByRole(state, 'civilian'));
    state = applyOk(state, { type: 'mafia_shot', actorId, targetSeat });

    // Act
    const result = applyRaw(state, { type: 'mafia_shot', actorId, targetSeat });

    // Assert
    expect(result.error?.code).toBe('E_ALREADY_ACTED');
    expect(result.state.night.mafiaVotes).toHaveLength(1);
  });
});

describe('Ночные проверки', () => {
  it('шериф видит «мафия» при проверке мафии, результат адресован только шерифу', () => {
    // Arrange
    let state = newGame({ n: 8 });
    state = advanceTo(state, 'sheriff_check');
    const sheriffId = idByRole(state, 'sheriff');
    const mafiaId = idsByRole(state, 'mafia')[0]!;

    // Act
    state = applyOk(state, {
      type: 'sheriff_check',
      actorId: sheriffId,
      targetSeat: seatOfId(state, mafiaId),
    });

    // Assert
    const check = eventsOfType(state, 'check_result')[0];
    expect(check?.payload.answer).toBe('mafia');
    expect(check?.visibility).toBe(`player:${sheriffId}`);
    for (const player of state.players) {
      if (player.id !== sheriffId) {
        expect(state.log.some((event) => event.type === 'check_result' && isVisibleTo(event, player.id))).toBe(false);
      }
    }
  });

  it('шериф не может проверить себя', () => {
    // Arrange
    let state = newGame({ n: 8 });
    state = advanceTo(state, 'sheriff_check');
    const sheriffId = idByRole(state, 'sheriff');

    // Act
    const result = applyRaw(state, {
      type: 'sheriff_check',
      actorId: sheriffId,
      targetSeat: seatOfId(state, sheriffId),
    });

    // Assert
    expect(result.error?.code).toBe('E_TARGET_INVALID');
  });

  it('дон видит «шериф» на шерифа и «не шериф» на мирного', () => {
    // Arrange
    let sheriffGame = newGame({ n: 9 });
    sheriffGame = advanceTo(sheriffGame, 'don_check');
    const donId = idByRole(sheriffGame, 'don');

    // Act
    sheriffGame = applyOk(sheriffGame, {
      type: 'don_check',
      actorId: donId,
      targetSeat: seatOfId(sheriffGame, idByRole(sheriffGame, 'sheriff')),
    });
    const sheriffAnswer = eventsOfType(sheriffGame, 'check_result')[0]?.payload.answer;

    let civilianGame = newGame({ n: 9, seed: 11 });
    civilianGame = advanceTo(civilianGame, 'don_check');
    const donId2 = idByRole(civilianGame, 'don');
    civilianGame = applyOk(civilianGame, {
      type: 'don_check',
      actorId: donId2,
      targetSeat: seatOfId(civilianGame, idByRole(civilianGame, 'civilian')),
    });
    const civilianAnswer = eventsOfType(civilianGame, 'check_result')[0]?.payload.answer;

    // Assert
    expect(sheriffAnswer).toBe('sheriff');
    expect(civilianAnswer).toBe('not_sheriff');
  });
});

describe('Таймаут ночной подфазы', () => {
  it('истёкшая подфаза мафии закрывается без выстрела', () => {
    // Arrange
    let state = newGame({ n: 8 });
    state = advanceTo(state, 'mafia_shot', { now: 0 });

    // Act
    const result = applyRaw(state, { type: 'phase_timeout', now: 100_000 });
    state = result.state;
    state = advanceTo(state, 'night_resolve');
    state = next(state);

    // Assert
    expect(result.error).toBeUndefined();
    expect(eventsOfType(state, 'phase_timeout')).toHaveLength(1);
    expect(eventsOfType(state, 'mafia_shot_missed')).toHaveLength(1);
    expect(eventsOfType(state, 'morning_result').at(-1)?.payload.killedSeat).toBeNull();
    expect(state.players.every((player) => player.alive)).toBe(true);
  });

  it('таймаут до дедлайна отклоняется', () => {
    // Arrange
    let state = newGame({ n: 8 });
    state = advanceTo(state, 'mafia_shot', { now: 1000 });

    // Act
    const result = applyRaw(state, { type: 'phase_timeout', now: 1500 });

    // Assert
    expect(result.error?.code).toBe('E_STATE_INVALID');
  });
});
