import { describe, expect, it } from 'vitest';
import { determineWinner } from '../src/index';
import {
  advanceNightCompletely,
  advanceTo,
  applyOk,
  eventsOfType,
  idByRole,
  idsByRole,
  newGame,
  nextNight,
  seatOfId,
  startVotingGame,
} from './helpers';
import type { Composition, GameState } from '../src/index';

const NO_SPECIALS: Composition = { mafia: 2, don: 0, sheriff: 0, doctor: 0, civilian: 4 };

function killAtNight(state: GameState, targetId: string): GameState {
  let current = advanceTo(state, 'mafia_shot');
  for (const actorId of idsByRole(current, 'mafia')) {
    current = applyOk(current, {
      type: 'mafia_shot',
      actorId,
      targetSeat: seatOfId(current, targetId),
    });
  }
  return advanceNightCompletely(current);
}

describe('Условия победы', () => {
  it('после ночи 2 мафии против 2 горожан — победа мафии', () => {
    // Arrange
    let state = newGame({ n: 6, composition: NO_SPECIALS });
    const civilians = idsByRole(state, 'civilian');
    state = killAtNight(state, civilians[0]!);
    expect(state.phase).toBe('night_resolve');
    expect(determineWinner(state)).toBeNull();
    state = nextNight(state);

    // Act
    state = killAtNight(state, civilians[1]!);

    // Assert
    expect(state.phase).toBe('finished');
    expect(state.winner).toBe('mafia');
    const finished = eventsOfType(state, 'game_finished');
    expect(finished).toHaveLength(1);
    expect(finished[0]?.payload.winner).toBe('mafia');
    expect((finished[0]?.payload.roles as unknown[]).length).toBe(6);
  });

  it('после голосования 2 мафии против 2 горожан — победа мафии', () => {
    // Arrange
    let state = newGame({ n: 6, composition: NO_SPECIALS });
    const civilians = idsByRole(state, 'civilian');
    state = killAtNight(state, civilians[0]!);
    state = advanceTo(state, 'vote');
    const mafia = idsByRole(state, 'mafia');
    const targetSeat = seatOfId(state, civilians[1]!);

    // Act
    state = applyOk(state, {
      type: 'host_vote_result',
      votes: [
        { voterSeat: seatOfId(state, mafia[0]!), targetSeat },
        { voterSeat: seatOfId(state, mafia[1]!), targetSeat },
        { voterSeat: seatOfId(state, civilians[2]!), targetSeat },
      ],
    });

    // Assert
    expect(state.phase).toBe('finished');
    expect(state.winner).toBe('mafia');
    expect(eventsOfType(state, 'game_finished')).toHaveLength(1);
  });

  it('после изгнания последней мафии — победа города', () => {
    // Arrange
    let state = startVotingGame({
      n: 6,
      composition: { mafia: 1, don: 0, sheriff: 0, doctor: 0, civilian: 5 },
      votingMode: 'host',
    });
    const mafiaId = idByRole(state, 'mafia');
    const cityVoters = state.players.filter((player) => player.id !== mafiaId).slice(0, 4);

    // Act
    state = applyOk(state, {
      type: 'host_vote_result',
      votes: cityVoters.map((voter) => ({
        voterSeat: voter.seat,
        targetSeat: seatOfId(state, mafiaId),
      })),
    });

    // Assert
    expect(state.phase).toBe('finished');
    expect(state.winner).toBe('city');
    expect(state.players.some((player) => player.alive && player.role === 'mafia')).toBe(false);
  });

  it('пока мафии меньше города, партия продолжается', () => {
    // Arrange
    const state = newGame({ n: 8 });

    // Act
    const winner = determineWinner(state);

    // Assert
    expect(winner).toBeNull();
  });
});
