/**
 * Чистые функции отображения и валидации ввода (§4.2.3, P-1).
 * Сервер всё равно проверяет данные; здесь — только чтобы дать понятный ответ.
 */

/** Единый формат места: `1. Ник` (Н-3). */
export function formatSeat(seat: number, nick: string): string {
  return `${seat}. ${nick}`;
}

export const NICK_MIN = 1;
export const NICK_MAX = 16;

/** Алфавит кода комнаты без похожих символов (0/O/1/I/L), как на сервере. */
const CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
const CODE_PATTERN = /^[2-9A-HJKMNP-Z]{5,6}$/;

export interface ValidationResult<T> {
  ok: boolean;
  value: T;
  message?: string;
}

/** Верхний регистр, без пробелов и дефисов (как `normalizeCode` на сервере). */
export function normalizeCode(raw: string): string {
  return raw.trim().toUpperCase().replace(/[\s-]+/g, '');
}

/** Убирает из ввода символы, которых не бывает в коде, и ограничивает длину. */
export function filterCodeInput(raw: string): string {
  const normalized = raw.toUpperCase().replace(/[^2-9A-HJKMNP-Z]/g, '');
  return normalized.slice(0, 6);
}

export function validateCode(raw: string): ValidationResult<string> {
  const code = normalizeCode(raw);
  if (code.length === 0) {
    return { ok: false, value: code, message: 'Введите код комнаты' };
  }
  if (code.length < 5 || code.length > 6 || !CODE_PATTERN.test(code)) {
    return {
      ok: false,
      value: code,
      message: 'Код состоит из 5–6 символов: буквы и цифры без 0, O, 1, I, L',
    };
  }
  return { ok: true, value: code };
}

export function validateNick(raw: string): ValidationResult<string> {
  const nick = raw.trim();
  if (nick.length === 0) {
    return { ok: false, value: nick, message: 'Введите ник' };
  }
  if (nick.length > NICK_MAX) {
    return {
      ok: false,
      value: nick,
      message: `Ник — от ${NICK_MIN} до ${NICK_MAX} символов`,
    };
  }
  return { ok: true, value: nick };
}

/** Подписи профилей бота (v0.16, Б-45). */
export const BOT_PROFILE_LABELS = {
  novice: 'Новичок',
  analyst: 'Аналитик',
  aggressor: 'Агрессор',
} as const;

export type BotProfileId = keyof typeof BOT_PROFILE_LABELS;

/** Подпись профиля бота для интерфейса ведущего. */
export function botProfileLabel(profile: BotProfileId | undefined): string {
  return BOT_PROFILE_LABELS[profile ?? 'analyst'];
}

/** Свободных мест до 20 (для подсказки в лобби). */
export function freeSeats(playerCount: number): number {
  return Math.max(0, 20 - playerCount);
}

/** Время для водяного знака карты: `чч:мм:сс` по локальным часам. */
export function formatClock(timestamp: number | null): string {
  if (timestamp === null) {
    return '';
  }
  return new Date(timestamp).toLocaleTimeString('ru-RU', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

/** Длительность партии для финального экрана: `м:сс`. */
export function formatDuration(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const minutes = Math.floor(safe / 60);
  const seconds = safe % 60;
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
}

/** Подсказка при недоборе игроков; null — игроков достаточно. */
export function playerCountHint(playerCount: number): string | null {
  if (playerCount < 5) {
    const missing = 5 - playerCount;
    return `Нужно ещё ${missing} ${missing === 1 ? 'игрок' : 'игрока'} до минимума в 5`;
  }
  return null;
}

/** Проверка, что символ входит в алфавит кода (для подсказок в тестах). */
export function isCodeChar(char: string): boolean {
  return CODE_ALPHABET.includes(char);
}
