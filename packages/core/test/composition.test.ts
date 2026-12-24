import { describe, expect, it } from 'vitest';
import { compositionTable, defaultComposition, validateComposition } from '../src/index';

describe('Автоматический состав по формуле §4.2.1', () => {
  it('для N = 5..20 сумма ролей равна N, мафии от 1 до 6', () => {
    // Arrange
    const table = compositionTable();

    // Act / Assert
    expect(table).toHaveLength(16);
    for (const row of table) {
      const { mafia, sheriff, doctor, civilian } = row.composition;
      expect(mafia + sheriff + doctor + civilian).toBe(row.n);
      expect(mafia).toBeGreaterThanOrEqual(1);
      expect(mafia).toBeLessThanOrEqual(6);
    }
  });

  it('дон есть ровно при M ≥ 3, шериф — только начиная с 6 игроков', () => {
    // Arrange
    const table = compositionTable();

    // Act / Assert
    for (const row of table) {
      expect(row.composition.don).toBe(row.composition.mafia >= 3 ? 1 : 0);
      expect(row.composition.sheriff).toBe(row.n === 5 ? 0 : 1);
      expect(row.composition.doctor).toBe(1);
    }
  });

  it('на 5 игроков состав: 1 мафия, 0 шериф, 1 доктор, 3 мирных', () => {
    // Act
    const composition = defaultComposition(5);

    // Assert
    expect(composition).toEqual({ mafia: 1, don: 0, sheriff: 0, doctor: 1, civilian: 3 });
  });

  it('на 8 игроков состав: 2 мафии, шериф, доктор, 4 мирных', () => {
    // Act
    const composition = defaultComposition(8);

    // Assert
    expect(composition).toEqual({ mafia: 2, don: 0, sheriff: 1, doctor: 1, civilian: 4 });
  });

  it('на 9 игроков дон входит в общее число мафии', () => {
    // Act
    const composition = defaultComposition(9);

    // Assert
    expect(composition.mafia).toBe(3);
    expect(composition.don).toBe(1);
    expect(composition.mafia + composition.sheriff + composition.doctor + composition.civilian).toBe(9);
  });

  it('доля мафии во всех составах лежит в диапазоне 0.20–0.40', () => {
    for (const row of compositionTable()) {
      expect(row.ratio).toBeGreaterThanOrEqual(0.2);
      expect(row.ratio).toBeLessThanOrEqual(0.4);
    }
  });
});

describe('Ручной состав и проверки §4.2.2', () => {
  it('корректный ручной состав проходит проверку', () => {
    // Act
    const result = validateComposition(
      { mafia: 3, don: 1, sheriff: 1, doctor: 1, civilian: 3 },
      8,
    );

    // Assert
    expect(result.valid).toBe(true);
    expect(result.errors).toEqual([]);
  });

  it('сумма ролей не равна числу игроков — ошибка', () => {
    // Act
    const result = validateComposition(
      { mafia: 2, don: 0, sheriff: 1, doctor: 1, civilian: 3 },
      8,
    );

    // Assert
    expect(result.valid).toBe(false);
    expect(result.errors.join(' ')).toContain('Сумма');
  });

  it('ноль мафии — ошибка', () => {
    // Act
    const result = validateComposition(
      { mafia: 0, don: 0, sheriff: 1, doctor: 1, civilian: 6 },
      8,
    );

    // Assert
    expect(result.valid).toBe(false);
    expect(result.errors.join(' ')).toContain('мафия');
  });

  it('мафия не меньше города — ошибка', () => {
    // Act
    const result = validateComposition(
      { mafia: 3, don: 1, sheriff: 1, doctor: 1, civilian: 1 },
      6,
    );

    // Assert
    expect(result.valid).toBe(false);
    expect(result.errors.join(' ')).toContain('меньше числа горожан');
  });

  it('дон при одной мафии — ошибка', () => {
    // Act
    const result = validateComposition(
      { mafia: 1, don: 1, sheriff: 0, doctor: 1, civilian: 3 },
      5,
    );

    // Assert
    expect(result.valid).toBe(false);
    expect(result.errors.join(' ')).toContain('Дон');
  });

  it('шериф и доктор могут быть только 0 или 1', () => {
    // Act
    const result = validateComposition(
      { mafia: 2, don: 0, sheriff: 2, doctor: 2, civilian: 2 },
      8,
    );

    // Assert
    expect(result.valid).toBe(false);
    expect(result.errors).toHaveLength(2);
  });

  it('баланс вне 0.20–0.40 — предупреждение, а не ошибка', () => {
    // Act
    const result = validateComposition(
      { mafia: 5, don: 1, sheriff: 1, doctor: 1, civilian: 4 },
      11,
    );

    // Assert
    expect(result.valid).toBe(true);
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]).toContain('Дисбаланс');
  });
});
