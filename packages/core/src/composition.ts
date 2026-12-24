import type { Composition } from './types.js';

export interface CompositionValidation {
  valid: boolean;
  errors: string[];
  warnings: string[];
}

export interface CompositionRow {
  n: number;
  composition: Composition;
  /** Доля мафии M/N. */
  ratio: number;
}

/** Формула §4.2.1: M = ⌊N/3⌋, дон при M ≥ 3, шериф при N ≥ 6, доктор всегда. */
export function defaultComposition(n: number): Composition {
  const mafia = Math.floor(n / 3);
  const don = mafia >= 3 ? 1 : 0;
  const sheriff = n >= 6 ? 1 : 0;
  const doctor = 1;
  const civilian = n - mafia - sheriff - doctor;
  return { mafia, don, sheriff, doctor, civilian };
}

/** Таблица составов для N = 5..20 (проверяется автотестом). */
export function compositionTable(): CompositionRow[] {
  const rows: CompositionRow[] = [];
  for (let n = 5; n <= 20; n += 1) {
    const composition = defaultComposition(n);
    rows.push({ n, composition, ratio: composition.mafia / n });
  }
  return rows;
}

/** Восемь проверок §4.2.2; баланс вне 0.20–0.40 — только предупреждение. */
export function validateComposition(composition: Composition, n: number): CompositionValidation {
  const errors: string[] = [];
  const warnings: string[] = [];
  const { mafia, don, sheriff, doctor, civilian } = composition;
  const values = [mafia, don, sheriff, doctor, civilian];

  if (values.some((value) => !Number.isInteger(value) || value < 0)) {
    errors.push('Количества ролей должны быть целыми неотрицательными числами');
  }

  if (mafia + sheriff + doctor + civilian !== n) {
    errors.push(`Сумма ролей должна быть равна числу игроков (${n})`);
  }
  if (mafia < 1) {
    errors.push('В составе должна быть хотя бы одна мафия');
  }
  if (mafia >= sheriff + doctor + civilian) {
    errors.push('Мафия должна быть меньше числа горожан');
  }
  if (don !== 0 && don !== 1) {
    errors.push('Дон может быть только 0 или 1');
  }
  if (don === 1 && mafia < 2) {
    errors.push('Дон возможен только при двух и более мафиях');
  }
  if (sheriff !== 0 && sheriff !== 1) {
    errors.push('Шериф может быть только 0 или 1');
  }
  if (doctor !== 0 && doctor !== 1) {
    errors.push('Доктор может быть только 0 или 1');
  }
  if (civilian < 1) {
    errors.push('В составе должен быть хотя бы один мирный житель');
  }

  if (n > 0 && values.every((value) => Number.isInteger(value) && value >= 0)) {
    const ratio = mafia / n;
    if (ratio < 0.2 || ratio > 0.4) {
      warnings.push(
        `Дисбаланс состава: доля мафии ${(ratio * 100).toFixed(1)}% вне диапазона 20–40%`,
      );
    }
  }

  return { valid: errors.length === 0, errors, warnings };
}
