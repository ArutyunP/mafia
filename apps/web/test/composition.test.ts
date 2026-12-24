import { describe, expect, it } from 'vitest';
import {
  compositionSum,
  defaultComposition,
  isDefaultComposition,
  validateComposition,
} from '../src/lib/composition';

describe('состав по формуле §4.2.1', () => {
  it('на 5 игроков: 1 мафия, без дона и шерифа, доктор и 3 мирных', () => {
    expect(defaultComposition(5)).toEqual({ mafia: 1, don: 0, sheriff: 0, doctor: 1, civilian: 3 });
  });

  it('на 6 игроков: 2 мафии, шериф появляется, 2 мирных', () => {
    expect(defaultComposition(6)).toEqual({ mafia: 2, don: 0, sheriff: 1, doctor: 1, civilian: 2 });
  });

  it('на 9 игроков: 3 мафии и дон', () => {
    expect(defaultComposition(9)).toEqual({ mafia: 3, don: 1, sheriff: 1, doctor: 1, civilian: 4 });
  });

  it('на 12 игроков: 4 мафии, 1 дон, 6 мирных', () => {
    expect(defaultComposition(12)).toEqual({ mafia: 4, don: 1, sheriff: 1, doctor: 1, civilian: 6 });
  });

  it('на 20 игроков: 6 мафии, 1 дон, 12 мирных', () => {
    expect(defaultComposition(20)).toEqual({ mafia: 6, don: 1, sheriff: 1, doctor: 1, civilian: 12 });
  });

  it('сумма ролей равна N для всех N от 5 до 20', () => {
    for (let n = 5; n <= 20; n += 1) {
      expect(compositionSum(defaultComposition(n))).toBe(n);
    }
  });

  it('дон появляется ровно при мафии ≥ 3, шериф — при N ≥ 6', () => {
    for (let n = 5; n <= 20; n += 1) {
      const composition = defaultComposition(n);
      expect(composition.don).toBe(composition.mafia >= 3 ? 1 : 0);
      expect(composition.sheriff).toBe(n >= 6 ? 1 : 0);
    }
  });

  it('узнаёт состав, совпадающий с формулой', () => {
    expect(isDefaultComposition(defaultComposition(8), 8)).toBe(true);
    expect(isDefaultComposition({ ...defaultComposition(8), civilian: 3 }, 8)).toBe(false);
  });
});

describe('ручной состав: восемь правил §4.2.2', () => {
  const valid = { mafia: 2, don: 0, sheriff: 1, doctor: 1, civilian: 4 };

  it('корректный состав проходит', () => {
    const result = validateComposition(valid, 8);
    expect(result.valid).toBe(true);
    expect(result.errors).toEqual([]);
  });

  it('1. сумма ролей должна быть равна N', () => {
    const result = validateComposition({ ...valid, civilian: 5 }, 8);
    expect(result.valid).toBe(false);
    expect(result.errors.join(' ')).toContain('Сумма ролей');
  });

  it('2. мафия не может быть нулевой', () => {
    const result = validateComposition({ mafia: 0, don: 0, sheriff: 1, doctor: 1, civilian: 6 }, 8);
    expect(result.errors.join(' ')).toContain('хотя бы одна мафия');
    expect(result.valid).toBe(false);
  });

  it('3. мафия должна быть меньше числа горожан', () => {
    const result = validateComposition({ mafia: 4, don: 0, sheriff: 1, doctor: 1, civilian: 2 }, 8);
    expect(result.errors.join(' ')).toContain('меньше числа горожан');
    expect(result.valid).toBe(false);
  });

  it('4. дон только 0 или 1', () => {
    const result = validateComposition({ ...valid, don: 2, civilian: 3 }, 8);
    expect(result.errors.join(' ')).toContain('Дон может быть только 0 или 1');
  });

  it('5. дон требует двух мафий', () => {
    const result = validateComposition({ mafia: 1, don: 1, sheriff: 1, doctor: 1, civilian: 4 }, 8);
    expect(result.errors.join(' ')).toContain('при двух и более мафиях');
  });

  it('6. шериф только 0 или 1', () => {
    const result = validateComposition({ ...valid, sheriff: 2, civilian: 3 }, 8);
    expect(result.errors.join(' ')).toContain('Шериф может быть только 0 или 1');
  });

  it('7. доктор только 0 или 1', () => {
    const result = validateComposition({ ...valid, doctor: 2, civilian: 3 }, 8);
    expect(result.errors.join(' ')).toContain('Доктор может быть только 0 или 1');
  });

  it('8. нужен хотя бы один мирный', () => {
    const result = validateComposition({ mafia: 2, don: 0, sheriff: 1, doctor: 1, civilian: 0 }, 4);
    expect(result.errors.join(' ')).toContain('хотя бы один мирный');
    expect(result.valid).toBe(false);
  });

  it('перекос баланса — предупреждение без блокировки', () => {
    const result = validateComposition({ mafia: 1, don: 0, sheriff: 1, doctor: 1, civilian: 7 }, 10);
    expect(result.valid).toBe(true);
    expect(result.warnings.join(' ')).toContain('Дисбаланс состава');
  });

  it('доля 40 % ещё допустима без предупреждения', () => {
    const result = validateComposition({ mafia: 4, don: 0, sheriff: 1, doctor: 1, civilian: 4 }, 10);
    expect(result.valid).toBe(true);
    expect(result.warnings).toEqual([]);
  });
});
