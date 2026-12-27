import { describe, expect, it } from 'vitest';
import { countAlive } from '../src/index';
import {
  advanceNightCompletely,
  advanceTo,
  applyOk,
  eventsOfType,
  idByRole,
  idsByRole,
  newGame,
  next,
  playerAtSeat,
  seatOfId,
} from './helpers';
import type { GameState, Role } from '../src/index';

function roleCounts(state: GameState): Record<Role, number> {
  const counts: Record<Role, number> = {
    civilian: 0,
    mafia: 0,
    don: 0,
    sheriff: 0,
    doctor: 0,
  };
  for (const player of state.players) {
    counts[player.role] += 1;
  }
  return counts;
}

function runNight(
  state: GameState,
  killId: string,
  checkId: string,
  healId: string,
): GameState {
  let current = advanceTo(state, 'mafia_shot');
  for (const actorId of idsByRole(current, 'mafia')) {
    current = applyOk(current, {
      type: 'mafia_shot',
      actorId,
      targetSeat: seatOfId(current, killId),
    });
  }
  current = advanceTo(current, 'sheriff_check');
  current = applyOk(current, {
    type: 'sheriff_check',
    actorId: idByRole(current, 'sheriff'),
    targetSeat: seatOfId(current, checkId),
  });
  current = advanceTo(current, 'doctor_heal');
  current = applyOk(current, {
    type: 'doctor_heal',
    actorId: idByRole(current, 'doctor'),
    targetSeat: seatOfId(current, healId),
  });
  return advanceNightCompletely(current);
}

function voteOut(state: GameState, targetId: string, voterIds: string[]): GameState {
  let current = advanceTo(state, 'vote');
  current = applyOk(current, {
    type: 'host_vote_result',
    votes: voterIds.map((voterId) => ({
      voterSeat: seatOfId(current, voterId),
      targetSeat: seatOfId(current, targetId),
    })),
  });
  return current;
}

describe('Знакомство после раздачи карт', () => {
  it('после раздачи идёт знакомство, затем первая ночь', () => {
    const startedAt = Date.now();
    let state = newGame({ n: 8 });
    expect(state.phase).toBe('dealing');
    expect(state.round).toBe(0);

    state = next(state);
    expect(state.phase).toBe('greeting');
    expect(state.phaseId).toBe(`${state.gameId}:0:greeting`);
    expect(state.round).toBe(0);
    expect(state.deadlineAt).toBeNull();

    state = next(state);
    expect(state.phase).toBe('night_intro');
    expect(state.round).toBe(1);
    expect(Date.now() - startedAt).toBeLessThan(100);
  });
});

describe('Полная партия на 8 игроков без сервера', () => {
  it('проходит от раздачи до финала менее чем за 100 мс по сценарию команд', () => {
    // Arrange
    const startedAt = Date.now();
    let state = newGame({ n: 8 });
    const mafia = idsByRole(state, 'mafia');
    const sheriffId = idByRole(state, 'sheriff');
    const doctorId = idByRole(state, 'doctor');
    const civilians = idsByRole(state, 'civilian');
    expect(roleCounts(state)).toEqual({
      civilian: 4,
      mafia: 2,
      don: 0,
      sheriff: 1,
      doctor: 1,
    });

    // Act: ночь 1 — убит мирный 1, шериф проверяет мафию, доктор лечит себя
    state = runNight(state, civilians[0]!, mafia[0]!, doctorId);
    expect(state.phase).toBe('night_resolve');
    expect(countAlive(state)).toEqual({ mafia: 2, city: 5 });
    state = next(state);
    expect(state.phase).toBe('morning');
    expect(eventsOfType(state, 'morning_result').at(-1)?.payload.killedSeat).toBe(
      seatOfId(state, civilians[0]!),
    );

    // День 1 — изгнан мирный 2
    state = voteOut(state, civilians[1]!, [mafia[0]!, mafia[1]!, sheriffId]);
    // v0.6: после изгнания голосованием — последнее слово изгнанного (30 с).
    expect(state.phase).toBe('last_word');
    expect(countAlive(state)).toEqual({ mafia: 2, city: 4 });

    // Act: ночь 2 — слово завершено, убит мирный 3, доктор лечит шерифа
    state = next(state);
    expect(state.phase).toBe('night_intro');
    state = runNight(state, civilians[2]!, mafia[1]!, sheriffId);
    expect(countAlive(state)).toEqual({ mafia: 2, city: 3 });
    state = next(state);
    state = next(state);
    state = next(state);

    // День 2 — изгнан последний мирный, 2 мафии против 2 горожан
    state = applyOk(state, {
      type: 'host_vote_result',
      votes: mafia
        .concat(sheriffId)
        .map((voterId) => ({
          voterSeat: seatOfId(state, voterId),
          targetSeat: seatOfId(state, civilians[3]!),
        })),
    });
    const elapsed = Date.now() - startedAt;

    // Assert
    expect(state.phase).toBe('finished');
    expect(state.winner).toBe('mafia');
    expect(countAlive(state)).toEqual({ mafia: 2, city: 2 });
    expect(elapsed).toBeLessThan(100);
    expect(eventsOfType(state, 'game_finished')).toHaveLength(1);
    const finished = eventsOfType(state, 'game_finished')[0];
    expect((finished?.payload.roles as unknown[]).length).toBe(8);
    expect(playerAtSeat(state, seatOfId(state, civilians[0]!)).alive).toBe(false);
    for (let index = 0; index < state.log.length; index += 1) {
      expect(state.log[index]?.seq).toBe(index + 1);
    }
  });
});
