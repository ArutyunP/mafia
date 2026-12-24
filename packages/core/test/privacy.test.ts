import { describe, expect, it } from 'vitest';
import { isVisibleTo } from '../src/index';
import {
  advanceTo,
  applyOk,
  eventsFor,
  eventsOfType,
  idByRole,
  idsByRole,
  newGame,
  seatOfId,
  startVotingGame,
} from './helpers';
import type { GameState } from '../src/index';

function ownerOf(visibility: string): string | null {
  return visibility.startsWith('player:') ? visibility.slice('player:'.length) : null;
}

describe('Приватность доменных событий', () => {
  it('роль выдаётся адресно и ровно один раз каждому', () => {
    // Arrange
    const state = newGame({ n: 8 });

    // Act
    const roleEvents = eventsOfType(state, 'role_assigned');

    // Assert
    expect(roleEvents).toHaveLength(8);
    for (const player of state.players) {
      const visible = eventsFor(state, player.id).filter((event) => event.type === 'role_assigned');
      expect(visible).toHaveLength(1);
      expect(visible[0]?.visibility).toBe(`player:${player.id}`);
      expect(visible[0]?.payload.role).toBe(player.role);
    }
  });

  it('ни одному игроку не видна роль другого игрока', () => {
    // Arrange
    const state = newGame({ n: 8 });

    // Act / Assert
    for (const player of state.players) {
      for (const event of eventsFor(state, player.id)) {
        if (event.type !== 'role_assigned') {
          continue;
        }
        expect(ownerOf(event.visibility)).toBe(player.id);
        expect(event.payload.role).toBe(player.role);
      }
    }
  });

  it('teammates получает только мафия, список содержит только своих', () => {
    // Arrange
    const state = newGame({ n: 9 });
    const mafiaPlayers = state.players.filter(
      (player) => player.role === 'mafia' || player.role === 'don',
    );

    // Act
    const teamEvents = eventsOfType(state, 'teammates');

    // Assert
    expect(teamEvents).toHaveLength(mafiaPlayers.length);
    const mafiaSeats = mafiaPlayers.map((player) => player.seat).sort((left, right) => left - right);
    for (const event of teamEvents) {
      const owner = ownerOf(event.visibility);
      expect(owner).not.toBeNull();
      expect(mafiaPlayers.some((player) => player.id === owner)).toBe(true);
      const row = event.payload.teammates;
      expect(Array.isArray(row)).toBe(true);
      const seats = (row as Array<{ seat: number }>).map((item) => item.seat).sort((a, b) => a - b);
      expect(seats).toEqual(mafiaSeats);
    }
    for (const player of state.players) {
      if (mafiaPlayers.some((mafia) => mafia.id === player.id)) {
        continue;
      }
      expect(
        state.log.some((event) => event.type === 'teammates' && isVisibleTo(event, player.id)),
      ).toBe(false);
    }
  });

  it('check_result не уходит никому, кроме проверяющего', () => {
    // Arrange
    let state: GameState = advanceTo(newGame({ n: 8 }), 'sheriff_check');
    const sheriffId = idByRole(state, 'sheriff');
    const mafiaId = idsByRole(state, 'mafia')[0]!;
    state = applyOk(state, {
      type: 'sheriff_check',
      actorId: sheriffId,
      targetSeat: seatOfId(state, mafiaId),
    });

    // Act / Assert
    expect(eventsOfType(state, 'check_result')).toHaveLength(1);
    expect(eventsOfType(state, 'check_result')[0]?.visibility).toBe(`player:${sheriffId}`);
    for (const player of state.players) {
      const visible = eventsFor(state, player.id).filter((event) => event.type === 'check_result');
      expect(visible).toHaveLength(player.id === sheriffId ? 1 : 0);
    }
  });

  it('подтверждение голоса видит только проголосовавший', () => {
    // Arrange
    let state = startVotingGame({ n: 8 });
    const voter = state.players[0]!;
    const target = state.players.find((player) => player.id !== voter.id)!;

    // Act
    state = applyOk(state, {
      type: 'cast_vote',
      actorId: voter.id,
      targetSeat: target.seat,
    });

    // Assert
    const accepted = eventsOfType(state, 'vote_accepted');
    expect(accepted).toHaveLength(1);
    expect(accepted[0]?.visibility).toBe(`player:${voter.id}`);
    for (const player of state.players) {
      const visible = eventsFor(state, player.id).filter((event) => event.type === 'vote_accepted');
      expect(visible).toHaveLength(player.id === voter.id ? 1 : 0);
    }
  });
});
