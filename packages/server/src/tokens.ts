import { createHash, randomBytes } from 'node:crypto';

/** Алфавит кода комнаты без похожих символов: 0/O/1/I/L исключены (§4.3). */
const CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';

/** 32 байта случайности, в БД хранится только sha256-хеш. */
export function createToken(): string {
  return randomBytes(32).toString('base64url');
}

export function hashToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

export function generateRoomCode(length = 6): string {
  const bytes = randomBytes(length);
  let code = '';
  for (const byte of bytes) {
    code += CODE_ALPHABET[byte % CODE_ALPHABET.length]!;
  }
  return code;
}

/** Нормализация введённого кода: верхний регистр, без пробелов и дефисов. */
export function normalizeCode(code: string): string {
  return code.trim().toUpperCase().replace(/[\s-]+/g, '');
}

export function isRoomCodeFormat(code: string): boolean {
  if (code.length < 5 || code.length > 6) {
    return false;
  }
  for (const char of code) {
    if (!CODE_ALPHABET.includes(char)) {
      return false;
    }
  }
  return true;
}
