import { describe, expect, it } from 'vitest';
import {
  filterCodeInput,
  formatSeat,
  freeSeats,
  normalizeCode,
  playerCountHint,
  validateCode,
  validateNick,
} from '../src/lib/format';

describe('формат места 1. Ник (§4.2.3, Н-3)', () => {
  it('однозначный номер', () => {
    expect(formatSeat(1, 'Аня')).toBe('1. Аня');
  });

  it('двузначный номер', () => {
    expect(formatSeat(12, 'Длинный ник')).toBe('12. Длинный ник');
  });

  it('пробелы в нике сохраняются', () => {
    expect(formatSeat(3, 'Мария Ивановна')).toBe('3. Мария Ивановна');
  });
});

describe('код комнаты', () => {
  it('нормализуется в верхний регистр без пробелов и дефисов', () => {
    expect(normalizeCode(' ab-c 23 ')).toBe('ABC23');
  });

  it('фильтр оставляет только символы алфавита и 6 знаков', () => {
    expect(filterCodeInput('ab0cd1o')).toBe('ABCD');
    expect(filterCodeInput('abc234xyz')).toBe('ABC234');
  });

  it('принимает 5 и 6 символов', () => {
    expect(validateCode('abc23').ok).toBe(true);
    expect(validateCode('abc234').ok).toBe(true);
  });

  it('отклоняет пустой код и запрещённые символы', () => {
    expect(validateCode('').ok).toBe(false);
    expect(validateCode('ABC10L').ok).toBe(false);
    expect(validateCode('AB').ok).toBe(false);
  });
});

describe('ник игрока', () => {
  it('обязателен', () => {
    const result = validateNick('   ');
    expect(result.ok).toBe(false);
    expect(result.message).toContain('Введите ник');
  });

  it('обрезает пробелы по краям', () => {
    const result = validateNick('  Аня  ');
    expect(result.ok).toBe(true);
    expect(result.value).toBe('Аня');
  });

  it('допускает 16 символов и отклоняет 17', () => {
    expect(validateNick('1234567890123456').ok).toBe(true);
    expect(validateNick('12345678901234567').ok).toBe(false);
  });
});

describe('подсказки по числу игроков', () => {
  it('считает свободные места до 20', () => {
    expect(freeSeats(7)).toBe(13);
    expect(freeSeats(20)).toBe(0);
  });

  it('подсказывает недобор до пяти', () => {
    expect(playerCountHint(4)).toContain('ещё 1');
    expect(playerCountHint(5)).toBeNull();
  });
});
