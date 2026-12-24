import type { Composition } from '../api/protocol';

/**
 * Формула состава §4.2.1 и восемь проверок §4.2.2.
 *
 * Расчёт продублирован на клиенте намеренно: ядро `@mafia/core` не попадает
 * в браузерный бандл (там вся игровая логика), а ведущему нужно видеть
 * подсказки до отправки. Авторитет — сервер: он проверяет то же самое.
 */
export function defaultComposition(n: number): Composition {
  const mafia = Math.floor(n / 3);
  const don = mafia >= 3 ? 1 : 0;
  const sheriff = n >= 6 ? 1 : 0;
  const doctor = 1;
  const civilian = n - mafia - sheriff - doctor;
  return { mafia, don, sheriff, doctor, civilian };
}

export function compositionSum(composition: Composition): number {
  // `mafia` уже включает дона (§4.2.2): дон отдельно не суммируется.
  return composition.mafia + composition.sheriff + composition.doctor + composition.civilian;
}

export function compositionRatio(composition: Composition, n: number): number {
  return n > 0 ? composition.mafia / n : 0;
}

export interface CompositionValidation {
  valid: boolean;
  errors: string[];
  warnings: string[];
}

/** Восемь правил §4.2.2; баланс вне 20–40 % — только предупреждение. */
export function validateComposition(composition: Composition, n: number): CompositionValidation {
  const errors: string[] = [];
  const warnings: string[] = [];
  const { mafia, don, sheriff, doctor, civilian } = composition;
  const values = [mafia, don, sheriff, doctor, civilian];

  if (values.some((value) => !Number.isInteger(value) || value < 0)) {
    errors.push('Количества ролей должны быть целыми неотрицательными числами');
  }

  // 1. Сумма
  if (compositionSum(composition) !== n) {
    errors.push(`Сумма ролей должна быть равна числу игроков (${n})`);
  }
  // 2. Хотя бы одна мафия
  if (mafia < 1) {
    errors.push('В составе должна быть хотя бы одна мафия');
  }
  // 3. Перевес города
  if (mafia >= sheriff + doctor + civilian) {
    errors.push('Мафия должна быть меньше числа горожан');
  }
  // 4. Дон 0/1
  if (don !== 0 && don !== 1) {
    errors.push('Дон может быть только 0 или 1');
  }
  // 5. Дон требует двух мафий
  if (don === 1 && mafia < 2) {
    errors.push('Дон возможен только при двух и более мафиях');
  }
  // 6. Шериф 0/1
  if (sheriff !== 0 && sheriff !== 1) {
    errors.push('Шериф может быть только 0 или 1');
  }
  // 7. Доктор 0/1
  if (doctor !== 0 && doctor !== 1) {
    errors.push('Доктор может быть только 0 или 1');
  }
  // 8. Хотя бы один мирный
  if (civilian < 1) {
    errors.push('В составе должен быть хотя бы один мирный житель');
  }

  if (n > 0 && values.every((value) => Number.isInteger(value) && value >= 0)) {
    const ratio = compositionRatio(composition, n);
    if (ratio < 0.2 || ratio > 0.4) {
      warnings.push(
        `Дисбаланс состава: доля мафии ${(ratio * 100).toFixed(1)}% вне диапазона 20–40%`,
      );
    }
  }

  return { valid: errors.length === 0, errors, warnings };
}

/** Совпадает ли состав с формулой для текущего числа игроков. */
export function isDefaultComposition(composition: Composition, n: number): boolean {
  const formula = defaultComposition(n);
  return (
    formula.mafia === composition.mafia &&
    formula.don === composition.don &&
    formula.sheriff === composition.sheriff &&
    formula.doctor === composition.doctor &&
    formula.civilian === composition.civilian
  );
}
