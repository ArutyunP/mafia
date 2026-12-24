import { describe, expect, it } from 'vitest';
import { createGame, DomainError } from '../src/index';
import { eventsOfType, testPlayers } from './helpers';
import type { Composition, GameState, Role } from '../src/index';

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

describe('Ручной состав партии', () => {
  it('корректный состав запускает партию с заданными ролями', () => {
    // Arrange
    const composition: Composition = { mafia: 3, don: 1, sheriff: 1, doctor: 1, civilian: 3 };

    // Act
    const state = createGame({
      players: testPlayers(8),
      composition,
      seed: 3,
    });

    // Assert
    expect(state.compositionWarnings).toEqual([]);
    expect(roleCounts(state)).toEqual({
      civilian: 3,
      mafia: 2,
      don: 1,
      sheriff: 1,
      doctor: 1,
    });
    expect(state.composition).toEqual(composition);
  });

  it('предупреждение о дисбалансе не блокирует старт', () => {
    // Arrange
    const composition: Composition = { mafia: 5, don: 1, sheriff: 1, doctor: 1, civilian: 4 };

    // Act
    const state = createGame({
      players: testPlayers(11),
      composition,
      seed: 5,
    });

    // Assert
    expect(state.compositionWarnings).toHaveLength(1);
    const warning = eventsOfType(state, 'composition_warning')[0];
    expect(warning?.visibility).toBe('host');
    expect(Array.isArray(warning?.payload.warnings)).toBe(true);
    expect(state.players).toHaveLength(11);
  });

  it('состав с неверной суммой не запускает партию', () => {
    // Arrange
    const composition: Composition = { mafia: 2, don: 0, sheriff: 1, doctor: 1, civilian: 3 };

    // Act / Assert
    try {
      createGame({ players: testPlayers(8), composition, seed: 1 });
      expect.fail('Ожидалась ошибка состава');
    } catch (error) {
      expect(error).toBeInstanceOf(DomainError);
      expect((error as DomainError).code).toBe('E_COMPOSITION_INVALID');
    }
  });

  it('состав без мафии не запускает партию', () => {
    // Arrange
    const composition: Composition = { mafia: 0, don: 0, sheriff: 1, doctor: 1, civilian: 6 };

    // Act / Assert
    try {
      createGame({ players: testPlayers(8), composition, seed: 1 });
      expect.fail('Ожидалась ошибка состава');
    } catch (error) {
      expect(error).toBeInstanceOf(DomainError);
      expect((error as DomainError).code).toBe('E_COMPOSITION_INVALID');
    }
  });
});
